// Keeps everything made from the ad lists (the blocking engine, hiding rules, pop-up rules) in one saved
// file, so Squelch starts with it in a moment. Making it takes seconds, so that happens in a worker.
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { deserialize, serialize } from "node:v8";
import { Worker } from "node:worker_threads";

import { AD_ENGINE_FORMAT, buildAdEngine, createAdMatcher, readAdEngine } from "./ad-engine.mjs";
import { combineLists, createBlocker, siteOf } from "./content-blocker.mjs";

const HASH_BYTES = 32;
const BUILD_LIMIT_MS = 120_000;
const SAVED_FILE = /^ad-engine-[\w-]+\.bin(?:\.tmp)?$/u;

const hashOf = bytes => createHash("sha256").update(bytes).digest();

// About 100,000 host names. As one text they are read back in a millisecond, and only the check on pop-ups
// needs them once there is an engine, so they become a Set when the first one is asked for.
const HOST_SETS = ["hosts", "trackerHosts"];
const packSet = set => ({ size: set.size, text: [...set].join("\n") });
function lazySet({ size, text }) {
  let set = null;
  return { size, has: value => (set ??= new Set(size ? text.split("\n") : [])).has(value) };
}

//   lists: what createFilterListStore's texts() gives
export function packBlocker(lists) {
  const rules = combineLists(lists);
  for (const name of HOST_SETS) rules[name] = packSet(rules[name]);
  const content = serialize({ engine: buildAdEngine(lists), rules });
  return new Uint8Array(Buffer.concat([hashOf(content), content]));
}

// A blocker from those bytes, or null when they are damaged or from another version.
async function unpackBlocker(bytes) {
  try {
    const content = Buffer.from(bytes.buffer, bytes.byteOffset + HASH_BYTES, bytes.byteLength - HASH_BYTES);
    if (!hashOf(content).equals(bytes.subarray(0, HASH_BYTES))) return null;
    await nextTurn(); // several short pauses instead of one longer one
    const { engine, rules } = deserialize(content);
    for (const name of HOST_SETS) rules[name] = lazySet(rules[name]);
    await nextTurn();
    const read = readAdEngine(new Uint8Array(engine));
    await nextTurn();
    return read && createBlocker(rules, createAdMatcher(read, { siteOf }));
  } catch {
    return null;
  }
}

// Runs packBlocker in a worker, which reads the lists itself. Its memory (about 200 MB) is free again after.
export const buildInWorker = folders => () => new Promise((resolve, reject) => {
  const worker = new Worker(new URL("./ad-engine-worker.mjs", import.meta.url), { workerData: folders });
  const timer = setTimeout(() => void worker.terminate(), BUILD_LIMIT_MS);
  worker.once("message", resolve);
  worker.once("error", reject);
  worker.once("exit", () => {
    clearTimeout(timer);
    reject(new Error("the worker stopped early")); // no effect once there is a result
  });
});

//   lists: filter-list store (createFilterListStore); this one can take its place in the blocker loader
//   build(): the bytes of packBlocker for the current lists (async)
//   onBuilt(blocker): the full engine is ready, some time after load() gave the simple rules
export function createAdEngineStore({ lists, directory, build, onBuilt = () => {} }) {
  let newest = 0;
  let inUse = false; // a full engine has been handed over
  let working = Promise.resolve();
  let saving = Promise.resolve();
  let building = Promise.resolve();

  async function makeEngine() {
    const bytes = await build();
    const blocker = await unpackBlocker(bytes);
    if (!blocker) throw new Error("the new engine can't be read");
    return { bytes, blocker };
  }

  // A second try, for a PC that was short of memory for a moment: without it the simple rules stay until
  // the next start or list update.
  const makeWithRetry = turn => makeEngine().catch(error => {
    if (turn !== newest) return null;
    console.error("[squelch] ad engine, trying again:", error?.message ?? error);
    return makeEngine();
  });

  async function buildAndSave(turn, file) {
    // One at a time, because each needs a lot of memory; lists that are old by their turn are left out.
    const mine = building.then(() => (turn === newest ? makeWithRetry(turn) : null));
    building = mine.catch(() => {});
    const made = await mine;
    if (!made || turn !== newest) return; // newer lists came in meanwhile
    const { bytes, blocker } = made;
    inUse = true;
    onBuilt(blocker);
    // One save at a time, and never one that is out of date: its cleaning up would remove the newer file.
    const job = saving.then(() => (turn === newest ? save(file, bytes) : undefined));
    saving = job.catch(() => {});
    await job;
  }

  async function save(file, bytes) {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, `${file}.tmp`), bytes);
    await rename(join(directory, `${file}.tmp`), join(directory, file));
    const old = (await readdir(directory)).filter(name => SAVED_FILE.test(name) && name !== file);
    await Promise.all(old.map(name => rm(join(directory, name), { force: true })));
  }

  return {
    needsUpdate: () => lists.needsUpdate(),
    update: options => lists.update(options),
    // The saved engine when it belongs to the current lists. Otherwise the simple rules (whole hosts only),
    // at once, while the engine is made in the background; or null when an engine is already in use, which
    // is better than the simple rules even with older lists.
    async load() {
      const turn = ++newest;
      const key = await lists.sourceKey();
      if (!key) return null;
      const file = `ad-engine-${AD_ENGINE_FORMAT}-${key}.bin`;
      const saved = await readFile(join(directory, file)).then(unpackBlocker, () => null);
      if (saved) {
        inUse = true;
        return saved;
      }
      const simple = inUse ? null : await lists.load();
      const job = buildAndSave(turn, file).catch(error => console.error("[squelch] ad engine:", error?.message ?? error));
      working = Promise.all([working, job]);
      return simple;
    },
    // Resolves when no build is running any more.
    async settled() {
      await working;
    }
  };
}

import { isDeepStrictEqual } from "node:util";
import { describeRecovery, readJsonRecovering, writeJsonAtomic } from "./json-recovery.mjs";


// Throws SyntaxError/TypeError for damaged content (see json-recovery.mjs); never returns a half-valid value.
function parseSettings(raw) {
  const value = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Invalid settings file");
  return value;
}

function emptySettings() {
  return {};
}

// Keys kept in the file but never shown through load(), get() or subscribe() (they have their own accessors).
const HIDDEN_KEYS = [];

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

// What callers may see: a frozen copy without the hidden keys.
function visible(value) {
  const copy = structuredClone(value);
  for (const key of HIDDEN_KEYS) delete copy[key];
  return deepFreeze(copy);
}

// Checks (and tidies) a merged result the same way a file read would, so patch() and update() can
// never write something the next launch would treat as damage.
const normalize = value => parseSettings(JSON.stringify(value));

function changedKeys(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(key => !isDeepStrictEqual(before[key], after[key]));
}

export function createSettingsStore({ filePath, safeStorage, now = Date.now }) {
  if (typeof filePath !== "string" || !filePath) throw new TypeError("A settings file path is required");
  let queue = Promise.resolve();
  let state = null;
  let inFlight = null;
  let recovery = null;
  // The frozen view get() returns; replaced (never changed) on every write.
  let snapshot = null;
  const listeners = new Set();

  // A damaged file is set aside and replaced by the last good backup (or defaults), so a bad
  // settings.json can never stop Squelch from opening. Only a successful read is remembered: a
  // failed one (say, a locked file) is tried again on the next call instead of failing forever.
  function read() {
    if (state) return Promise.resolve(state);
    inFlight ??= readJsonRecovering({ filePath, parse: parseSettings, empty: emptySettings, now })
      .then(result => {
        state = result.value;
        snapshot = visible(state);
        if (result.recovery) recovery = result.recovery;
        return state;
      })
      .finally(() => { inFlight = null; });
    return inFlight;
  }

  async function persist(value) {
    await writeJsonAtomic({ filePath, text: JSON.stringify(value), backup: true, parse: parseSettings });
    state = value;
  }

  // Tells subscribers what a write changed. A listener's mistake is logged, never allowed to fail
  // the write that already happened or to stop the other listeners hearing about it.
  function announce() {
    const prev = snapshot;
    snapshot = visible(state);
    const keys = prev ? changedKeys(prev, snapshot) : Object.keys(snapshot);
    if (!keys.length) return;
    for (const listener of [...listeners]) {
      try { listener(snapshot, prev, keys); }
      catch (error) { console.error("Squelch settings listener failed:", error); }
    }
  }

  // Every write runs here, one at a time, against the latest saved value.
  function mutate(change) {
    const operation = queue.then(async () => {
      const current = structuredClone(await read());
      const next = await change(current);
      await persist(next ?? current);
      announce();
      return structuredClone(next ?? current);
    });
    queue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  return {
    // The one-time notice that damaged settings were reset ({ message, movedTo, restoredFromBackup }), or null.
    takeRecovery() {
      const notice = recovery && { ...recovery, message: describeRecovery("settings", recovery) };
      recovery = null;
      return notice;
    },
    // The settings as last read or written, deep-frozen, without waiting. Before the first load()
    // there is nothing to show, so this throws instead of guessing at defaults.
    get() {
      if (!snapshot) throw new Error("Settings are not loaded yet");
      return snapshot;
    },
    // Changes only the given top-level keys; everything else stays as it is in the file now.
    patch(partial) {
      if (!partial || typeof partial !== "object" || Array.isArray(partial)) return Promise.reject(new TypeError("A settings patch must be an object"));
      if (HIDDEN_KEYS.some(key => Object.hasOwn(partial, key))) return Promise.reject(new TypeError("That setting has its own accessor"));
      const changes = structuredClone(partial);
      return mutate(current => normalize({ ...current, ...changes })).then(() => snapshot);
    },
    // Read-modify-write of one key: fn gets the latest value (a private copy) and returns the next one
    // (undefined removes the key). It runs inside the write queue, so keep it quick and never await
    // the store from inside it (that would wait on itself).
    update(key, fn) {
      if (typeof key !== "string" || !key || HIDDEN_KEYS.includes(key)) return Promise.reject(new TypeError("A settings key is required"));
      if (typeof fn !== "function") return Promise.reject(new TypeError("An update function is required"));
      return mutate(async current => {
        const value = await fn(current[key]);
        const next = { ...current };
        if (value === undefined) delete next[key];
        else next[key] = structuredClone(value);
        return normalize(next);
      }).then(() => snapshot);
    },
    // listener(next, prev, changedKeys) after each write that changed something. Returns a stop function.
    subscribe(listener) {
      if (typeof listener !== "function") throw new TypeError("A listener function is required");
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async load() {
      await queue;
      const settings = await read();
      return structuredClone(settings);
    },
    save(settings) {
      if (!settings || typeof settings !== "object" || Array.isArray(settings)) return Promise.reject(new TypeError("Settings must be an object"));
      return mutate(current => ({
        ...current,
        ...structuredClone(settings),
      }));
    },
  };
}

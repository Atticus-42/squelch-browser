import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { createSettingsStore } from "../settings-store.mjs";
import { welcomePatch } from "../welcome.mjs";
import { ACCENTS } from "../appearance.mjs";
import { SEARCH_ENGINES } from "../search-engines.mjs";
import { SHORTCUTS } from "../keyboard-shortcuts.mjs";

const html = await readFile(new URL("../ui/welcome.html", import.meta.url), "utf8");
const script = await readFile(new URL("../ui/welcome.mjs", import.meta.url), "utf8");
const tick = () => new Promise(resolve => setTimeout(resolve, 10));

async function tour(t, { fail = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "fox-welcome-"));
  const store = createSettingsStore({ filePath: join(dir, "settings.json") });
  await store.save({ allowlist: [], welcomeShown: true, search: { engine: "kagi", keywords: [] }, ui: { httpsOnly: false } });
  const dom = new JSDOM(html, { runScripts: "outside-only" });
  t.after(async () => { dom.window.close(); await rm(dir, { recursive: true, force: true }); });
  let finished = false;
  let imports = 0;
  dom.window.foxWelcome = {
    state: async () => ({ ok: true, appearance: { theme: "system", accent: "fox" }, accents: Object.entries(ACCENTS).map(([id, { name }]) => ({ id, name })), engines: SEARCH_ENGINES, engine: "kagi", privacy: null, sources: [{ key: "chrome:Default", label: "Google Chrome" }], shortcuts: SHORTCUTS }),
    apply: async choices => {
      if (fail) return { ok: false, error: "Disk is full." };
      await store.save(welcomePatch(await store.load(), choices));
      return { ok: true };
    },
    import: async () => { imports++; return { ok: true, bookmarks: 2, history: 0 }; },
    finish: async () => { finished = true; return { ok: true }; }
  };
  await dom.window.eval(`(async () => { ${script} })()`);
  const $ = selector => dom.window.document.querySelector(selector);
  const settle = async () => {
    const started = Date.now();
    do {
      await tick();
      if (!$("#skip-tour").disabled) return;
    } while (Date.now() - started < 5000);
    throw new Error("Welcome operation did not finish");
  };
  return { dom, $, store, finished: () => finished, imports: () => imports, async click(selector) { $(selector).click(); await settle(); }, async change(selector, value) { $(selector).value = value; $(selector).dispatchEvent(new dom.window.Event("change", { bubbles: true })); await settle(); } };
}

test("welcome saves chosen preferences, imports locally, and reaches the finish screen", async t => {
  const page = await tour(t);
  const { $, dom } = page;
  assert.equal(dom.window.document.activeElement.id, "look-title");
  await page.click('[name="theme"][value="light"]');
  await page.change("#accent", "blue");
  await page.click("#next");
  assert.equal(dom.window.document.activeElement.id, "import-title");
  await page.click("#import");
  assert.equal(page.imports(), 1);
  assert.match($("#import-status").textContent, /2 bookmarks/u);
  await page.click("#next");
  await page.click('[name="privacy"][value="balanced"]');
  await page.click("#next");
  await page.change("#engine", "brave");
  await page.click("#next");
  assert.equal($("#progress").value, 4);
  assert.match($("#shortcuts").textContent, /Ctrl\+E/u);
  assert.match($("#shortcuts").textContent, /Ctrl\+Shift\+T/u);
  assert.equal($("#next").hidden, true);
  const saved = await page.store.load();
  assert.equal(saved.appearance.theme, "light");
  assert.equal(saved.appearance.accent, "blue");
  assert.equal(saved.search.engine, "brave");
  assert.equal(saved.ui.httpsOnly, true);
  assert.equal(saved.ui.fingerprintProtection, false);
  await page.click("#start");
  assert.equal(page.finished(), true);
});

test("Back and Skip preserve choices and Skip tour closes without replacing preferences", async t => {
  const page = await tour(t);
  const before = await page.store.load();
  await page.click("#skip-step");
  await page.click("#back");
  assert.equal(page.$('[name="theme"]:checked').value, "system");
  for (let i = 0; i < 4; i++) await page.click("#skip-step");
  assert.deepEqual(await page.store.load(), before);
  await page.click("#skip-tour");
  assert.equal(page.finished(), true);
});

test("failed writes keep the current step and report the error", async t => {
  const page = await tour(t, { fail: true });
  await page.click("#skip-step");
  await page.click("#skip-step");
  await page.click('[name="privacy"][value="strict"]');
  await page.click("#next");
  assert.equal(page.$('[data-step="2"]').hidden, false);
  assert.match(page.$("#status").textContent, /Disk is full/u);
  assert.equal(page.$("#next").disabled, false);
});

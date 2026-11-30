import test from "node:test";
import assert from "node:assert/strict";
import { shouldShowWelcome, welcomePatch, PRIVACY_PRESETS } from "../welcome.mjs";

test("only a fresh profile opens the welcome tour", () => {
  assert.equal(shouldShowWelcome({}), true);
  for (const name of ["settings", "bookmarks", "history", "session"]) {
    assert.equal(shouldShowWelcome({ [name]: true }), false, name);
  }
  assert.equal(shouldShowWelcome({ shown: true }), false);
});

test("welcome choices preserve unrelated preferences and search keywords", () => {
  const settings = { allowlist: [], ui: { verticalTabs: true }, appearance: { density: "comfortable" }, search: { keywords: [{ keyword: "x", name: "Example", url: "https://example.org/?q=%s" }] }, bookmarks: [{ id: "saved" }] };
  const before = structuredClone(settings);
  const next = welcomePatch(settings, { theme: "light", accent: "blue", privacy: "strict", engine: "brave" });
  assert.deepEqual(settings, before);
  assert.deepEqual(next.bookmarks, settings.bookmarks);
  assert.deepEqual(next.search.keywords, settings.search.keywords);
  assert.equal(next.search.engine, "brave");
  assert.equal(next.appearance.theme, "light");
  assert.equal(next.appearance.accent, "blue");
  assert.equal(next.appearance.density, "comfortable");
  assert.equal(next.ui.verticalTabs, true);
  for (const [name, value] of Object.entries(PRIVACY_PRESETS.strict)) assert.equal(next.ui[name], value);
});

test("both privacy choices have explicit deterministic settings", () => {
  const strict = welcomePatch({ ui: { contentBlocking: false } }, { privacy: "strict" });
  const balanced = welcomePatch(strict, { privacy: "balanced" });
  assert.equal(balanced.ui.contentBlocking, true);
  assert.equal(balanced.ui.httpsOnly, true);
  assert.equal(balanced.ui.cookieReject, true);
  assert.equal(balanced.ui.fingerprintProtection, false);
  assert.equal(strict.ui.fingerprintProtection, true);
});

test("skipping leaves preferences alone and invalid choices cannot write settings", () => {
  const settings = { ui: { httpsOnly: false }, search: { engine: "kagi" } };
  assert.deepEqual(welcomePatch(settings, {}), settings);
  for (const input of [{ theme: "other" }, { accent: "other" }, { engine: "other" }, { privacy: "other" }, { ui: { contentBlocking: false } }, { theme: null }]) {
    assert.throws(() => welcomePatch(settings, input));
  }
});

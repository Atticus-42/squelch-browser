import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetBrowsing } from "../forget-browsing.mjs";
import { createHistoryStore } from "../history-store.mjs";
import { createRecentlyClosed } from "../recently-closed.mjs";
import { createWatchProgress } from "../watch-progress.mjs";

const HOUR = 3_600_000;
const OLD = "https://old.example/film";
const NEW = "https://www.films.example/watch?ep=1";
const SUB = "https://cdn.films.example/extra";

// Real stores: OLD was visited, watched and closed three hours before NEW and SUB.
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "squelch-forget-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = 100 * HOUR;
  const now = () => clock;
  const file = name => join(dir, name);
  const historyStore = createHistoryStore({ filePath: file("history.json"), now });
  const watchProgress = createWatchProgress({ filePath: file("watch.json"), now });
  const recentlyClosed = createRecentlyClosed({ filePath: file("closed.json"), now });
  let list = [];
  // The closed-tab list of a window, reduced to what forgetting touches.
  const manager = { forgetClosedTabs: match => { list = list.filter(entry => !match(entry)); } };
  const visit = url => {
    historyStore.record(url, `Title of ${url}`);
    watchProgress.record({ url, title: `Title of ${url}`, position: 900, duration: 2700 });
    list.push({ url, title: "", closedAt: clock });
  };
  visit(OLD);
  recentlyClosed.add({ kind: "tab", url: OLD, title: "Old" });
  clock += 3 * HOUR;
  visit(NEW);
  visit(SUB);
  recentlyClosed.add({ kind: "window", session: { activeIndex: 2, tabs: [{ url: NEW, title: "New" }, { url: SUB, title: "Sub" }, { url: OLD, title: "Old" }], split: { left: 1, right: 2 } } });
  const forget = scope => forgetBrowsing({ historyStore, watchProgress, recentlyClosed, tabManagers: [manager] }, scope);
  const seen = () => ({
    history: historyStore.exportEntries().map(entry => entry.url), watching: watchProgress.list().map(entry => entry.url), tabs: list.map(entry => entry.url),
    closed: recentlyClosed.list().map(entry => entry.kind === "tab" ? entry.url : entry.session.tabs.map(tab => tab.url))
  });
  return { forget, seen, now, recentlyClosed, onDisk: () => ["history.json", "watch.json", "closed.json"].map(name => readFileSync(file(name), "utf8")).join("\n") };
}

test("everything: no list and no file keeps a title", t => {
  const { forget, seen, onDisk } = setup(t);
  assert.equal(forget({ from: -Infinity }), 3);
  assert.deepEqual(seen(), { history: [], watching: [], tabs: [], closed: [] });
  assert.doesNotMatch(onDisk(), /example/u);
});

test("a time range: what is older stays", t => {
  const { forget, seen, now } = setup(t);
  assert.equal(forget({ from: now() - HOUR }), 2);
  assert.deepEqual(seen(), { history: [OLD], watching: [OLD], tabs: [OLD], closed: [OLD] });
});

test("a site: its subdomains too, and a closed window keeps its other tabs", t => {
  const { forget, seen, recentlyClosed, onDisk } = setup(t);
  assert.equal(forget({ host: "films.example" }), 2);
  assert.deepEqual(seen(), { history: [OLD], watching: [OLD], tabs: [OLD], closed: [OLD, [OLD]] });
  assert.equal(recentlyClosed.latest().session.activeIndex, 0, "the active tab is renumbered");
  assert.equal(recentlyClosed.latest().session.split, undefined, "a split that lost a side is gone");
  assert.doesNotMatch(onDisk(), /films\.example/u);
  forget({ host: "old.example" });
  assert.deepEqual(seen().closed, [], "a window with no tabs left is forgotten");
});

test("one entry: that page only, whatever its #part", t => {
  const { forget, seen } = setup(t);
  assert.equal(forget({ urls: [NEW] }), 1);
  assert.deepEqual(seen(), { history: [OLD, SUB], watching: [OLD, SUB], tabs: [OLD, SUB], closed: [OLD, [SUB, OLD]] });
  forget({ urls: [`${OLD}#scene`] });
  assert.deepEqual(seen().watching, [SUB], "a place is filed without the #part");
});

test("Settings and the History page both use the shared function", () => {
  const main = readFileSync(new URL("../main.mjs", import.meta.url), "utf8");
  const page = readFileSync(new URL("../features/history-page.mjs", import.meta.url), "utf8");
  assert.match(main, /"fox:settings:clear-history"[\s\S]{0,160}forgetEverywhere\(\{ from: -Infinity \}\)/u);
  assert.doesNotMatch(page, /historyStore\.(?:clear|removeRange|forgetSite|removeUrls)\(/u);
});

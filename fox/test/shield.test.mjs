import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CATEGORIES, dayKey, emptyCounts, estimateSavings, normalizeStatistics, recordStatistic, statisticsReport } from "../shield-stats.mjs";
import { createShieldStore } from "../shield-store.mjs";
import { createBlocker, createFilterListStore } from "../content-blocker.mjs";

const date = (day, hour = 12) => new Date(2026, 10, day, hour);
const add = (state, category, day, domain = "tracker.example", privateMode = false) => recordStatistic(state, { category, domain, private: privateMode }, date(day));

test("statistics retain only daily category totals and tracker host counts", () => {
  const state = normalizeStatistics();
  for (const category of CATEGORIES) add(state, category, 22);
  add(state, "trackers", 22);
  const report = statisticsReport(state, date(22));
  assert.deepEqual(report.totals.today, { trackers: 2, ads: 1, consent: 1, cookies: 1 });
  assert.deepEqual(state.domains, { "tracker.example": 2 });
  assert.deepEqual(Object.keys(state), ["days", "domains"]);
  assert.equal(recordStatistic(state, { category: "fingerprinting" }, date(22)), false);
});

test("private events leave no date, category or domain record", () => {
  const state = normalizeStatistics();
  for (const category of CATEGORIES) add(state, category, 22, "private-tracker.example", true);
  assert.deepEqual(state, { days: {}, domains: {} });
});

test("local midnight rolls the day without discarding all-time totals", () => {
  const state = normalizeStatistics();
  recordStatistic(state, { category: "ads" }, new Date(2026, 10, 21, 23, 59, 59));
  recordStatistic(state, { category: "trackers" }, new Date(2026, 10, 22, 0, 0, 0));
  assert.equal(dayKey(new Date(2026, 10, 22, 0)), "2026-11-22");
  const report = statisticsReport(state, date(22));
  assert.equal(report.totals.today.ads, 0);
  assert.equal(report.totals.today.trackers, 1);
  assert.equal(report.totals.all.ads, 1);
});

test("calendar weeks start Monday and include Sunday", () => {
  const state = normalizeStatistics();
  for (const day of [15, 16, 22, 23]) add(state, "ads", day);
  assert.equal(statisticsReport(state, date(22)).totals.week.ads, 2);
  assert.equal(statisticsReport(state, date(23)).totals.week.ads, 1);
  assert.equal(statisticsReport(state, date(22)).totals.all.ads, 3, "future dates do not inflate period totals");
});

test("chart fills fourteen local dates across month and year boundaries", () => {
  const state = normalizeStatistics();
  const report = statisticsReport(state, new Date(2027, 0, 4));
  assert.equal(report.days.length, 14);
  assert.equal(report.days[0].day, "2026-12-22");
  assert.equal(report.days.at(-1).day, "2027-01-04");
  assert.ok(report.days.every(day => day.total === 0 && day.cookies === 0));
});

test("estimates use network requests only and expose bytes and milliseconds", () => {
  assert.deepEqual(estimateSavings({ trackers: 2, ads: 3, consent: 1, cookies: 100 }), { bytes: 307200, milliseconds: 60 });
  assert.deepEqual(estimateSavings(emptyCounts()), { bytes: 0, milliseconds: 0 });
});

test("loading validates domains, dates and totals and strips unrelated data", () => {
  const state = normalizeStatistics({
    visited: "https://first-party.example/private-path",
    days: { "2026-11-22": { trackers: 3, ads: -2, consent: 1.5, cookies: Infinity, url: "first-party.example" }, "2026-02-30": { ads: 99 } },
    domains: { "good.example": 4, "https://bad.example/path": 5, "first-party.example/path": 2, "negative.example": -1 }
  });
  assert.deepEqual(state, { days: { "2026-11-22": { trackers: 3, ads: 0, consent: 0, cookies: 0 } }, domains: { "good.example": 4 } });
  for (let i = 0; i < 12; i++) add(state, "trackers", 22, `tracker${i}.example`);
  assert.equal(statisticsReport(state, date(22)).domains.length, 10);
  assert.equal(statisticsReport(state, date(22)).domains[0].domain, "good.example");
});

test("store persists aggregates, survives restart, and reset cancels pending writes", async t => {
  const directory = mkdtempSync(join(tmpdir(), "fox-shield-store-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "stats.json");
  const store = createShieldStore(file);
  store.record({ category: "trackers", domain: "tracker.example", pageUrl: "https://visited.example/secret" });
  store.record({ category: "trackers", domain: "private.example", private: true });
  assert.equal(store.flush(), true);
  const disk = readFileSync(file, "utf8");
  assert.ok(!disk.includes("visited") && !disk.includes("private.example") && !disk.includes("pageUrl"));
  assert.equal(createShieldStore(file).report().totals.all.trackers, 1);
  store.record({ category: "ads" });
  assert.equal(store.reset(), true);
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { days: {}, domains: {} });
});

test("corrupt stores recover and failed writes remain visible", t => {
  const directory = mkdtempSync(join(tmpdir(), "fox-shield-corrupt-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "stats.json");
  writeFileSync(file, "broken{");
  assert.deepEqual(createShieldStore(file).report().totals.all, emptyCounts());
  const blockedPath = join(directory, "directory"); mkdirSync(blockedPath);
  const store = createShieldStore(blockedPath);
  store.record({ category: "ads" });
  assert.equal(store.flush(), false);
  assert.equal(store.report().storageError, true);
});

test("filter provenance classifies trackers before ads without double counting", async t => {
  const directory = mkdtempSync(join(tmpdir(), "fox-shield-lists-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const lists = [{ name: "easylist" }, { name: "easyprivacy" }];
  writeFileSync(join(directory, "easylist.txt"), "[Adblock Plus 2.0]\n||ads.example^\n||shared.example^\n");
  writeFileSync(join(directory, "easyprivacy.txt"), "[Adblock Plus 2.0]\n||tracker.example^\n||shared.example^\n@@||safe.tracker.example^\n");
  const blocker = await createFilterListStore({ directory, lists }).load();
  const category = host => blocker.categoryFor({ url: `https://${host}/path`, pageUrl: "https://visited.example/", resourceType: "script" });
  assert.equal(category("ads.example"), "ads");
  assert.equal(category("sub.tracker.example"), "trackers");
  assert.equal(category("shared.example"), "trackers");
  assert.equal(category("safe.tracker.example"), null);
  assert.equal(category("visited.example"), null);
  assert.equal(category("unlisted.example"), null);
  assert.equal(createBlocker().categoryFor({ url: "invalid" }), null);
});

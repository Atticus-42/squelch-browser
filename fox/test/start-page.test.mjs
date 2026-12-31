// The start page's logic: saved choices, what the page is told, and Before bed's arithmetic.
process.env.TZ = "Europe/London"; // for the nights the clocks change
import test from "node:test";
import assert from "node:assert/strict";
import { createOpenChoices, favouritesOf, siteRoots, startPageOf, validStartPage, withStartChoice } from "../start-page.mjs";
import { bedPlan, bedtimeDate, hourMarks, moveBedtime, spanLabel } from "../ui/newtab-bed.mjs";
import { matchRecent, readStart, sitesOf } from "../ui/newtab-data.mjs";

const HALF_ELEVEN = 23 * 60 + 30;
const film = (title, leftMinutes, extra = {}) => ({ url: `https://films.test/${encodeURIComponent(title)}`, title, position: 3600, duration: 3600 + leftMinutes * 60, ...extra });

test("settings from before the start page had choices give Desk and the ordinary bedtime", () => {
  assert.deepEqual(startPageOf({ ui: { continueWatching: true } }), { template: "desk", bedtime: HALF_ELEVEN, clock: true, logo: true, squelch: true });
  assert.deepEqual(startPageOf({ startPage: { template: "wall", bedtime: 5000, clock: "no", logo: false } }), { template: "desk", bedtime: HALF_ELEVEN, clock: true, logo: false, squelch: true });
});

test("choosing a start page in Settings keeps the other choices, and an edition's own page can be taken back", () => {
  const picked = withStartChoice({ bedtime: 60, clock: false }, "desk");
  assert.deepEqual(picked, { template: "desk", bedtime: 60, clock: false, logo: true, squelch: true });
  assert.deepEqual(withStartChoice(picked, "own"), { ...picked, squelch: false });
  assert.equal(startPageOf({ startPage: withStartChoice(picked, "own") }).squelch, false, "a page chosen in Settings stays chosen");
  assert.equal(withStartChoice(picked, "wall"), null);
});

test("only real choices can be saved", () => {
  assert.ok(validStartPage("template", "desk") && validStartPage("bedtime", 0) && validStartPage("clock", false));
  for (const [name, value] of [["template", "x"], ["bedtime", 1440], ["bedtime", 1.5], ["bedtime", "60"], ["logo", 1], ["__proto__", true]]) assert.equal(validStartPage(name, value), false, `${name} ${value}`);
});

test("with details hidden, sites keep only their front page and host name", () => {
  const roots = siteRoots([{ url: "https://www.films.test/watch/secret-film?ep=1", title: "Secret Film" }, { url: "https://films.test/other", title: "Other" }, { url: "https://www.films.test/x", title: "x" }, { url: "file:///C:/a", title: "a" }]);
  assert.deepEqual(roots, [{ url: "https://www.films.test/", title: "films.test" }, { url: "https://films.test/", title: "films.test" }]);
  assert.doesNotMatch(JSON.stringify(roots), /secret|other/iu);
});

test("favourites on the bookmarks bar come before those in folders", () => {
  const items = favouritesOf([{ url: "https://a.test", title: "A", folder: "Films" }, { url: "javascript:1", title: "J" }, { url: "https://b.test", title: "B" }]);
  assert.deepEqual(items.map(item => item.title), ["B", "A"]);
});

test("a choice made on the start page is used once and not much later", () => {
  let at = 0;
  const choices = createOpenChoices({ now: () => at, keepMs: 1000 });
  assert.equal(choices.set("k", "explode"), false);
  assert.ok(choices.set("k", "resume"));
  assert.equal(choices.take("other"), null);
  assert.equal(choices.take("k", false), null, "another video on the page leaves it");
  assert.equal(choices.take("k"), "resume");
  assert.equal(choices.take("k"), null);
  choices.set("k", "over"); at = 1001;
  assert.equal(choices.take("k"), null);
});

test("the page's data is checked; an address without data means ask again", () => {
  assert.equal(readStart(""), null);
  assert.equal(readStart("#"), null);
  assert.equal(readStart("#%5B%5D"), null);
  const data = readStart(`#${encodeURIComponent(JSON.stringify({ watching: [film("A", 10), { url: "javascript:alert(1)" }], start: { template: "nope", bedtime: -1 }, search: "http://x/%s" }))}`);
  assert.deepEqual([data.films.length, data.template, data.bedtime, data.search], [1, "desk", HALF_ELEVEN, null]);
  // Even if films were sent by mistake, hidden wins.
  assert.equal(readStart(encodeURIComponent(JSON.stringify({ viewing: "hidden", watching: [film("A", 10)] }))).films.length, 0);
});

test("sites are listed once and not again when they are favourites", () => {
  const recent = ["https://a.test/x", "https://www.a.test/y", "https://b.test/", "https://c.test/z"].map(url => ({ url, title: "" }));
  assert.deepEqual(sitesOf(recent, [{ url: "https://b.test/" }]).map(item => item.title), ["a.test", "c.test"]);
  assert.equal(matchRecent(recent, "  ").length, 0);
  assert.equal(matchRecent(recent, "A.test X").length, 1);
});

test("bedtime is the coming one, also when it is past midnight", () => {
  const evening = new Date(2026, 11, 24, 20, 52);
  assert.equal(bedtimeDate(HALF_ELEVEN, evening).getTime(), new Date(2026, 11, 24, 23, 30).getTime());
  assert.equal(bedtimeDate(60, evening).getTime(), new Date(2026, 11, 25, 1, 0).getTime());
  assert.equal(bedtimeDate(60, new Date(2026, 11, 25, 0, 20)).getTime(), new Date(2026, 11, 25, 1, 0).getTime());
  // Twenty past midnight with an 23:30 bedtime is late, not 23 hours early.
  assert.equal(bedtimeDate(HALF_ELEVEN, new Date(2026, 11, 25, 0, 20)).getTime(), new Date(2026, 11, 24, 23, 30).getTime());
  assert.equal(bedtimeDate(HALF_ELEVEN, new Date(2026, 11, 25, 9, 0)).getTime(), new Date(2026, 11, 25, 23, 30).getTime());
  assert.equal(moveBedtime(0, -15), 1425);
  assert.equal(moveBedtime(1425, 15), 0);
});

test("the night the clocks go back has its extra hour", () => {
  const plan = bedPlan([film("Long", 200)], 120, new Date(2026, 9, 24, 23, 0)); // bed at 02:00, four hours away
  assert.equal(plan.until, 4 * 3600_000);
  assert.equal(plan.rows[0].inTime, true);
});

test("which films fit, on one true scale, leaving out unknown lengths", () => {
  const now = new Date(2026, 11, 24, 23, 0);
  const films = [film("Too long", 91), film("Just fits", 90), film("Short", 10), film("Live", 0, { duration: Infinity }), film("Odd", 0, { position: 9, duration: 0 }), film("At the end", 0)];
  const plan = bedPlan(films, 30, now); // 00:30
  assert.deepEqual(plan.rows.map(row => [row.film.title, row.inTime]), [["Short", true], ["Just fits", true], ["Too long", false]]);
  assert.equal(plan.inTime, 2);
  assert.equal(plan.unknown, 3);
  assert.equal(plan.rows[1].end, plan.line, "a film ending at bedtime ends exactly on the line");
  assert.ok(plan.rows.every(row => row.end > 0 && row.end < 1) && plan.line < 1);
  assert.deepEqual(hourMarks(plan, now).map(mark => mark.label), ["00:00"]);
});

test("after bedtime nothing fits and the line stays at now", () => {
  const plan = bedPlan([film("A", 5)], HALF_ELEVEN, new Date(2026, 11, 25, 0, 20));
  assert.deepEqual([plan.late, plan.line, plan.inTime], [true, 0, 0]);
  assert.equal(spanLabel(plan.until), "50 min");
  assert.equal(spanLabel(2 * 3600_000 + 38.9 * 60_000), "2 h 38 min");
});

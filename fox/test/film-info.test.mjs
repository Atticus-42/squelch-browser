import test from "node:test";
import assert from "node:assert/strict";
import { filmTitle, filmTimes, formatClock, formatLeft, formatFinish, boltShare } from "../ui/film-info.mjs";

const url = "https://www.streamdock.example/watch/1";

test("only clear wrappers and the matching site's name leave the title", () => {
  const original = "(3) Watch The Copper Saint (2021) Full Movie HD | StreamDock";
  assert.deepEqual(filmTitle({ title: original, url }), {
    title: "The Copper Saint", original, year: 2021, season: null, episode: null
  });
  for (const title of ["[1080p] Paper Lanterns", "Paper Lanterns [1080p]", "Watch online free Paper Lanterns", "Paper Lanterns - Watch online free"]) {
    assert.equal(filmTitle({ title, url }).title, "Paper Lanterns");
  }
  assert.equal(filmTitle({ title: "Watch Winter Has Two Doors Online Free 1080p | StreamDock", url }).title, "Winter Has Two Doors");
  assert.equal(filmTitle({ title: "Paper Lanterns - OtherSite", url }).title, "Paper Lanterns - OtherSite");
  assert.equal(filmTitle({ title: "Paper Lanterns - StreamDock", url: "broken" }).title, "Paper Lanterns - StreamDock");
  assert.equal(filmTitle({ title: "StreamDock - Paper Lanterns", url }).title, "Paper Lanterns");
  assert.equal(filmTitle({ title: "Watch Watch the Skies Full Movie HD", url }).title, "Watch the Skies");
  assert.equal(filmTitle({ title: "海辺の古い時計屋 - 映画館", url: "https://映画館.example/watch" }).title, "海辺の古い時計屋");
  assert.equal(filmTitle({ title: "رسائل لم تصل (٢٠٢١)", url }).year, 2021);
});

test("real titles, punctuation, scripts and emoji survive", () => {
  for (const title of ["Watchmen", "Watch the Skies", "HD 189733 b", "1917", "2012", "Se7en", "9-1-1", "Spider-Man - Homecoming", "Why Nobody Buys Umbrellas Anymore | Explained", "A Film in 2023", "海辺の古い時計屋", "愛", "رسائل لم تصل", "Ang Huling Bangka sa Laguna", "🚀🌙", "🔥🔥🔥", "<img src=x onerror=alert(1)> & Friends"]) {
    assert.deepEqual(filmTitle({ title, url }), { title, original: title, year: null, season: null, episode: null });
  }
  assert.equal(filmTitle({ title: " Watch the Skies  ", url }).original, " Watch the Skies  ");
});

test("metadata is explicit; a doubtful or empty remainder keeps the original", () => {
  assert.deepEqual(filmTitle({ title: "Harrow Street S01E03 - StreamDock", url }), {
    title: "Harrow Street", original: "Harrow Street S01E03 - StreamDock", year: null, season: 1, episode: 3
  });
  const title = "The Understudies: Season 2 Episode 7 “Cold Read”";
  assert.deepEqual(filmTitle({ title, url }), { title, original: title, year: null, season: 2, episode: 7 });
  assert.equal(filmTitle({ title: "深夜食堂車 第３話", url }).episode, 3);
  assert.equal(filmTitle({ title: "قطار الساعة السابعة - الحلقة ٣", url }).episode, 3);
  assert.equal(filmTitle({ title: "Marsh & Daughters Season 3 Episode 4", url }).title, "Marsh & Daughters");
  for (const title of ["Episode 5", "(2021)", "Watch X Full Movie HD", "Watch Full Movie HD", "Full Movie HD - StreamDock", "[1080p]", "(3)", "StreamDock"]) {
    assert.equal(filmTitle({ title, url }).title, title);
  }
  assert.deepEqual(filmTitle(), { title: "", original: "", year: null, season: null, episode: null });
});

test("time calculations keep fractional seconds and do not mutate now", () => {
  const now = new Date(2026, 11, 24, 23, 50);
  const stamp = now.getTime();
  const times = filmTimes({ position: 17.25, duration: 101.5, now });
  assert.equal(times.share, 17.25 / 101.5);
  assert.equal(times.left, 84.25);
  assert.ok(times.finish instanceof Date);
  assert.equal(times.finish.getTime(), stamp + 84250);
  assert.equal(now.getTime(), stamp);
  assert.deepEqual(filmTimes({ position: 60, duration: 60, now: stamp }), { share: 1, left: 0, finish: now });
  assert.equal(filmTimes({ position: 0, duration: 60, now }).share, 0);
});

test("unknown, live and corrupt lengths or positions never invent progress", () => {
  const empty = { share: null, left: null, finish: null };
  for (const duration of [undefined, null, 0, -1, Infinity, -Infinity, NaN, "600", {}, true]) {
    assert.deepEqual(filmTimes({ duration, position: 5 }), empty);
  }
  for (const position of [undefined, null, -1, 61, Infinity, NaN, "30", true]) {
    assert.deepEqual(filmTimes({ duration: 60, position }), empty);
  }
  assert.deepEqual(filmTimes(), empty);
  assert.equal(filmTimes({ position: 0, duration: 10, now: new Date(NaN) }).finish, null);
  assert.equal(filmTimes({ position: 0, duration: Number.MAX_VALUE, now: 0 }).finish, null);
});

test("clock and remaining-time copy have clear unit boundaries", () => {
  for (const [seconds, clock] of [[0, "0:00"], [2537.9, "42:17"], [6137, "1:42:17"], [360000, "100:00:00"]]) assert.equal(formatClock(seconds), clock);
  for (const [seconds, left] of [[0, "less than a minute left"], [59.9, "less than a minute left"], [60, "1 min left"], [720, "12 min left"], [3600, "1 h left"], [3900, "1 h 5 min left"]]) assert.equal(formatLeft(seconds), left);
  for (const bad of [null, undefined, NaN, Infinity, -1, "60"]) {
    assert.equal(formatClock(bad), "");
    assert.equal(formatLeft(bad), "");
  }
});

test("finish copy compares local calendar dates across midnight and year rollover", () => {
  const now = new Date(2026, 11, 31, 23, 50);
  assert.equal(formatFinish(new Date(2026, 11, 31, 23, 55), now), "at 23:55");
  const finish = filmTimes({ position: 0, duration: 1800, now }).finish;
  assert.equal(formatFinish(finish, now), "tomorrow at 00:20");
  assert.equal(formatFinish(new Date(2027, 0, 2, 1, 5), now), "on 2 Jan 2027 at 01:05");
  assert.equal(formatFinish(new Date(2026, 10, 30, 1, 5), now), "on 30 Nov 2026 at 01:05");
  assert.equal(formatFinish(new Date(2026, 0, 1, 1), new Date(2026, 0, 31, 1)), "on 1 Jan 2026 at 01:00");
  for (const date of [null, undefined, new Date(NaN), "tomorrow"]) assert.equal(formatFinish(date, now), "");
  assert.equal(formatFinish(finish, new Date(NaN)), "");
});

test("the decorative bolt stays bounded without changing true progress", () => {
  for (const [share, expected] of [[-1, .15], [0, .15], [.4, .4], [1, .85], [2, .85], [NaN, .15], [null, .15], [Infinity, .85], [-Infinity, .15]]) assert.equal(boltShare(share), expected);
});

test("a complete wrapper drops a site name that does not match the address", () => {
  const read = filmTitle({ title: "Watch Some Film (2021) Full Movie HD - OtherName", url: "https://stream.example/w/1" });
  assert.deepEqual([read.title, read.year], ["Some Film", 2021]);
  assert.equal(filmTitle({ title: "Watch the Skies - A True Story", url: "https://stream.example/w/2" }).title, "Watch the Skies - A True Story");
});

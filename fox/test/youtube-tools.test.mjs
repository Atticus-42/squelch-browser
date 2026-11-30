import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  cleanChannelSpeeds, cleanSpeed, dislikeUrl, formatCount, MAX_CHANNEL_SPEEDS, parseDislikeResponse, setChannelSpeed, validChannel, youtubeToolsConfig
} from "../youtube-tools.mjs";

const page = createRequire(import.meta.url)("../preload-youtube.cjs");

test("formats counts the way YouTube formats likes", () => {
  assert.deepEqual([0, 7, 999, 1000, 1234, 1999, 9999, 10_000, 12_345, 123_456, 999_999].map(formatCount),
    ["0", "7", "999", "1K", "1.2K", "1.9K", "9.9K", "10K", "12K", "123K", "999K"]);
  assert.deepEqual([1_000_000, 1_250_000, 15_000_000, 2_400_000_000].map(formatCount), ["1M", "1.2M", "15M", "2.4B"]);
  assert.equal(formatCount(-3), "");
  assert.equal(formatCount("abc"), "");
});

test("reads the dislike API answer and refuses bad ones", () => {
  assert.deepEqual(parseDislikeResponse({ id: "x", likes: 5000, dislikes: 1234, rating: 4.6 }), { dislikes: 1234, likes: 5000, text: "1.2K" });
  assert.deepEqual(parseDislikeResponse({ dislikes: "42" }), { dislikes: 42, likes: null, text: "42" });
  for (const bad of [null, undefined, "x", [], {}, { dislikes: null }, { dislikes: -1 }, { dislikes: "many" }, { dislikes: Infinity }]) assert.equal(parseDislikeResponse(bad), null, JSON.stringify(bad));
  assert.equal(dislikeUrl("dQw4w9WgXcQ"), "https://returnyoutubedislikeapi.com/votes?videoId=dQw4w9WgXcQ");
  assert.equal(dislikeUrl("a b", "http://127.0.0.1:9/votes"), "http://127.0.0.1:9/votes?videoId=a%20b");
});

test("keeps a size-capped speed per channel, newest last", () => {
  assert.equal(cleanSpeed(1.5), 1.5);
  assert.equal(cleanSpeed("1.256"), 1.26);
  for (const bad of [0, 0.1, 17, NaN, "fast", null]) assert.equal(cleanSpeed(bad), null);
  assert.deepEqual(setChannelSpeed({}, "@fox", 2), { "@fox": 2 });
  assert.deepEqual(Object.keys(setChannelSpeed({ "@a": 1.5, "@b": 2 }, "@a", 1.25)), ["@b", "@a"], "an update counts as the newest");
  assert.deepEqual(setChannelSpeed({ "@a": 1.5 }, "@a", 99), { "@a": 1.5 }, "bad speeds change nothing");
  assert.deepEqual(setChannelSpeed({ "@a": 1.5 }, "has space", 2), { "@a": 1.5 });
  let map = {};
  for (let index = 0; index < MAX_CHANNEL_SPEEDS + 25; index++) map = setChannelSpeed(map, `@channel${index}`, 1.5);
  assert.equal(Object.keys(map).length, MAX_CHANNEL_SPEEDS);
  assert.ok(!("@channel0" in map) && "@channel524" in map, "the oldest entries go first");
  assert.equal(Object.keys(setChannelSpeed(map, "@new", 3, 10)).length, 10, "a smaller cap trims too");
  assert.deepEqual(cleanChannelSpeeds({ "@ok": 2, "@bad": "x", "123": 2, "": 2 }), { "@ok": 2 });
  assert.deepEqual(cleanChannelSpeeds("nonsense"), {});
  assert.equal(validChannel("channel/UC123"), true);
});

test("hands the page its settings with defaults", () => {
  const config = youtubeToolsConfig({ prefs: { youtubeCinema: true, youtubeLoop: false }, channelSpeeds: { "@a": 2 }, defaultSpeed: 1.25 });
  assert.deepEqual(config, { dislikes: true, volume: true, cinema: true, loop: false, channelSpeed: true, hideEndCards: false, screenshot: true, expand: true, channelSpeeds: { "@a": 2 }, defaultSpeed: 1.25 });
  assert.equal(youtubeToolsConfig().defaultSpeed, 1);
  assert.equal(youtubeToolsConfig().cinema, true);
  assert.equal(youtubeToolsConfig().expand, true);
  assert.equal(youtubeToolsConfig({ prefs: { youtubeCinema: false, youtubeExpand: false } }).cinema, false);
  assert.equal(youtubeToolsConfig({ prefs: { youtubeCinema: false, youtubeExpand: false } }).expand, false);
});

test("clamps the volume boost between 100% and 300%", () => {
  assert.equal(page.clampGain(1), 1);
  assert.equal(page.clampGain(0.2), 1);
  assert.equal(page.clampGain(-5), 1);
  assert.equal(page.clampGain(2.456), 2.46);
  assert.equal(page.clampGain(3), 3);
  assert.equal(page.clampGain(9), 3);
  assert.equal(page.clampGain(Infinity), 1);
  assert.equal(page.clampGain("abc"), 1);
  assert.equal(page.clampGain(5, 4), 4);
});

test("moves the volume in 5% steps within 0 to 100%", () => {
  assert.equal(page.stepVolume(0.5, 1), 0.55);
  assert.equal(page.stepVolume(0.5, -1), 0.45);
  assert.equal(page.stepVolume(0.98, 1), 1);
  assert.equal(page.stepVolume(0.02, -1), 0);
  assert.equal(page.stepVolume(NaN, -1), 0.95);
});

test("names screenshots after the video and the time", () => {
  assert.equal(page.screenshotName("My video", 75.9), "My video 01-15.png");
  assert.equal(page.screenshotName('A/B: "C"?', 0), "AB C 00-00.png");
  assert.equal(page.screenshotName("", 3725), "YouTube 62-05.png");
  assert.equal(page.screenshotName("Ends with dots...", 5), "Ends with dots 00-05.png");
  assert.ok(page.screenshotName("x".repeat(500), 5).length < 140);
  assert.equal(page.channelFromHref("/@fox/videos"), "@fox");
  assert.equal(page.channelFromHref("https://www.youtube.com/channel/UCabc123"), "channel/UCabc123");
  assert.equal(page.channelFromHref("/watch?v=abc"), "");
});

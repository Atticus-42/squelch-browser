import test from "node:test";
import assert from "node:assert/strict";

import { canTryDownload, checksumFor, downloadArgs, formatChoices, friendlyError, isDrmSite, isVideoSite, netscapeCookies, parseLine } from "../ytdlp.mjs";

test("any web page can be tried, except DRM-protected services", () => {
  assert.equal(canTryDownload("https://www.youtube.com/watch?v=abc"), true);
  assert.equal(canTryDownload("https://example.com/news/clip"), true);
  assert.equal(canTryDownload("https://www.netflix.com/watch/1"), false);
  assert.equal(isDrmSite("https://open.spotify.com/track/1"), true);
  assert.equal(canTryDownload("file:///C:/video.mp4"), false);
  assert.equal(isVideoSite("https://m.youtube.com/shorts/x"), true);
  assert.equal(isVideoSite("https://example.com/"), false);
});

test("reads the published checksum for one file", () => {
  const sums = "aa".repeat(32) + "  yt-dlp\n" + "bb".repeat(32) + "  yt-dlp.exe\n";
  assert.equal(checksumFor(sums, "yt-dlp.exe"), "bb".repeat(32));
  assert.equal(checksumFor(sums, "other.exe"), null);
});

test("offers best, each lower standard quality, and MP3", () => {
  const info = { formats: [
    { vcodec: "avc1", acodec: "none", height: 1080, filesize: 50_000_000 },
    { vcodec: "avc1", acodec: "none", height: 720, filesize: 25_000_000 },
    { vcodec: "avc1", acodec: "none", height: 360, filesize: 8_000_000 },
    { vcodec: "none", acodec: "mp4a", filesize: 4_000_000 }
  ] };
  const choices = formatChoices(info);
  assert.deepEqual(choices.map(choice => choice.id), ["best", "h720", "h480", "h360", "mp3"]);
  assert.equal(choices[0].label, "Best quality (1080p)");
  assert.equal(choices[0].size, 54_000_000);
  assert.equal(choices.at(-1).size, 4_000_000);
  assert.deepEqual(formatChoices({ formats: [{ vcodec: "none", acodec: "opus", filesize: 1 }] }).map(choice => choice.id), ["mp3"]);
});

test("builds yt-dlp's command line", () => {
  const args = downloadArgs({ url: "https://x.example/v", choice: "h720", folder: "C:\Videos", ffmpegDir: "C:\ff", cookiesFile: "C:\c.txt" });
  assert.equal(args[args.indexOf("-f") + 1], "bv*[height<=720]+ba/b[height<=720]/b");
  assert.ok(args.includes("--no-playlist") && args.includes("--merge-output-format"));
  assert.equal(args[args.indexOf("--cookies") + 1], "C:\c.txt");
  assert.deepEqual(args.slice(-2), ["--", "https://x.example/v"], "the address can never be read as an option");
  const mp3 = downloadArgs({ url: "u", choice: "mp3", folder: "C:\Music", ffmpegDir: "C:\ff" });
  assert.ok(mp3.includes("-x") && mp3[mp3.indexOf("--audio-format") + 1] === "mp3");
});

test("reads progress, the finished file, and errors", () => {
  assert.deepEqual(parseLine("FOXP 1048576 10485760 NA 524288.5 17"), { type: "progress", received: 1048576, total: 10485760, speed: 524288.5, eta: 17 });
  assert.deepEqual(parseLine("FOXP 10 NA 2000 NA NA"), { type: "progress", received: 10, total: 2000, speed: 0, eta: null });
  assert.deepEqual(parseLine("FOXFILE C:\Videos\Clip [x].mp4"), { type: "file", path: "C:\Videos\Clip [x].mp4" });
  assert.equal(parseLine("[Merger] Merging formats into ...").type, "stage");
  assert.equal(parseLine("[youtube] abc: Downloading webpage"), null);
  assert.match(friendlyError("WARNING: x\nERROR: [generic] Unsupported URL: https://x"), /No downloadable video/u);
  assert.match(friendlyError("ERROR: This video is DRM protected"), /DRM/u);
  assert.match(friendlyError("ERROR: [instagram] x: Requested content is not available, rate-limit reached or login required. Use --cookies"), /signed in/u);
});

test("writes the site's cookies in the format yt-dlp reads", () => {
  const text = netscapeCookies([{ domain: ".example.com", path: "/", secure: true, expirationDate: 1900000000.5, name: "sid", value: "a\tb" }, { name: "" }]);
  assert.match(text, /^# Netscape HTTP Cookie File/u);
  assert.ok(text.includes(".example.com\tTRUE\t/\tTRUE\t1900000000\tsid\ta b"));
  assert.equal(text.trim().split("\n").length, 3);
});

test("plain HTML5 videos without details still get Best and MP3", async () => {
  const { formatChoices } = await import("../ytdlp.mjs");
  assert.deepEqual(formatChoices({ formats: [{ url: "https://x.example/clip.mp4", ext: "mp4" }] }).map(choice => choice.id), ["best", "mp3"]);
  assert.deepEqual(formatChoices({}).map(choice => choice.id), ["best", "mp3"]);
});

test("reads YouTube json3 captions and WebVTT, dropping rolling repeats", async () => {
  const { parseCaptions, transcriptText, pickCaptionFile, isVideoPageUrl, transcriptArgs } = await import("../ytdlp.mjs");
  const json3 = JSON.stringify({ events: [
    { tStartMs: 1200, segs: [{ utf8: "All right, so here we are" }] },
    { tStartMs: 3000, segs: [{ utf8: "All right, so here we are" }, { utf8: " in front of the elephants" }] },
    { tStartMs: 25000, segs: [{ utf8: "\n" }] },
    { tStartMs: 26000, segs: [{ utf8: "they have really long trunks" }] }
  ] });
  assert.deepEqual(parseCaptions(json3), [
    { start: 1200, text: "All right, so here we are" },
    { start: 3000, text: "in front of the elephants" },
    { start: 26000, text: "they have really long trunks" }
  ]);
  const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<c>Foxes</c> are fast &amp; clever\n\n01:02:03.500 --> 01:02:05.000\nLater claim";
  assert.deepEqual(parseCaptions(vtt), [{ start: 1000, text: "Foxes are fast & clever" }, { start: 3723500, text: "Later claim" }]);
  assert.equal(transcriptText(parseCaptions(json3)), "[0:01] All right, so here we are in front of the elephants\n[0:26] they have really long trunks");
  assert.match(transcriptText([{ start: 0, text: "x".repeat(100) }], 50), /transcript cut here/u);
  assert.equal(pickCaptionFile(["a.es-orig.json3", "a.en.json3", "a.en.vtt"], "es"), "a.en.json3");
  assert.equal(pickCaptionFile(["a.de-en.json3", "a.es-orig.json3"], "es"), "a.es-orig.json3");
  assert.equal(pickCaptionFile(["a.info.json"]), null);
  assert.equal(isVideoPageUrl("https://www.youtube.com/watch?v=abc"), true);
  assert.equal(isVideoPageUrl("https://youtu.be/abc"), true);
  assert.equal(isVideoPageUrl("https://www.youtube.com/results?search_query=x"), false);
  assert.equal(isVideoPageUrl("https://www.youtube.com/"), false);
  assert.equal(isVideoPageUrl("https://vimeo.com/12345"), true);
  assert.equal(isVideoPageUrl("https://news.example/story"), false);
  const args = transcriptArgs({ url: "https://y.example/v", folder: "C:\t" });
  assert.ok(args.includes("--skip-download") && args.includes("--write-auto-subs") && !args.includes("-f"));
  assert.deepEqual(args.slice(-2), ["--", "https://y.example/v"]);
});

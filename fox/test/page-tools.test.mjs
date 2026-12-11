import test from "node:test";
import assert from "node:assert/strict";

import { cleanRedditFilters, fingerprintSeed, oldRedditUrl, frameConfig, pageToolsConfig } from "../page-tools.mjs";

const prefs = { fingerprintProtection: true, backspaceBack: true, videoSpeed: true, scrollToTop: true };

test("each page gets the tools that are on; Reddit tools only on Reddit", () => {
  const config = pageToolsConfig({ url: "https://news.example/story", prefs, site: "news.example", sessionSecret: "s1" });
  assert.deepEqual({ ...config, seed: undefined, videoButton: config.videoButton && { youtube: config.videoButton.youtube }, jsonViewer: Boolean(config.jsonViewer?.source), filmMode: Boolean(config.filmMode?.source) }, { fingerprint: true, seed: undefined, backspaceBack: true, videoSpeed: true, videoSpeedValue: 1, scrollToTop: true, videoButton: { youtube: false }, overlayBlocker: true, popupBlocker: true, youtubeAds: false, reddit: null, jsonViewer: true, mediaSniffer: true, resumeVideos: true, filmMode: true });
  const reddit = pageToolsConfig({ url: "https://old.reddit.com/r/pics", prefs, site: "reddit.com", sessionSecret: "s1", redditFilters: { subreddits: ["r/Politics"] } });
  assert.equal(reddit.reddit.hidePromoted, true);
  assert.deepEqual(reddit.reddit.subreddits, ["politics"]);
  assert.equal(pageToolsConfig({ url: "not a url", prefs, sessionSecret: "s" }), null);
});

test("an embedded frame gets only the video tools, and protected services no stream finder", () => {
  const full = pageToolsConfig({ url: "https://player.example/embed/1", prefs, site: "player.example", sessionSecret: "s" });
  const frame = frameConfig(full);
  assert.deepEqual(Object.keys(frame).sort(), ["filmMode", "mediaSniffer", "resumeVideos", "subframe", "videoButton", "videoSpeed", "videoSpeedValue"]);
  assert.equal(frame.subframe, true);
  assert.equal(frame.mediaSniffer, true);
  assert.equal(frameConfig(null), null);
  assert.equal(pageToolsConfig({ url: "https://www.netflix.com/watch/1", prefs, site: "netflix.com", sessionSecret: "s" }).mediaSniffer, false);
  assert.equal(pageToolsConfig({ url: "https://www.youtube.com/watch?v=x", prefs, site: "youtube.com", sessionSecret: "s" }).mediaSniffer, false);
});

// Film mode
test("film mode is on by default, in pages and embedded players, and off when switched off", () => {
  const full = pageToolsConfig({ url: "https://player.example/embed/1", prefs, site: "player.example", sessionSecret: "s" });
  assert.match(full.filmMode.source, /pickFilmVideo/u);
  assert.equal(frameConfig(full).filmMode, full.filmMode);
  assert.ok(pageToolsConfig({ url: "https://www.youtube.com/watch?v=x", prefs, site: "youtube.com", sessionSecret: "s" }).filmMode.source, "film mode works on YouTube too");
  const off = pageToolsConfig({ url: "https://player.example/embed/1", prefs: { ...prefs, filmMode: false }, site: "player.example", sessionSecret: "s" });
  assert.equal(off.filmMode, false);
  assert.equal(frameConfig(off).filmMode, false);
});

test("the video button is on by default, but not on DRM services or when switched off", () => {
  const on = pageToolsConfig({ url: "https://news.example/clip", prefs, site: "news.example", sessionSecret: "s" });
  assert.ok(on.videoButton.geometry.includes("buttonPlacement"));
  assert.equal(pageToolsConfig({ url: "https://www.netflix.com/watch/1", prefs, site: "netflix.com", sessionSecret: "s" }).videoButton, false);
  assert.equal(pageToolsConfig({ url: "https://news.example/clip", prefs: { ...prefs, videoButton: false }, site: "news.example", sessionSecret: "s" }).videoButton, false);
  assert.equal(pageToolsConfig({ url: "https://www.youtube.com/watch?v=x", prefs, site: "youtube.com", sessionSecret: "s" }).videoButton.youtube, true);
});

test("a site with protections off (the shield) also gets no fingerprint protection", () => {
  const config = pageToolsConfig({ url: "https://bank.example/", prefs, site: "bank.example", blockerAllowlist: ["bank.example"], sessionSecret: "s" });
  assert.equal(config.fingerprint, false);
});

test("fingerprint seeds: stable for a site within a session, different across sites and sessions", () => {
  assert.equal(fingerprintSeed("a", "x.example"), fingerprintSeed("a", "x.example"));
  assert.notEqual(fingerprintSeed("a", "x.example"), fingerprintSeed("a", "y.example"));
  assert.notEqual(fingerprintSeed("a", "x.example"), fingerprintSeed("b", "x.example"));
});

test("cleans Reddit filter lists", () => {
  assert.deepEqual(cleanRedditFilters({ subreddits: "r/AskReddit, /r/funny\nfunny", users: ["u/Spez", "/user/bot-1"], keywords: "  Election \n\n" }), {
    subreddits: ["askreddit", "funny"], users: ["spez", "bot-1"], keywords: ["election"]
  });
});

test("old Reddit redirect skips pages old Reddit doesn't have", () => {
  assert.equal(oldRedditUrl("https://www.reddit.com/r/pics/comments/abc/x/?sort=top"), "https://old.reddit.com/r/pics/comments/abc/x/?sort=top");
  assert.equal(oldRedditUrl("https://reddit.com/"), "https://old.reddit.com/");
  assert.equal(oldRedditUrl("https://www.reddit.com/media?url=x"), null);
  assert.equal(oldRedditUrl("https://www.reddit.com/r/pics/s/AbCd"), null, "share links resolve first");
  assert.equal(oldRedditUrl("https://www.reddit.com/settings"), null);
  assert.equal(oldRedditUrl("https://old.reddit.com/r/pics"), null);
  assert.equal(oldRedditUrl("https://example.com/"), null);
});

test("the controller starts at the speed chosen on that site", () => {
  const config = pageToolsConfig({ url: "https://videos.example/v/1", prefs, site: "videos.example", sessionSecret: "s", videoSpeeds: new Map([["videos.example", 1.3]]) });
  assert.equal(config.videoSpeedValue, 1.3);
});

test("YouTube ad blocking follows content blocking and the shield", () => {
  const on = pageToolsConfig({ url: "https://www.youtube.com/watch?v=x", prefs: { ...prefs, contentBlocking: true }, site: "youtube.com", sessionSecret: "s" });
  assert.equal(on.youtubeAds, true);
  assert.equal(pageToolsConfig({ url: "https://m.youtube.com/", prefs, site: "youtube.com", sessionSecret: "s" }).youtubeAds, true);
  assert.equal(pageToolsConfig({ url: "https://www.youtube.com/", prefs: { ...prefs, contentBlocking: false }, site: "youtube.com", sessionSecret: "s" }).youtubeAds, false);
  assert.equal(pageToolsConfig({ url: "https://www.youtube.com/", prefs, site: "youtube.com", blockerAllowlist: ["youtube.com"], sessionSecret: "s" }).youtubeAds, false);
  assert.equal(pageToolsConfig({ url: "https://notyoutube.com/", prefs, site: "notyoutube.com", sessionSecret: "s" }).youtubeAds, false);
});

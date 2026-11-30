import test from "node:test";
import assert from "node:assert/strict";
import { cleanUrl, isYouTube, pickSegments, sponsorLookupUrl, youtubeVideoId } from "../site-tools.mjs";

test("strips tracking parameters and keeps meaningful ones", () => {
  assert.equal(cleanUrl("https://shop.example/item?id=7&utm_source=news&utm_medium=email&fbclid=abc"), "https://shop.example/item?id=7");
  assert.equal(cleanUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=tracker&t=42"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42");
  assert.equal(cleanUrl("https://x.com/user/status/1?s=20&t=abc"), "https://x.com/user/status/1");
  assert.equal(cleanUrl("https://example.com/page?s=search-term&t=5"), "https://example.com/page?s=search-term&t=5", "site-only params stay elsewhere");
  assert.equal(cleanUrl("https://www.amazon.com/dp/B000TEST/ref=sr_1_1?keywords=fox&qid=123&sr=8-1"), "https://www.amazon.com/dp/B000TEST?keywords=fox");
  assert.equal(cleanUrl("not a url"), "not a url");
});

test("unwraps redirect links to their real destination", () => {
  assert.equal(cleanUrl("https://www.google.com/url?q=https%3A%2F%2Fnews.example%2Fa%3Futm_source%3Dg&sa=D"), "https://news.example/a");
  assert.equal(cleanUrl("https://l.facebook.com/l.php?u=https%3A%2F%2Fblog.example%2F&h=x"), "https://blog.example/");
  assert.equal(cleanUrl("https://www.youtube.com/redirect?q=https%3A%2F%2Fsite.example%2F&v=1"), "https://site.example/");
  assert.equal(cleanUrl("https://www.google.com/url?q=javascript:alert(1)"), "https://www.google.com/url?q=javascript:alert(1)", "never unwraps to a non-web URL");
});

test("recognises YouTube videos in every URL form", () => {
  for (const url of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ?t=3", "https://m.youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube.com/embed/dQw4w9WgXcQ"]) {
    assert.equal(youtubeVideoId(url), "dQw4w9WgXcQ", url);
  }
  assert.equal(youtubeVideoId("https://www.youtube.com/feed/subscriptions"), null);
  assert.equal(youtubeVideoId("https://notyoutube.com/watch?v=dQw4w9WgXcQ"), null);
  assert.equal(isYouTube("https://www.youtube.com/"), true);
});

test("builds a hash-prefix SponsorBlock lookup and keeps only matching skip segments", () => {
  const url = sponsorLookupUrl("a1b2", ["sponsor", "bogus", "selfpromo"]);
  assert.match(url, /^https:\/\/sponsor\.ajay\.app\/api\/skipSegments\/a1b2\?/u);
  assert.equal(decodeURIComponent(url.split("categories=")[1].split("&")[0]), '["sponsor","selfpromo"]');
  const response = [
    { videoID: "otherVideo1", segments: [{ segment: [1, 20], category: "sponsor", UUID: "x" }] },
    { videoID: "dQw4w9WgXcQ", segments: [
      { segment: [60, 90], category: "sponsor", UUID: "b", actionType: "skip" },
      { segment: [10, 25], category: "sponsor", UUID: "a", actionType: "skip" },
      { segment: [30, 40], category: "intro", UUID: "c", actionType: "skip" },
      { segment: [50, 50.5], category: "sponsor", UUID: "tiny", actionType: "skip" },
      { segment: [70, 80], category: "sponsor", UUID: "mute", actionType: "mute" }
    ] }
  ];
  assert.deepEqual(pickSegments(response, "dQw4w9WgXcQ", ["sponsor"]).map(item => item.uuid), ["a", "b"]);
  assert.deepEqual(pickSegments("not json", "dQw4w9WgXcQ", ["sponsor"]), []);
});

test("default YouTube quality: the chosen level, or the best one below it", async () => {
  const { pickQualityLevel, validYouTubeQuality, youtubePlayerScript } = await import("../site-tools.mjs");
  const levels = ["hd2160", "hd1440", "hd1080", "hd720", "large", "medium", "auto"];
  assert.equal(pickQualityLevel(levels, "hd1080"), "hd1080");
  assert.equal(pickQualityLevel(levels, "highest"), "hd2160");
  assert.equal(pickQualityLevel(["hd720", "large"], "hd1080"), "hd720", "a 720p video stays at 720p");
  assert.equal(pickQualityLevel(["hd1080", "hd720"], "tiny"), "hd720", "the lowest it has when it can't go that low");
  assert.equal(pickQualityLevel(levels, "auto"), null, "Auto leaves YouTube to decide");
  assert.equal(validYouTubeQuality("hd1440"), "hd1440");
  assert.equal(validYouTubeQuality("8k"), null);
  assert.match(youtubePlayerScript({ quality: "large", speed: 1 }), /"quality":"large"/u);
  assert.match(youtubePlayerScript({ quality: "nonsense", speed: 1 }), /"quality":"auto"/u);
});

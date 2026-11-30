import test from "node:test";
import assert from "node:assert/strict";

import { cleanUserTags, classifyExpando, EXPANDO_SOURCE, galleryImages, redditVideoSources, setUserTag, TAG_COLORS, userKey } from "../reddit-extras.mjs";

test("pictures: Reddit and Imgur hosts, and any direct picture address", () => {
  assert.deepEqual(classifyExpando("https://i.redd.it/abc123.jpg"), { kind: "image", src: "https://i.redd.it/abc123.jpg" });
  assert.deepEqual(classifyExpando("https://preview.redd.it/x.png?width=640"), { kind: "image", src: "https://preview.redd.it/x.png?width=640" });
  assert.deepEqual(classifyExpando("https://i.imgur.com/AbCdE12.png"), { kind: "image", src: "https://i.imgur.com/AbCdE12.png" });
  assert.deepEqual(classifyExpando("https://imgur.com/AbCdE12"), { kind: "image", src: "https://i.imgur.com/AbCdE12.jpg" });
  assert.deepEqual(classifyExpando("https://news.example/photos/cat.WEBP"), { kind: "image", src: "https://news.example/photos/cat.WEBP" });
});

test("Imgur animations are videos; albums are left alone", () => {
  assert.deepEqual(classifyExpando("https://i.imgur.com/AbCdE12.gifv"), { kind: "video", src: "https://i.imgur.com/AbCdE12.mp4" });
  assert.equal(classifyExpando("https://imgur.com/a/AbCdE12"), null);
  assert.equal(classifyExpando("https://imgur.com/gallery/AbCdE12"), null);
});

test("Reddit video and galleries", () => {
  const video = classifyExpando("https://v.redd.it/k3j9x2abc");
  assert.equal(video.kind, "video");
  assert.equal(video.reddit, true);
  assert.equal(video.audio, "https://v.redd.it/k3j9x2abc/DASH_AUDIO_128.mp4");
  assert.deepEqual(classifyExpando("https://www.reddit.com/gallery/1AbCd"), { kind: "gallery", id: "1abcd" });
  assert.equal(classifyExpando("https://v.redd.it/"), null);
});

test("YouTube links become privacy-friendly embeds, keeping the start time", () => {
  assert.deepEqual(classifyExpando("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), { kind: "embed", src: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" });
  assert.equal(classifyExpando("https://youtu.be/dQw4w9WgXcQ?t=1m30s").src, "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90");
  assert.equal(classifyExpando("https://m.youtube.com/shorts/dQw4w9WgXcQ").kind, "embed");
  assert.equal(classifyExpando("https://www.youtube.com/watch?v=short"), null);
});

test("anything else is not an expando", () => {
  for (const value of ["https://example.com/article", "javascript:alert(1)", "ftp://x/y.png", "", null, "/r/pics/comments/abc/post/"]) assert.equal(classifyExpando(value), null, String(value));
});

test("the classifier travels to the page as self-contained source", () => {
  const helpers = new Function(EXPANDO_SOURCE)();
  assert.deepEqual(helpers.classifyExpando("https://i.redd.it/a.jpg"), classifyExpando("https://i.redd.it/a.jpg"));
  assert.equal(typeof helpers.galleryImages, "function");
});

test("gallery pictures come from a post's metadata, in gallery order", () => {
  const json = [{ data: { children: [{ data: {
    gallery_data: { items: [{ media_id: "bbb" }, { media_id: "aaa" }, { media_id: "bad" }] },
    media_metadata: { aaa: { m: "image/jpg", s: { u: "https://preview.redd.it/aaa.jpg?x" } }, bbb: { m: "image/png" }, bad: { status: "failed" } }
  } }] } }];
  assert.deepEqual(galleryImages(json), ["https://i.redd.it/bbb.png", "https://i.redd.it/aaa.jpg"]);
  assert.deepEqual(galleryImages({}), []);
});

test("v.redd.it posts: the video file and the separate sound files", () => {
  const json = [{ data: { children: [{ data: { secure_media: { reddit_video: { fallback_url: "https://v.redd.it/abc/DASH_720.mp4?source=fallback", has_audio: true } } } }] } }];
  const sources = redditVideoSources(json);
  assert.equal(sources.video, "https://v.redd.it/abc/DASH_720.mp4?source=fallback");
  assert.equal(sources.audio[0], "https://v.redd.it/abc/DASH_AUDIO_128.mp4");
  const silent = [{ data: { children: [{ data: { secure_media: { reddit_video: { fallback_url: "https://v.redd.it/abc/DASH_480.mp4", has_audio: false } } } }] } }];
  assert.deepEqual(redditVideoSources(silent).audio, []);
  assert.equal(redditVideoSources([{ data: { children: [{ data: { secure_media: { reddit_video: { fallback_url: "https://evil.example/x.mp4" } } } }] } }]), null);
});

test("user names are matched however they are written", () => {
  assert.equal(userKey("u/Alice"), "alice");
  assert.equal(userKey("/user/Bob_1"), "bob_1");
  assert.equal(userKey("  carol-x "), "carol-x");
});

test("setting a tag stores a short text and a palette colour", () => {
  const tags = setUserTag({}, "u/Alice", "  works   at the bakery and has a very long note ", TAG_COLORS[2]);
  assert.deepEqual(Object.keys(tags), ["alice"]);
  assert.equal(tags.alice.text.length, 24);
  assert.equal(tags.alice.text.startsWith("works at the bakery"), true);
  assert.equal(tags.alice.color, TAG_COLORS[2]);
});

test("a colour outside the palette falls back, an empty tag removes, the input is never changed", () => {
  const start = Object.freeze({ bob: Object.freeze({ text: "friend", color: TAG_COLORS[0] }) });
  const changed = setUserTag(start, "BOB", "ally", "red; background: url(x)");
  assert.equal(changed.bob.color, TAG_COLORS[5]);
  assert.equal(start.bob.text, "friend");
  assert.deepEqual(setUserTag(changed, "bob", "   ", TAG_COLORS[0]), {});
  assert.deepEqual(setUserTag({}, "!!!", "x", TAG_COLORS[0]), {});
});

test("stored tags are cleaned when loaded", () => {
  const cleaned = cleanUserTags({ alice: { text: "ok", color: TAG_COLORS[1] }, "U/Bad": { text: "x" }, empty: { text: "" }, junk: 5, carol: { text: "<b>hi</b>", color: "nope" } });
  assert.deepEqual(Object.keys(cleaned).sort(), ["alice", "carol"]);
  assert.equal(cleaned.carol.color, TAG_COLORS[5]);
  assert.deepEqual(cleanUserTags(null), {});
  assert.deepEqual(cleanUserTags([1, 2]), {});
});

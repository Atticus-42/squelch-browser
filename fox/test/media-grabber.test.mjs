import test from "node:test";
import assert from "node:assert/strict";
import { classifyMedia, clipboardDownloadUrl, createMediaLog, describeLinks, isGrabbable } from "../media-grabber.mjs";

const page = "https://videos.example/watch/1";

test("recognises video files and HLS streams, skipping fragments and tiny files", () => {
  assert.deepEqual(classifyMedia({ url: "https://cdn.example/clip.mp4", pageUrl: page, resourceType: "media", statusCode: 206,
    responseHeaders: { "Content-Type": ["video/mp4"], "Content-Range": ["bytes 0-1023/50000000"] } }),
  { url: "https://cdn.example/clip.mp4", kind: "file", mime: "video/mp4", size: 50_000_000 });
  assert.equal(classifyMedia({ url: "https://cdn.example/master.m3u8?token=1", pageUrl: page, resourceType: "xhr", statusCode: 200, responseHeaders: { "content-type": "application/vnd.apple.mpegurl" } }).kind, "hls");
  assert.equal(classifyMedia({ url: "https://cdn.example/seg1.m4s", pageUrl: page, resourceType: "xhr", statusCode: 200, responseHeaders: { "content-type": "video/iso.segment" } }), null);
  assert.equal(classifyMedia({ url: "https://cdn.example/beep.mp3", pageUrl: page, resourceType: "media", statusCode: 200, responseHeaders: { "content-type": "audio/mpeg", "content-length": "2000" } }), null);
  assert.equal(classifyMedia({ url: "https://cdn.example/app.js", pageUrl: page, resourceType: "script", statusCode: 200, responseHeaders: { "content-type": "text/javascript" } }), null);
});

test("never offers media from YouTube or DRM streaming services", () => {
  assert.equal(isGrabbable("https://www.youtube.com/watch?v=x"), false);
  assert.equal(isGrabbable("https://www.netflix.com/watch/1"), false);
  assert.equal(classifyMedia({ url: "https://rr1.googlevideo.com/videoplayback?x", pageUrl: page, resourceType: "media", statusCode: 206, responseHeaders: { "content-type": "video/mp4" } }), null);
  assert.equal(classifyMedia({ url: "https://cdn.example/a.mp4", pageUrl: "https://www.youtube.com/watch?v=x", resourceType: "media", statusCode: 200, responseHeaders: { "content-type": "video/mp4" } }), null);
});

test("keeps one entry per media file and only the first HLS playlist per tab", () => {
  const log = createMediaLog();
  assert.equal(log.add(1, { url: "https://cdn.example/a.mp4?range=1", kind: "file" }), true);
  assert.equal(log.add(1, { url: "https://cdn.example/a.mp4?range=2", kind: "file" }), false);
  assert.equal(log.add(1, { url: "https://cdn.example/master.m3u8", kind: "hls" }), true);
  assert.equal(log.add(1, { url: "https://cdn.example/720p.m3u8", kind: "hls" }), false);
  assert.equal(log.list(1).length, 2);
  log.clear(1);
  assert.deepEqual(log.list(1), []);
});

test("describes page links by type and offers file links from the clipboard", () => {
  const links = describeLinks([
    { url: "https://files.example/setup.exe", text: "Download", source: "link" },
    { url: "https://files.example/manual.pdf", text: "Manual", source: "link" },
    { url: "https://files.example/about", text: "About", source: "link" },
    { url: "https://img.example/photo", text: "", source: "image" }
  ]);
  assert.deepEqual(links.map(link => link.category), ["Programs", "Documents", "Pages", "Images"]);
  assert.equal(clipboardDownloadUrl("https://files.example/big.iso"), "https://files.example/big.iso");
  assert.equal(clipboardDownloadUrl("https://files.example/page.html"), null);
  assert.equal(clipboardDownloadUrl("some words https://x.example/a.zip"), null);
  assert.equal(clipboardDownloadUrl("https://www.youtube.com/x.mp4"), null);
});

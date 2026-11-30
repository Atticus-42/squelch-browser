import test from "node:test";
import assert from "node:assert/strict";

import { dataUrlBytes, imageFileName, sniffImage, targetFormat } from "../images.mjs";

test("recognizes image formats by their bytes, not the server's label", () => {
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), "image/webp"), "jpg");
  assert.equal(sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "png");
  assert.equal(sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1")), "webp");
  assert.equal(sniffImage(Buffer.from("\0\0\0\x1cftypavif\0\0\0\0mif1", "latin1")), "avif");
  assert.equal(sniffImage(Buffer.from("GIF89a...", "latin1")), "gif");
  assert.equal(sniffImage(Buffer.from('<?xml version="1.0"?><svg xmlns="x">', "latin1")), "svg");
  assert.equal(sniffImage(Buffer.from("hello"), "image/png"), "png", "falls back to the declared type");
  assert.equal(sniffImage(Buffer.from("<html>"), "text/html"), null);
});

test("always-JPG converts photos but keeps animated GIFs; explicit choices win", () => {
  assert.equal(targetFormat("auto", "webp"), "jpg");
  assert.equal(targetFormat("auto", "png"), "jpg");
  assert.equal(targetFormat("auto", "gif"), "gif");
  assert.equal(targetFormat("auto", "webp", { alwaysJpeg: false }), "webp");
  assert.equal(targetFormat("png", "webp"), "png");
  assert.equal(targetFormat("original", "avif"), "avif");
});

test("names saved images after the address with the right extension", () => {
  assert.equal(imageFileName("https://cdn.example/photos/Beach%20Day.webp?w=800", "jpg"), "Beach Day.jpg");
  assert.equal(imageFileName("https://cdn.example/", "png"), "image.png");
  assert.equal(imageFileName("data:image/png;base64,AAAA", "jpg"), "image.jpg");
  assert.equal(imageFileName("https://x.example/a%3Cb%3E:c.avif", "jpg"), "a_b_c.jpg");
});

test("reads data: URLs", () => {
  assert.deepEqual(dataUrlBytes("data:image/png;base64,AQID"), { bytes: Buffer.from([1, 2, 3]), type: "image/png" });
  assert.equal(dataUrlBytes("https://x.example/"), null);
});

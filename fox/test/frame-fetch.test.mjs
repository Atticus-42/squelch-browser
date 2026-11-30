import test from "node:test";
import assert from "node:assert/strict";
import { frameFetchScript, frameFetcher } from "../frame-fetch.mjs";

const fallbackResponse = { ok: true, status: 200, text: async () => "direct" };

test("downloads through the player's frame and hands back the bytes", async () => {
  const scripts = [];
  const frame = { executeJavaScript: async script => { scripts.push(script); return { ok: true, status: 200, body: Buffer.from("segment").toString("base64") }; } };
  const fetch = frameFetcher({ getFrame: () => frame, fallback: async () => fallbackResponse });
  const response = await fetch("https://cdn.example/seg1.ts", { headers: { Range: "bytes=0-9" } });
  assert.equal(response.ok, true);
  assert.equal(Buffer.from(await response.arrayBuffer()).toString(), "segment");
  assert.match(scripts[0], /"https:\/\/cdn\.example\/seg1\.ts"/u);
  assert.match(scripts[0], /"Range":"bytes=0-9"/u);
  assert.match(scripts[0], /credentials: "same-origin"/u, "never asks for cross-site cookies, as players don't");
});

test("passes the server's answer on, refusals included", async () => {
  const frame = { executeJavaScript: async () => ({ ok: false, status: 403, body: "" }) };
  const response = await frameFetcher({ getFrame: () => frame, fallback: async () => fallbackResponse })("https://cdn.example/list.txt");
  assert.deepEqual([response.ok, response.status], [false, 403]);
});

test("without the frame, or when the frame can't fetch, downloads directly", async () => {
  const direct = frameFetcher({ getFrame: () => null, fallback: async () => fallbackResponse });
  assert.equal(await (await direct("https://cdn.example/a")).text(), "direct");
  const broken = frameFetcher({ getFrame: () => ({ executeJavaScript: async () => { throw new Error("frame gone"); } }), fallback: async () => fallbackResponse });
  assert.equal(await (await broken("https://cdn.example/a")).text(), "direct");
});

test("a cancelled download stops", async () => {
  const controller = new AbortController();
  const frame = { executeJavaScript: async () => { controller.abort(); return { ok: true, status: 200, body: "" }; } };
  await assert.rejects(frameFetcher({ getFrame: () => frame, fallback: async () => fallbackResponse })("https://cdn.example/a", { signal: controller.signal }), { name: "AbortError" });
});

test("the frame script quotes the address safely", () => {
  const script = frameFetchScript('https://cdn.example/a"+alert(1)+"');
  assert.ok(script.includes(JSON.stringify('https://cdn.example/a"+alert(1)+"')));
});

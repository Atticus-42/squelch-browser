import assert from "node:assert/strict";
import test from "node:test";
import { createSuggestionService, inlineCompletion, looksLikeUrl, parseSuggestions, shouldFetchSuggestions } from "../omnibox.mjs";

test("parseSuggestions keeps up to four fresh phrases", () => {
  const body = ["red fox", ["red fox", "Red Fox facts", "red fox facts", "red fox pictures", 7, { phrase: "red fox pup" }, "red fox den"]];
  assert.deepEqual(parseSuggestions(body, "red fox"), ["Red Fox facts", "red fox pictures", "red fox pup", "red fox den"]);
  assert.deepEqual(parseSuggestions({ nope: 1 }, "x"), []);
  assert.deepEqual(parseSuggestions(["x", "not a list"], "x"), []);
});

test("looksLikeUrl tells addresses from words", () => {
  for (const text of ["reddit.com", "https://a.b", "www.foo", "localhost:3000", "192.168.0.1/admin", "a.co/x", "about:blank"]) assert.equal(looksLikeUrl(text), true, text);
  for (const text of ["red fox", "reddit", "how to bake bread.", "what is 3.14 pi", ""]) assert.equal(looksLikeUrl(text), false, text);
});

test("shouldFetchSuggestions respects the setting, private windows and addresses", () => {
  const base = { query: "red fox", enabled: true, isPrivate: false };
  assert.equal(shouldFetchSuggestions(base), true);
  assert.equal(shouldFetchSuggestions({ ...base, enabled: false }), false);
  assert.equal(shouldFetchSuggestions({ ...base, isPrivate: true }), false);
  assert.equal(shouldFetchSuggestions({ ...base, query: "reddit.com/r/fox" }), false);
  assert.equal(shouldFetchSuggestions({ ...base, query: "@bookmarks fox" }), false);
  assert.equal(shouldFetchSuggestions({ ...base, query: "a" }), false);
});

test("inlineCompletion fills in the rest of a visited host", () => {
  const items = [{ url: "https://news.example/", title: "News" }, { url: "https://www.reddit.com/r/fox", title: "Fox" }, { url: "https://redbubble.com/", title: "R" }];
  assert.deepEqual(inlineCompletion("red", items), { host: "reddit.com", completion: "dit.com", url: "https://www.reddit.com/r/fox" });
  assert.equal(inlineCompletion("RED", items)?.completion, "dit.com");
  assert.equal(inlineCompletion("reddit.com", items), null);
  assert.equal(inlineCompletion("red fox", items), null);
  assert.equal(inlineCompletion("zzz", items), null);
  assert.equal(inlineCompletion("fox", [{ url: "https://x.example/", kind: "search", title: "fox" }]), null);
});

test("the suggestion service omits credentials, caches, and gives up on slow answers", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ["fox", ["fox news", "fox sports"]] }; };
  const service = createSuggestionService({ fetchImpl, endpoint: "http://local.test/ac/" });
  assert.deepEqual(await service("Fox"), ["fox news", "fox sports"]);
  await service("fox");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://local.test/ac/?q=Fox&type=list");
  assert.equal(calls[0].init.credentials, "omit");
  const slow = createSuggestionService({ fetchImpl: (url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))), timeoutMs: 20 });
  assert.deepEqual(await slow("slow"), []);
  const bad = createSuggestionService({ fetchImpl: async () => ({ ok: false }) });
  assert.deepEqual(await bad("bad"), []);
});

import test from "node:test";
import assert from "node:assert/strict";
import { classifyLoadError, IGNORED_CODES, retryDelay } from "../error-pages.mjs";

test("groups network errors and retries only recoverable ones automatically", () => {
  assert.equal(classifyLoadError(-106, "https://a.example/").kind, "offline");
  assert.equal(classifyLoadError(-105, "https://nope.example/").kind, "dns");
  assert.match(classifyLoadError(-105, "https://nope.example/").message, /nope\.example/);
  assert.equal(classifyLoadError(-102, "http://localhost:3000/").kind, "refused");
  assert.equal(classifyLoadError(-118, "https://slow.example/").kind, "timeout");
  assert.equal(classifyLoadError(-310, "https://loop.example/").autoRetry, false);
  assert.equal(classifyLoadError(1, "https://a.example/").kind, "crashed");
  assert.equal(classifyLoadError(-999, "https://a.example/").kind, "generic");
  assert.equal(IGNORED_CODES.has(-3), true, "aborted navigations are not errors");
});

test("certificate errors allow knowingly continuing, except clock problems", () => {
  const untrusted = classifyLoadError(-202, "https://192.168.1.1/");
  assert.equal(untrusted.kind, "certificate");
  assert.equal(untrusted.canBypass, true);
  assert.equal(untrusted.autoRetry, false);
  const clock = classifyLoadError(-201, "https://bank.example/");
  assert.equal(clock.canBypass, false);
  assert.match(clock.hints[0], /date and time/);
});

test("backs off retries up to five minutes", () => {
  assert.deepEqual([0, 1, 2, 3].map(retryDelay), [5000, 10000, 20000, 40000]);
  assert.equal(retryDelay(20), 300_000);
});

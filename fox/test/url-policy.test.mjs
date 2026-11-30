import test from "node:test";
import assert from "node:assert/strict";
import { normalizeNavigationUrl } from "../url-policy.mjs";

test("normalizes bare hostnames to HTTPS and preserves explicit HTTP(S) URLs", () => {
  assert.equal(normalizeNavigationUrl("example.com/path").href, "https://example.com/path");
  assert.equal(normalizeNavigationUrl("http://127.0.0.1:4173").origin, "http://127.0.0.1:4173");
});

test("rejects unsupported schemes, credentials, and empty input", () => {
  for (const value of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "https://user:pass@example.com", ""]) {
    assert.equal(normalizeNavigationUrl(value), null);
  }
});

test("address input opens addresses directly and searches everything else", async () => {
  const { resolveAddressInput } = await import("../url-policy.mjs");
  assert.equal(resolveAddressInput("example.com").href, "https://example.com/");
  assert.equal(resolveAddressInput("localhost:4173/quiz").href, "https://localhost:4173/quiz");
  assert.equal(resolveAddressInput("http://127.0.0.1:4173").href, "http://127.0.0.1:4173/");
  assert.equal(resolveAddressInput("best fox facts").href, "https://duckduckgo.com/?q=best%20fox%20facts");
  assert.equal(resolveAddressInput("electron").href, "https://duckduckgo.com/?q=electron");
  assert.equal(resolveAddressInput("javascript:alert(1)").origin, "https://duckduckgo.com");
  assert.equal(resolveAddressInput("file:///etc/passwd"), null);
  assert.equal(resolveAddressInput("   "), null);
});

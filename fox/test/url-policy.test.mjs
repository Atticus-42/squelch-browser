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

test("a page may send its own tab only to web pages, about:blank, its own blobs, or (from a file) other files", async () => {
  const { pageNavigationAllowed } = await import("../url-policy.mjs");
  const from = "https://bank.example/account";
  for (const to of ["https://other.example/", "http://127.0.0.1:8080/x", "about:blank", "mailto:me@example.com"]) {
    assert.equal(pageNavigationAllowed({ from, to }), true, to);
  }
  for (const to of ["data:text/html,<h1>Bank</h1>", "javascript:alert(1)", "chrome://settings", "chrome-extension://abc/page.html",
    "view-source:https://bank.example/", "file:///C:/Users/me/secret.html", "devtools://devtools/bundled/inspector.html", "https://user:pw@bank.example/", "", null]) {
    assert.equal(pageNavigationAllowed({ from, to }), false, String(to));
  }
  // blob: only when it belongs to the page that is showing (Chrome blocks the rest of the spoof tricks).
  assert.equal(pageNavigationAllowed({ from, to: "blob:https://bank.example/0b1d" }), true);
  assert.equal(pageNavigationAllowed({ from, to: "blob:https://evil.example/0b1d" }), false);
  assert.equal(pageNavigationAllowed({ from: "about:blank", to: "blob:https://evil.example/0b1d", initiatorOrigin: "https://evil.example" }), true,
    "a blank window its opener fills with a download or a generated page");
  assert.equal(pageNavigationAllowed({ from: "about:blank", to: "blob:https://evil.example/0b1d", initiatorOrigin: "https://other.example" }), false);
  // A local page the person opened may link to the files beside it; a web page may not reach the disk.
  assert.equal(pageNavigationAllowed({ from: "file:///C:/docs/index.html", to: "file:///C:/docs/two.html" }), true);
  assert.equal(pageNavigationAllowed({ from: "about:blank", to: "file:///C:/docs/two.html" }), false);
});

test("pageAddress drops the #fragment and ?query and ignores case", async () => {
  const { pageAddress } = await import("../url-policy.mjs");
  assert.equal(pageAddress("file:///C:/App/ui/newtab.html#%5B%5D"), "file:///c:/app/ui/newtab.html");
  assert.equal(pageAddress("file:///C:/App/ui/error.html?x=1#t"), "file:///c:/app/ui/error.html");
  assert.equal(pageAddress(null), "");
});

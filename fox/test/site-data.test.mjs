import test from "node:test";
import assert from "node:assert/strict";
import { cookieMatchesSite, cookieRemovalUrl, originsForSite, registrableDomain, siteFromUrl, SITE_STORAGES } from "../site-data.mjs";

test("siteFromUrl extracts registrable domain, IP, or localhost and rejects internal pages", () => {
  assert.equal(siteFromUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "youtube.com");
  assert.equal(siteFromUrl("https://m.youtube.com/"), "youtube.com");
  assert.equal(siteFromUrl("https://news.bbc.co.uk/article"), "bbc.co.uk");
  assert.equal(siteFromUrl("http://localhost:3000/dashboard"), "localhost");
  assert.equal(siteFromUrl("http://127.0.0.1:8080/test"), "127.0.0.1");
  assert.equal(siteFromUrl("http://[::1]:5173/"), "::1");
  assert.equal(siteFromUrl("file:///C:/Users/example/index.html"), null);
  assert.equal(siteFromUrl("about:blank"), null);
  assert.equal(siteFromUrl("squelch://newtab"), null);
  assert.equal(siteFromUrl(""), null);
});

test("cookieMatchesSite matches exact domain and subdomains, including leading dots", () => {
  assert.equal(cookieMatchesSite("youtube.com", "youtube.com"), true);
  assert.equal(cookieMatchesSite(".youtube.com", "youtube.com"), true);
  assert.equal(cookieMatchesSite("www.youtube.com", "youtube.com"), true);
  assert.equal(cookieMatchesSite(".www.youtube.com", "youtube.com"), true);
  assert.equal(cookieMatchesSite("m.youtube.com", "youtube.com"), true);
  assert.equal(cookieMatchesSite("studio.youtube.com", "youtube.com"), true);
  assert.equal(cookieMatchesSite("WWW.YOUTUBE.COM", "youtube.com"), true);
});

test("cookieMatchesSite rejects lookalike domains and unrelated hosts", () => {
  assert.equal(cookieMatchesSite("notyoutube.com", "youtube.com"), false);
  assert.equal(cookieMatchesSite(".notyoutube.com", "youtube.com"), false);
  assert.equal(cookieMatchesSite("youtube.com.evil.example", "youtube.com"), false);
  assert.equal(cookieMatchesSite("my-youtube.com", "youtube.com"), false);
  assert.equal(cookieMatchesSite("com", "youtube.com"), false);
  assert.equal(cookieMatchesSite("", "youtube.com"), false);
});

test("cookieMatchesSite handles IP addresses and localhost strictly", () => {
  assert.equal(cookieMatchesSite("localhost", "localhost"), true);
  assert.equal(cookieMatchesSite("notlocalhost", "localhost"), false);
  assert.equal(cookieMatchesSite("sub.localhost", "localhost"), false);
  assert.equal(cookieMatchesSite("127.0.0.1", "127.0.0.1"), true);
  assert.equal(cookieMatchesSite("127.0.0.2", "127.0.0.1"), false);
  assert.equal(cookieMatchesSite("1.127.0.0.1", "127.0.0.1"), false);
  assert.equal(cookieMatchesSite("::1", "::1"), true);
  assert.equal(cookieMatchesSite("[::1]", "::1"), true);
});

test("clearing a shared hosting site excludes other tenants' cookies and origins", () => {
  for (const suffix of ["github.io", "vercel.app", "blogspot.com"]) {
    const site = siteFromUrl(`https://app.alice.${suffix}/`);
    assert.equal(site, `alice.${suffix}`);
    assert.equal(cookieMatchesSite(`.bob.${suffix}`, site), false);
    assert.equal(cookieMatchesSite(`app.alice.${suffix}`, site), true);
    const origins = originsForSite(`https://alice.${suffix}/`, [`bob.${suffix}`, `app.alice.${suffix}`]);
    assert.ok(origins.includes(`https://app.alice.${suffix}`));
    assert.ok(!origins.some(origin => new URL(origin).hostname === `bob.${suffix}`));
  }
});

test("cookieRemovalUrl constructs valid https/http removal URLs", () => {
  assert.equal(cookieRemovalUrl({ domain: ".youtube.com", path: "/", secure: true }), "https://youtube.com/");
  assert.equal(cookieRemovalUrl({ domain: "www.youtube.com", path: "/watch", secure: false }), "http://www.youtube.com/watch");
  assert.equal(cookieRemovalUrl({ domain: "::1", path: "/", secure: false }), "http://[::1]/");
  assert.equal(cookieRemovalUrl({ domain: "", path: "/" }), null);
});

test("originsForSite produces https and http origins for site and common subdomains", () => {
  assert.deepEqual(originsForSite("https://www.youtube.com/watch?v=1"), [
    "https://youtube.com",
    "http://youtube.com",
    "https://www.youtube.com",
    "http://www.youtube.com",
    "https://m.youtube.com",
    "http://m.youtube.com"
  ]);

  const studioOrigins = originsForSite("https://studio.youtube.com/channel/1");
  assert.ok(studioOrigins.includes("https://studio.youtube.com"));
  assert.ok(studioOrigins.includes("http://studio.youtube.com"));
  assert.ok(studioOrigins.includes("https://youtube.com"));
  assert.ok(studioOrigins.includes("https://www.youtube.com"));
  assert.ok(studioOrigins.includes("https://m.youtube.com"));

  const withExtras = originsForSite("https://www.youtube.com/", [".music.youtube.com", "notyoutube.com"]);
  assert.ok(withExtras.includes("https://music.youtube.com"));
  assert.ok(withExtras.includes("http://music.youtube.com"));
  assert.ok(!withExtras.some(origin => origin.includes("notyoutube.com")));
});

test("originsForSite handles IP addresses, localhost, ports, and internal URLs", () => {
  assert.deepEqual(originsForSite("http://localhost:3000/app"), [
    "https://localhost:3000",
    "http://localhost:3000"
  ]);
  assert.deepEqual(originsForSite("http://127.0.0.1/status"), [
    "https://127.0.0.1",
    "http://127.0.0.1"
  ]);
  assert.deepEqual(originsForSite("http://[::1]:8080/"), [
    "https://[::1]:8080",
    "http://[::1]:8080"
  ]);
  assert.deepEqual(originsForSite("file:///C:/index.html"), []);
  assert.equal(registrableDomain("www.example.com"), "example.com");
  assert.ok(SITE_STORAGES.includes("localstorage") && SITE_STORAGES.includes("serviceworkers"));
});

test("originsForSite includes cookie-free history, tab, and worker URLs with their ports", () => {
  const origins = originsForSite("https://www.example.com/", [
    "https://app.example.com/dashboard", "http://dev.example.com:8080/", "https://worker.example.com/sw.js",
    ".cookies.example.com", "https://notexample.com/", "https://example.com.evil.test/", "file:///C:/private.html"
  ]);
  for (const origin of ["https://app.example.com", "http://app.example.com", "http://dev.example.com:8080", "https://dev.example.com:8080", "https://worker.example.com", "https://cookies.example.com"]) {
    assert.ok(origins.includes(origin), origin);
  }
  assert.ok(!origins.some(origin => /notexample|evil|file:/u.test(origin)));
});

test("originsForSite keeps known local origins confined to the current host", () => {
  const origins = originsForSite("http://localhost:3000/", ["http://localhost:8080/", "http://notlocalhost:8080/", "http://sub.localhost:8080/"]);
  assert.ok(origins.includes("http://localhost:8080"));
  assert.ok(!origins.some(origin => origin.includes("notlocalhost") || origin.includes("sub.localhost")));
});

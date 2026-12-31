import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ANNOYANCE_LISTS, FILTER_LISTS, createBlocker, createFilterListStore, looksLikeFilterList, parseFilterList, siteOf, wantedFilterLists } from "../content-blocker.mjs";

test("siteOf uses private public suffixes while preserving local hosts and ports", () => {
  for (const [host, site] of [
    ["app.alice.github.io", "alice.github.io"], ["ALICE.VERCEL.APP.", "alice.vercel.app"],
    ["alice.blogspot.com", "alice.blogspot.com"], ["www.example.com.au", "example.com.au"],
    ["localhost", "localhost"], ["intranet", "intranet"], ["127.0.0.1", "127.0.0.1"],
    ["[::1]", "[::1]"], ["www.example.com:8080", "www.example.com:8080"],
    ["a.b.ck", "a.b.ck"], ["www.ck", "www.ck"], ["co.uk", "co.uk"], ["", ""]
  ]) assert.equal(siteOf(host), site, host);
});

const LIST = `[Adblock Plus 2.0]
! Title: test list
||ads.example^
||tracker.example^$third-party
||cdn.adnetwork.example^$script,image
||scoped.example^$domain=news.example
||path.example/ads/*
example.com##.banner
@@||good.tracker.example^
||UPPER.Example^
`;

test("parses host rules and exceptions, skipping cosmetic, path, and site-scoped rules", () => {
  const { hosts, exceptions } = parseFilterList(LIST);
  assert.deepEqual([...hosts].sort(), ["ads.example", "cdn.adnetwork.example", "tracker.example", "upper.example"]);
  assert.deepEqual([...exceptions], ["good.tracker.example"]);
});

test("groups hosts into sites, including two-part country domains", () => {
  assert.equal(siteOf("www.bbc.co.uk"), "bbc.co.uk");
  assert.equal(siteOf("a.b.example.com"), "example.com");
  assert.equal(siteOf("localhost"), "localhost");
  assert.equal(siteOf("127.0.0.1"), "127.0.0.1");
});

test("blocks only third-party requests to listed hosts, never pages or exceptions", () => {
  const blocker = createBlocker(parseFilterList(LIST));
  const page = "https://news.site/article";
  assert.equal(blocker.shouldBlock({ url: "https://ads.example/x.js", pageUrl: page, resourceType: "script" }), true);
  assert.equal(blocker.shouldBlock({ url: "https://img.ads.example/p.gif", pageUrl: page, resourceType: "image" }), true, "subdomains of listed hosts");
  assert.equal(blocker.shouldBlock({ url: "https://tracker.example/t", pageUrl: page, resourceType: "xhr" }), true);
  assert.equal(blocker.shouldBlock({ url: "https://good.tracker.example/t", pageUrl: page, resourceType: "xhr" }), false, "exception wins");
  assert.equal(blocker.shouldBlock({ url: "https://ads.example/", pageUrl: page, resourceType: "mainFrame" }), false, "never block navigation");
  assert.equal(blocker.shouldBlock({ url: "https://ads.example/x.js", pageUrl: "https://www.ads.example/", resourceType: "script" }), false, "first party");
  assert.equal(blocker.shouldBlock({ url: "https://news.site/a.js", pageUrl: page, resourceType: "script" }), false);
  assert.equal(blocker.shouldBlock({ url: "not a url", pageUrl: page, resourceType: "script" }), false);
});

const PAGE = "https://news.site/article";
const blockedBy = (text, url, resourceType) => createBlocker(parseFilterList(text)).shouldBlock({ url, pageUrl: PAGE, resourceType });

test("a $ping-only rule blocks pings but not scripts from that host", () => {
  const list = "||cdn.example.com^$ping";
  assert.equal(blockedBy(list, "https://cdn.example.com/b", "ping"), true);
  assert.equal(blockedBy(list, "https://cdn.example.com/a.js", "script"), false);
  assert.equal(blockedBy(list, "https://cdn.example.com/a.png", "image"), false);
});

test("an $image exception only unblocks images, not scripts", () => {
  const list = "||ads.example.com^\n@@||ads.example.com^$image";
  assert.equal(blockedBy(list, "https://ads.example.com/p.gif", "image"), false);
  assert.equal(blockedBy(list, "https://ads.example.com/a.js", "script"), true);
});

test("negated types mean every type except those", () => {
  const list = "||ads.example.com^$~script";
  assert.equal(blockedBy(list, "https://ads.example.com/a.js", "script"), false);
  assert.equal(blockedBy(list, "https://ads.example.com/p.gif", "image"), true);
  assert.equal(blockedBy(list, "https://ads.example.com/x", "xhr"), true);
  const exception = "||ads.example.com^\n@@||ads.example.com^$~script";
  assert.equal(blockedBy(exception, "https://ads.example.com/p.gif", "image"), false, "exception covers all but scripts");
  assert.equal(blockedBy(exception, "https://ads.example.com/a.js", "script"), true);
  assert.equal(blockedBy("||a.example.com^$image,~image", "https://a.example.com/p.gif", "image"), false, "empty mask never matches");
});

test("a plain rule still blocks every type, and rules for one host combine", () => {
  const list = "||plain.example.com^\n||mixed.example.com^$script\n||mixed.example.com^$image";
  for (const type of ["script", "image", "xhr", "ping", "subFrame", "webSocket", "other"]) {
    assert.equal(blockedBy(list, "https://plain.example.com/x", type), true, type);
  }
  assert.equal(blockedBy(list, "https://mixed.example.com/x", "script"), true);
  assert.equal(blockedBy(list, "https://mixed.example.com/x", "image"), true);
  assert.equal(blockedBy(list, "https://mixed.example.com/x", "xhr"), false);
  assert.equal(blockedBy("||h.example.com^$script\n||h.example.com^", "https://h.example.com/x", "xhr"), true, "an all-types rule wins the merge");
});

test("type-limited rules and exceptions apply to parent domains too", () => {
  const list = "||example.com^$script\n@@||ok.example.com^$script";
  assert.equal(blockedBy(list, "https://deep.sub.example.com/a.js", "script"), true);
  assert.equal(blockedBy(list, "https://deep.sub.example.com/p.gif", "image"), false);
  assert.equal(blockedBy(list, "https://x.ok.example.com/a.js", "script"), false);
});

test("cosmetic CSS for a site with exceptions is cached per hostname and cleared on reload", () => {
  const text = "##.ad\n##.promo\nshop.example##.sponsored\nshop.example#@#.promo\n";
  const blocker = createBlocker(parseFilterList(text));
  assert.equal(blocker.cosmeticCacheSize(), 0);
  const first = blocker.cosmeticCss("www.shop.example");
  assert.equal(first, ".ad{display:none!important}\n.sponsored{display:none!important}");
  assert.equal(blocker.cosmeticCacheSize(), 1);
  assert.equal(blocker.cosmeticCss("www.shop.example"), first);
  assert.equal(blocker.cosmeticCacheSize(), 1, "second visit reuses the cached string");
  blocker.cosmeticCss("other.example");
  assert.equal(blocker.cosmeticCacheSize(), 1, "sites without exceptions are not cached");
  assert.equal(createBlocker(parseFilterList(text)).cosmeticCacheSize(), 0, "a reload builds a fresh blocker with an empty cache");
});

test("the cosmetic cache keeps at most 32 hostnames", () => {
  const blocker = createBlocker(parseFilterList("##.a\n##.b\nx.example#@#.b\n"));
  for (let index = 0; index < 40; index++) blocker.cosmeticCss(`x.example`.replace("x", `h${index}.x`));
  assert.equal(blocker.cosmeticCacheSize(), 32);
});

test("downloads lists, rejects non-list responses, and loads from the cache", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fox-lists-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const lists = [{ name: "one", url: "https://lists.example/one.txt" }, { name: "two", url: "https://lists.example/two.txt" }];
  const bodies = { "https://lists.example/one.txt": LIST, "https://lists.example/two.txt": "<html>captive portal</html>" };
  const store = createFilterListStore({ directory, lists, fetchImpl: async url => ({ ok: true, text: async () => bodies[url] }) });

  assert.equal(await store.load(), null);
  assert.equal(await store.needsUpdate(), true);
  assert.equal(await store.update(), true);
  const blocker = await store.load();
  assert.equal(blocker.size, 4);

  const offline = createFilterListStore({ directory, lists, fetchImpl: async () => { throw new Error("offline"); } });
  assert.equal(await offline.update(), false);
  assert.equal((await offline.load()).size, 4, "cached copy still used");
});

test("builds element-hiding CSS from generic and site rules, honouring exceptions", () => {
  const { cosmetic } = parseFilterList(`[Adblock Plus 2.0]
##.ad-banner
###sponsored
news.example##.promo-box
~other.example##.not-supported
example.com##div:has-text(Advertisement)
##+js(set-constant, x, 1)
news.example#@#.ad-banner
#@#.harmless
##.harmless
example.com#?#.procedural`);
  const blocker = createBlocker({ cosmetic });
  assert.equal(blocker.cosmeticSize, 2, "generic: .ad-banner and #sponsored; .harmless excepted everywhere");
  const general = blocker.cosmeticCss("www.site.example");
  assert.equal(general, ".ad-banner{display:none!important}\n#sponsored{display:none!important}");
  const news = blocker.cosmeticCss("www.news.example");
  assert.doesNotMatch(news, /\.ad-banner/u, "site exception removes a generic rule there");
  assert.match(news, /\.promo-box/u);
  assert.doesNotMatch(general + news, /has-text|\+js|not-supported|procedural|harmless/u);
});

test("uBlock Origin syntax this blocker can't apply is skipped safely, never thrown or applied wrongly", () => {
  const text = `! Title: uBlock filters
! Version: 2026.1
||ads.example^
||tracker.example^$third-party,important
||redirected.example^$redirect=noopjs
||params.example^$removeparam=utm_source
||scoped.example^$script,domain=news.example
||csp.example^$csp=script-src 'none'
||badfilter.example^$badfilter
||popup.example^$popup
||denied.example^$denyallow=cdn.example
||header.example^$header=via:1.1 google
@@||fine.example^$script
@@||unbreak.example^$ghide
@@||unbreak.example/path/*$xhr
/banner/*/ad.js$script
||pathrule.example/ads/*
example.com##+js(abort-on-property-read, x)
example.com##^script:has-text(adblock)
example.com##.panel:has-text(Advertisement)
example.com##.box:matches-css(display: block)
example.com##.box:remove()
example.com##.box:style(color: red)
example.com##.box:upward(2)
example.com##:xpath(//div)
example.com#?#.procedural
example.com#$#.rule { display: none }
example.com#%#//scriptlet("abort-on-property-read", "x")
example.com#@#+js()
example.com##.plain-ad
##.generic-ad
google.*##.entity-rule
~skip.example##.negated
##.has-css:not(.nested)
##a[href*="x"]:not(:has-text(sponsor))
##.with-brace{color:red}`;
  const { hosts, exceptions, cosmetic } = parseFilterList(text);
  assert.deepEqual([...hosts].sort(), ["ads.example", "tracker.example"], "only plain host rules with options it understands");
  assert.deepEqual([...exceptions].sort(), ["fine.example"]);
  assert.deepEqual([...cosmetic.generic].sort(), [".generic-ad", ".has-css:not(.nested)"]);
  assert.deepEqual([...(cosmetic.specific.get("example.com") ?? [])], [".plain-ad"]);
  assert.equal(cosmetic.exceptions.size, 0, "a scriptlet exception is not a selector exception");
  const css = createBlocker({ cosmetic }).cosmeticCss("example.com");
  assert.doesNotMatch(css, /has-text|matches|remove|style\(|upward|xpath|\+js|procedural|scriptlet|brace/u);
});

test("uBlock Origin lists are part of the list set, download with their own header, and privacy hosts count as trackers", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fox-lists-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const urls = FILTER_LISTS.map(list => list.url);
  for (const url of [
    "https://ublockorigin.github.io/uAssets/filters/filters.txt",
    "https://ublockorigin.github.io/uAssets/filters/privacy.txt",
    "https://ublockorigin.github.io/uAssets/filters/badware.txt",
    "https://ublockorigin.github.io/uAssets/filters/unbreak.txt"
  ]) assert.ok(urls.includes(url), url);
  assert.equal(ANNOYANCE_LISTS[0].url, "https://secure.fanboy.co.nz/fanboy-annoyance.txt");
  assert.equal(looksLikeFilterList("! Title: uBlock filters\n||a.example^\n"), true);
  assert.equal(looksLikeFilterList("[Adblock Plus 2.0]\n"), true);
  assert.equal(looksLikeFilterList("<html>Not found</html>"), false);
  const bodies = {
    "https://easylist.to/easylist/easylist.txt": "[Adblock Plus 2.0]\n||ads.example^\n",
    "https://easylist.to/easylist/easyprivacy.txt": "[Adblock Plus 2.0]\n||ep.example^\n",
    "https://ublockorigin.github.io/uAssets/filters/filters.txt": "! Title: uBlock filters\n||ub.example^\n||redirected.example^$redirect=noopjs\nexample.com##+js(nowebrtc)\n",
    "https://ublockorigin.github.io/uAssets/filters/privacy.txt": "! Title: uBlock filters - Privacy\n||ubprivacy.example^\n",
    "https://ublockorigin.github.io/uAssets/filters/badware.txt": "! Title: uBlock filters - Badware risks\n||bad.example^\n",
    "https://ublockorigin.github.io/uAssets/filters/unbreak.txt": "! Title: uBlock filters - Unbreak\n@@||ub.example^$script\n"
  };
  const store = createFilterListStore({ directory, fetchImpl: async url => ({ ok: true, text: async () => bodies[url] ?? "" }) });
  assert.equal(await store.update(), true);
  const blocker = await store.load();
  const request = host => ({ url: `https://${host}/x.js`, pageUrl: "https://news.example/", resourceType: "script" });
  assert.equal(blocker.shouldBlock(request("bad.example")), true);
  assert.equal(blocker.shouldBlock(request("redirected.example")), false);
  assert.equal(blocker.shouldBlock(request("ub.example")), false, "the Unbreak exception wins");
  assert.equal(blocker.categoryFor(request("ubprivacy.example")), "trackers");
  assert.equal(blocker.categoryFor(request("ads.example")), "ads");
});

test("filter lists are downloaded only while a protection that uses them is on", () => {
  const off = { contentBlocking: false, cookieBanners: false, overlayBlocker: false, popupBlocker: false };
  assert.deepEqual(wantedFilterLists(off), { filters: false, cookies: false, annoyances: false });
  assert.deepEqual(wantedFilterLists({ ...off, contentBlocking: true }), { filters: true, cookies: false, annoyances: false });
  assert.deepEqual(wantedFilterLists({ ...off, cookieBanners: true }), { filters: false, cookies: true, annoyances: false });
  assert.deepEqual(wantedFilterLists({ ...off, overlayBlocker: true }), { filters: false, cookies: false, annoyances: true });
  assert.deepEqual(wantedFilterLists({ ...off, popupBlocker: true }), { filters: true, cookies: true, annoyances: true }, "pop-up rules live in all three lists");
});

// A list like uBlock's: a main file that pulls in others lying next to it.
async function partedStore(t, bodies, { bundled = null, directory = null } = {}) {
  const folder = directory ?? await mkdtemp(join(tmpdir(), "fox-lists-"));
  if (!directory) t.after(() => rm(folder, { recursive: true, force: true }));
  const asked = [];
  const store = createFilterListStore({
    directory: folder, bundled, lists: [{ name: "ub", url: "https://lists.example/f/filters.txt" }],
    fetchImpl: async url => {
      asked.push(url);
      return { ok: url in bodies, text: async () => bodies[url] ?? "" };
    }
  });
  return { store, asked, folder };
}
const MAIN = "! Title: main\n||main.example^\n!#include one.txt\n!#if env_mobile\n!#include mobile.txt\n!#endif\n!#include two.txt\n||end.example^\n";
const PARTED = {
  "https://lists.example/f/filters.txt": MAIN,
  "https://lists.example/f/one.txt": "! Title: one\n||one.example^\n!#if env_firefox\n||firefox.example^\n!#endif\n",
  "https://lists.example/f/two.txt": "! Title: two\n||two.example^\n"
};

test("downloads the files a list is split into and reads them in their place", async t => {
  const { store, asked } = await partedStore(t, PARTED);
  assert.equal(await store.update(), true);
  assert.deepEqual(asked.sort(), Object.keys(PARTED).sort(), "nothing for phones is fetched");
  const [{ text, trackers }] = await store.texts();
  assert.equal(trackers, false);
  assert.deepEqual(text.split("\n").filter(line => line && !line.startsWith("!")), ["||main.example^", "||one.example^", "||two.example^", "||end.example^"]);
  assert.equal(await store.needsUpdate(), false);
  assert.equal((await store.load()).size, 2, "the simple rules come from the main file, which is quick to read");
});

test("a missing part keeps the rest working and is fetched again", async t => {
  const { "https://lists.example/f/two.txt": two, ...without } = PARTED;
  const first = await partedStore(t, without);
  assert.equal(await first.store.update(), true);
  assert.match((await first.store.texts())[0].text, /one\.example[^]*end\.example/u);
  assert.equal(await first.store.needsUpdate(), true);
  const later = await partedStore(t, PARTED, { directory: first.folder });
  assert.equal(await later.store.update(), true);
  assert.match((await later.store.texts())[0].text, /two\.example/u);
  assert.equal(await later.store.needsUpdate(), false);
});

test("a new part that has no rules yet counts as there, but never replaces one that has rules", async t => {
  const empty = "! Title: uBlock filters (2027)\n! New filters from January 2027 to ->\n\n";
  const first = await partedStore(t, { ...PARTED, "https://lists.example/f/two.txt": empty });
  assert.equal(await first.store.update(), true);
  assert.deepEqual((await first.store.missing()).flat().filter(Boolean), []);
  assert.equal(await first.store.needsUpdate(), false, "it isn't asked for again and again");
  const later = await partedStore(t, { ...PARTED, "https://lists.example/f/one.txt": "! Title: one\n" }, { directory: first.folder });
  await later.store.update({ force: true });
  assert.match((await later.store.texts())[0].text, /one\.example[^]*two\.example/u);
  const comment = await partedStore(t, { ...PARTED, "https://lists.example/f/two.txt": "! nothing here\n" });
  await comment.store.update();
  assert.equal(await comment.store.needsUpdate(), true, "a bare comment is no list");
});

test("a part whose rules are indented has rules, and parts a list no longer names are removed", async t => {
  const indented = "! Title: two\n  ||two.example^\n";
  const first = await partedStore(t, { ...PARTED, "https://lists.example/f/two.txt": indented });
  await first.store.update();
  const later = await partedStore(t, { ...PARTED, "https://lists.example/f/two.txt": "! Title: two\n" }, { directory: first.folder });
  await later.store.update({ force: true });
  assert.match((await later.store.texts())[0].text, /two\.example/u);
  const names = async () => (await readdir(first.folder)).sort();
  assert.deepEqual(await names(), ["ub+one.txt", "ub+two.txt", "ub.txt"]);
  await writeFile(join(first.folder, "ub-other+two.txt"), "! another list's part\n||x.example^\n");
  const shorter = await partedStore(t, { ...PARTED, "https://lists.example/f/filters.txt": MAIN.replace("!#include two.txt\n", "") }, { directory: first.folder });
  await shorter.store.update({ force: true });
  assert.deepEqual(await names(), ["ub+one.txt", "ub-other+two.txt", "ub.txt"]);
});

test("a part that comes back as a web page never replaces the saved one", async t => {
  const first = await partedStore(t, PARTED);
  await first.store.update();
  const later = await partedStore(t, { ...PARTED, "https://lists.example/f/one.txt": "<html>sign in</html>" }, { directory: first.folder });
  await later.store.update({ force: true });
  assert.match((await later.store.texts())[0].text, /one\.example/u);
});

test("parts packed with Squelch are used until newer ones are downloaded", async t => {
  const packed = await partedStore(t, PARTED);
  await packed.store.update();
  const fresh = await partedStore(t, {}, { bundled: packed.folder });
  assert.match((await fresh.store.texts())[0].text, /one\.example[^]*two\.example/u);
});

test("the source key changes when any of the files does", async t => {
  const { store, folder } = await partedStore(t, PARTED);
  assert.equal(await store.sourceKey(), null, "nothing to build from yet");
  await store.update();
  const key = await store.sourceKey();
  assert.equal(await store.sourceKey(), key);
  await writeFile(join(folder, "ub+two.txt"), "! Title: two\n||changed.example^\n");
  assert.notEqual(await store.sourceKey(), key);
});

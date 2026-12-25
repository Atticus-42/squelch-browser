import test from "node:test";
import assert from "node:assert/strict";

import { createBlocker, parseFilterList, siteOf } from "../content-blocker.mjs";
import { cleanClickInfo, decideRedirect, decideServerRedirect, decideWindowOpen, isBlankTarget, isTrustedHost } from "../popup-blocker.mjs";
import { createPopupMatcher, evaluatePopupRules, parsePopupRule } from "../popup-rules.mjs";
import { createTabManager } from "../tabs.mjs";

const matcherFor = text => createPopupMatcher(parseFilterList(text).popups, { siteOf });

/* $popup rules */

test("reads $popup rules with and without extra options, and skips what it cannot honour", () => {
  assert.ok(parsePopupRule("||ads.example^$popup"));
  assert.ok(parsePopupRule("||ads.example^$popup,third-party"));
  assert.ok(parsePopupRule("||ads.example^$popup,3p,important"));
  assert.ok(parsePopupRule("/popunder.js$popup,domain=video.example|~safe.example"));
  assert.ok(parsePopupRule("@@||ok.example^$popup"));
  assert.equal(parsePopupRule("@@||ok.example^$popup").exception, true);
  assert.ok(parsePopupRule("$popup,domain=video.example"), "a rule with no pattern needs named pages");
  assert.equal(parsePopupRule("$popup"), null, "no pattern and no pages would block every pop-up");
  assert.equal(parsePopupRule("*$popup"), null);
  assert.equal(parsePopupRule("||ads.example^$script,popup"), null, "mixed with a network type: not a pop-up rule");
  assert.equal(parsePopupRule("||ads.example^$popup,redirect=noop"), null);
  assert.equal(parsePopupRule("/ads\\d+/$popup"), null, "regular expressions are not supported");
  assert.equal(parsePopupRule("||ads.example^$script"), null);
  assert.equal(parsePopupRule("||ads.example^"), null);
  assert.equal(parsePopupRule("! ||ads.example^$popup"), null);
  assert.equal(parsePopupRule("example.com##.popup"), null);
});

test("matches pop-up rules by pattern, third-party, and the opening page", () => {
  const rules = matcherFor(`[Adblock Plus 2.0]
||ads.example^$popup
||tracker.example^$popup,third-party
||first.example^$popup,~third-party
/popunder/*$popup,domain=video.example|~safe.video.example
|https://exact.example/go|$popup
||wild.example/a*c/z^$popup
`);
  const from = "https://news.example/story";
  assert.equal(rules.evaluate("https://ads.example/x", from), "block");
  assert.equal(rules.evaluate("https://sub.ads.example/x", from), "block", "subdomains");
  assert.equal(rules.evaluate("https://notads.example/x", from), null, "host anchored at a label");
  assert.equal(rules.evaluate("https://ads.example.evil.test/x", from), null, "the separator after the host");
  assert.equal(rules.evaluate("https://tracker.example/x", from), "block");
  assert.equal(rules.evaluate("https://tracker.example/x", "https://www.tracker.example/"), null, "third-party only");
  assert.equal(rules.evaluate("https://first.example/x", "https://first.example/"), "block");
  assert.equal(rules.evaluate("https://first.example/x", from), null, "first-party only");
  assert.equal(rules.evaluate("https://x.test/popunder/1", "https://video.example/watch"), "block");
  assert.equal(rules.evaluate("https://x.test/popunder/1", "https://safe.video.example/watch"), null, "excluded page");
  assert.equal(rules.evaluate("https://x.test/popunder/1", from), null, "other pages");
  assert.equal(rules.evaluate("https://exact.example/go", from), "block");
  assert.equal(rules.evaluate("https://exact.example/go/more", from), null, "end anchor");
  assert.equal(rules.evaluate("https://wild.example/abbbc/z", from), "block");
  assert.equal(rules.evaluate("https://wild.example/abbbc/zz", from), null);
  assert.equal(rules.evaluate("not a url", from), null);
});

test("@@ $popup exceptions win over block rules, within one list and across lists", () => {
  const blocking = matcherFor("||ads.example^$popup\n||also.example^$popup");
  const unbreak = matcherFor("@@||ads.example/ok^$popup\n@@||also.example^$popup,domain=trusted.example");
  assert.equal(evaluatePopupRules([blocking], "https://ads.example/ok/page", "https://a.example/"), "block");
  assert.equal(evaluatePopupRules([blocking, unbreak], "https://ads.example/ok/page", "https://a.example/"), "allow");
  assert.equal(evaluatePopupRules([blocking, unbreak], "https://ads.example/bad", "https://a.example/"), "block");
  assert.equal(evaluatePopupRules([blocking, unbreak], "https://also.example/", "https://trusted.example/"), "allow");
  assert.equal(evaluatePopupRules([blocking, unbreak], "https://also.example/", "https://other.example/"), "block");
  assert.equal(evaluatePopupRules([null, undefined], "https://ads.example/", "https://a.example/"), null);
});

test("$popup rules never become network rules, so they never block subresources", () => {
  const text = `[Adblock Plus 2.0]
||popunder.example^$popup
||popunder.example^$popup,third-party
||both.example^$script,popup
@@||popunder.example^$popup
||network.example^
`;
  const parsed = parseFilterList(text);
  assert.deepEqual([...parsed.hosts], ["network.example"], "only the plain network rule is a network rule");
  assert.deepEqual([...parsed.exceptions], [], "a pop-up exception is not a network exception");
  assert.equal(parsed.popups.blocks.length, 2);
  assert.equal(parsed.popups.allows.length, 1);
  const blocker = createBlocker(parsed);
  for (const resourceType of ["script", "image", "xhr", "subFrame", "stylesheet", "media"]) {
    assert.equal(blocker.shouldBlock({ url: "https://popunder.example/ad.js", pageUrl: "https://news.example/", resourceType }), false, resourceType);
    assert.equal(blocker.categoryFor({ url: "https://both.example/ad.js", pageUrl: "https://news.example/", resourceType }), null, resourceType);
  }
  assert.equal(blocker.shouldBlock({ url: "https://network.example/a.js", pageUrl: "https://news.example/", resourceType: "script" }), true);
  assert.equal(blocker.popupMatcher.evaluate("https://both.example/", "https://news.example/"), null, "mixed rules are skipped entirely");
  assert.equal(createBlocker(parseFilterList("||popunder.example^$popup")).size, 0);
});

test("a blocker knows its listed ad hosts for redirect chains", () => {
  const blocker = createBlocker(parseFilterList("||adnet.example^\n@@||ok.adnet.example^\n||only-popup.example^$popup"));
  assert.equal(blocker.isAdUrl("https://track.adnet.example/c?x=1"), true);
  assert.equal(blocker.isAdUrl("https://ok.adnet.example/"), false, "exceptions");
  assert.equal(blocker.isAdUrl("https://only-popup.example/"), false, "pop-up rules are not ad hosts");
  assert.equal(blocker.isAdUrl("nonsense"), false);
});

/* The pop-under decision */

const NOW = 1_000_000;
const click = (type, extra = {}) => ({ type, tag: type === "link" ? "a" : "div", hrefs: [], href: "", label: "", at: NOW - 200, ...extra });
const decide = (input = {}) => decideWindowOpen({
  openerUrl: "https://stream.example/watch/1", targetUrl: "https://ads.other.example/offer", now: NOW,
  prefs: { popupBlocker: true, contentBlocking: true }, allowlist: [], blockerAllowlist: [], rules: [], ...input
});

const adTargets = [
  "https://ck.dequeenfoiter.cyou/cx/AbCdEf0123456789_abCdEf0123456789",
  "https://www.lazada.com.ph/?trafficFrom=17449020_303586&laz_trackid=2:mm_171950622_123&mkttid=clk123&exlaz=c_lzd_byr:mm_123",
  "https://shop.example/?laz_trackid=abc", "https://shop.example/?trafficFrom=123",
  "https://shop.example/?mkttid=clk123", "https://shop.example/?exlaz=abc",
  "https://shopee.ph/?af_click_lookback=7d", "https://shopee.ph/?smtt=123",
  "https://www.amazon.com/product?tag=affiliate-20", "https://shop.example/?utm_medium=affiliate",
  "https://tracker.example/redirect/AbCdEf0123456789_abCdEf0123456789",
  "https://tracker.xyz/click?id=abc", "https://tracker.top/aff?token=abc",
  // Pop-under network chain seen on 2026-11-28: throwaway first hop, then zone-id endpoints.
  "https://worncalmy.cfd/iLbJSCuTDVIdFyQR/147821/?scontext_r=f_Fs5zq81Phed&nrb=1&param_3=nortb_fallback",
  "https://worncalmy.cfd/IWgpHrVAxIbANOorK/147821/",
  "https://nn125.com/link2?var=444697&var_3=7E5897E0&ymid=1657647&z=10853922&n=3",
  "https://nn125.com/rhd?z=12030641&syncedCookie=true&rhd=true",
  "https://nn125.com/afu.php?zoneid=10853921&var=10853921&rid=vVxd7oks2CwuLYRld13vyg%3D%3D&rhd=true"
];

test("ad destinations cannot borrow a payment label or form gesture to open cross-site", () => {
  for (const targetUrl of adTargets) {
    for (const gesture of [click("button", { label: "Pay now" }), click("submit")]) {
      assert.equal(decide({ targetUrl, click: gesture }).allow, false, targetUrl);
    }
  }
});

test("blank and labelled windows reject the observed chain when rechecked by the watcher", () => {
  for (const gesture of [click("other"), click("button", { label: "Sign in" })]) {
    assert.equal(decide({ openerUrl: "https://www.streamex.hn/", targetUrl: "about:blank", click: gesture }).watch, true);
    for (const targetUrl of adTargets.slice(0, 2)) {
      assert.equal(decide({ openerUrl: "https://www.streamex.hn/", targetUrl, click: gesture }).allow, false, targetUrl);
    }
  }
});

test("ad heuristics block overlay links but preserve same-site windows, trusted services and overrides", () => {
  for (const targetUrl of adTargets) {
    // An invisible full-page <a> to the redirector is the usual overlay trick, so a link click alone isn't enough.
    assert.equal(decide({ targetUrl, click: click("link", { hrefs: [targetUrl] }) }).reason, "ad-destination");
    assert.equal(decide({ targetUrl, openerUrl: new URL(targetUrl).origin }).reason, "same-site");
    assert.equal(decide({ targetUrl, allowlist: ["stream.example"] }).reason, "allowlisted");
    assert.equal(decide({ targetUrl, blockerAllowlist: ["stream.example"] }).reason, "allowlisted");
    assert.equal(decide({ targetUrl, prefs: { popupBlocker: false } }).reason, "disabled");
    assert.equal(decide({ targetUrl, rules: [matcherFor("@@*^$popup,domain=stream.example")] }).allow, true);
  }
  for (const targetUrl of ["https://accounts.google.com/login?utm_medium=affiliate", "https://www.paypal.com/checkout?tag=receipt"]) {
    assert.equal(decide({ targetUrl }).reason, "trusted-host");
  }
  for (const targetUrl of ["https://id.example/login?next=/redirect", "https://id.xyz/session", "https://shop.example/?tag=clothes", "https://id.example/redirect/short", "https://id.example/session?utm_medium=email",
    "https://store.top/ProductCatalog", "https://myapp.xyz/dashboard/settings", "https://cdn.example/link2", "https://forum.example/afu.php"]) {
    assert.equal(decide({ targetUrl, click: click("button", { label: "Sign in" }) }).allow, true, targetUrl);
  }
});

test("blocks a cross-site window opened by a click on something that is not a link", () => {
  const result = decide({ click: click("other", { tag: "div" }) });
  assert.equal(result.allow, false);
  assert.equal(result.reason, "cross-site-click");
});

test("blocks a cross-site window with no recent click, and with only an old one", () => {
  assert.equal(decide({ click: null }).allow, false);
  assert.equal(decide({ click: null }).reason, "no-gesture");
  assert.equal(decide({ click: click("link", { hrefs: ["https://ads.other.example/offer"], at: NOW - 6000 }) }).allow, false, "the click is stale");
});

test("blocks when the clicked link goes somewhere else than the new window", () => {
  const result = decide({ click: click("link", { hrefs: ["https://stream.example/watch/2"] }) });
  assert.equal(result.allow, false, "a link to the same site, with a pop-under riding on the click");
  assert.equal(decide({ click: click("link", { hrefs: ["https://elsewhere.example/page"] }) }).allow, false);
});

test("allows what the user clicked: links to the same address or site, any way they open it", () => {
  const exact = decide({ click: click("link", { hrefs: ["https://ads.other.example/offer"] }) });
  assert.deepEqual([exact.allow, exact.reason], [true, "link-click"]);
  assert.equal(decide({ click: click("link", { hrefs: ["https://ads.other.example/offer#frag"] }) }).allow, true, "a fragment is the same address");
  assert.equal(decide({ click: click("link", { hrefs: ["https://www.other.example/elsewhere"] }), targetUrl: "https://shop.other.example/x" }).allow, true, "the same site");
  // Ctrl+click, middle-click, and Shift+click open the same link; the click is what matters, not the disposition.
  assert.equal(decide({ click: click("link", { hrefs: ["https://ads.other.example/offer"] }) }).watch, false, "a clicked link is not watched");
  // A site that rewrites the link while it is pressed: either address counts.
  assert.equal(decide({ click: click("link", { hrefs: ["https://stream.example/out/1", "https://ads.other.example/offer"] }) }).allow, true);
});

test("allows a form submit", () => {
  assert.deepEqual([decide({ click: click("submit", { tag: "button" }) }).allow, decide({ click: click("submit", { tag: "form" }) }).reason], [true, "form-submit"]);
});

test("allows same-site windows with no click at all, like a page that opens its own help window", () => {
  assert.equal(decide({ targetUrl: "https://stream.example/help", click: null }).reason, "same-site");
  assert.equal(decide({ targetUrl: "https://cdn.stream.example/receipt", click: null }).allow, true);
});

test("allows sign-in and payment windows: well-known hosts, and buttons labelled for them", () => {
  for (const targetUrl of [
    "https://accounts.google.com/o/oauth2/auth?x=1", "https://appleid.apple.com/auth/authorize", "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    "https://www.facebook.com/v19.0/dialog/oauth", "https://www.facebook.com/dialog/share", "https://www.paypal.com/checkoutnow?token=1",
    "https://github.com/login/oauth/authorize", "https://checkout.stripe.com/c/pay/cs_1"
  ]) {
    assert.deepEqual([targetUrl, decide({ targetUrl, click: click("other") }).allow], [targetUrl, true]);
    assert.equal(decide({ targetUrl, click: null }).allow, true, `${targetUrl} even without a tracked click`);
  }
  assert.equal(decide({ targetUrl: "https://www.facebook.com/somepage", click: click("other") }).allow, false, "facebook.com pages are not all sign-in");
  for (const label of ["Pay now", "Checkout", "Sign in with Acme", "Log in", "Continue with Acme ID", "Buy tickets"]) {
    const result = decide({ targetUrl: "https://id.acme-pay.example/session", click: click("button", { tag: "button", label }) });
    assert.deepEqual([label, result.allow, result.reason], [label, true, "labelled-button"]);
  }
  assert.equal(decide({ targetUrl: "https://sso.partner.example/oauth/authorize?c=1", click: click("button", { tag: "button", label: "Go" }) }).allow, true, "a button opening an OAuth address");
  assert.equal(decide({ targetUrl: "https://sso.partner.example/oauth/authorize?c=1", click: click("other") }).allow, false, "but a bare div clicked does not");
  assert.equal(decide({ targetUrl: "https://ads.other.example/offer", click: click("button", { tag: "button", label: "Play" }) }).allow, false, "a Play button opening an ad");
});

test("lets labelled sign-in windows be watched for redirects to an ad", () => {
  assert.equal(decide({ targetUrl: "https://id.acme.example/session", click: click("button", { label: "Sign in" }) }).watch, true);
});

test("a blank window is allowed only after a click, and is watched", () => {
  const withClick = decide({ targetUrl: "about:blank", click: click("other") });
  assert.deepEqual([withClick.allow, withClick.watch], [true, true]);
  assert.equal(decide({ targetUrl: "", click: null }).allow, false);
  assert.equal(decide({ targetUrl: "about:blank", click: null }).reason, "no-gesture");
  assert.equal(isBlankTarget("about:blank"), true);
  assert.equal(isBlankTarget(""), true);
  assert.equal(isBlankTarget("https://a.example/"), false);
});

test("filter-list pop-up rules block even a clicked link, unless an exception or Shield says otherwise", () => {
  const rules = [matcherFor("||ads.other.example^$popup\n@@||ads.other.example/fine^$popup")];
  const linked = click("link", { hrefs: ["https://ads.other.example/offer"] });
  assert.deepEqual([decide({ rules, click: linked }).allow, decide({ rules, click: linked }).reason], [false, "list"]);
  assert.equal(decide({ rules, click: null }).reason, "list");
  assert.equal(decide({ rules, click: null, targetUrl: "https://ads.other.example/fine" }).reason, "list-exception");
  assert.equal(decide({ rules, click: null, prefs: { popupBlocker: true, contentBlocking: false } }).reason, "no-gesture", "content blocking off: the lists are not used, but the heuristic is");
  assert.equal(decide({ rules, click: linked, prefs: { popupBlocker: true, contentBlocking: false } }).allow, true);
  assert.equal(decide({ rules, click: null, blockerAllowlist: ["stream.example"] }).allow, true, "Shield off for the opener");
});

test("the setting and the allowlist switch the blocker off for a site", () => {
  const input = { click: null };
  assert.equal(decide({ ...input, prefs: { popupBlocker: false } }).allow, true);
  assert.equal(decide({ ...input, prefs: { popupBlocker: false } }).reason, "disabled");
  assert.equal(decide({ ...input, allowlist: ["stream.example"] }).reason, "allowlisted");
  assert.equal(decide({ ...input, allowlist: ["other.example"] }).allow, false, "another site's allowance does not apply");
  assert.equal(decide({ ...input, openerUrl: "https://www.stream.example/x", allowlist: ["stream.example"] }).allow, true, "keyed by the registrable site");
  assert.equal(decide({ ...input, prefs: {} }).allow, false, "on by default");
});

test("Squelch's own pages and non-web openers are never judged", () => {
  assert.equal(decide({ openerUrl: "file:///C:/app/ui/newtab.html", click: null }).allow, true);
  assert.equal(decide({ openerUrl: "about:blank", click: null }).allow, true);
});

test("addresses that are not web pages are refused", () => {
  assert.equal(decide({ targetUrl: "javascript:alert(1)", click: click("other") }).allow, false);
  assert.equal(decide({ targetUrl: "file:///C:/secret.txt", click: click("other") }).allow, false);
});

test("sign-in hosts match by suffix and path, not by look-alike names", () => {
  assert.equal(isTrustedHost("https://accounts.google.com/x"), true);
  assert.equal(isTrustedHost("https://accounts.google.com.evil.test/x"), false);
  assert.equal(isTrustedHost("https://notpaypal.com/"), false);
  assert.equal(isTrustedHost("https://www.paypal.com/"), true);
  assert.equal(isTrustedHost("javascript:void(0)"), false);
});

test("the click report from a page is cleaned before it is used", () => {
  assert.equal(cleanClickInfo(null, 1), null);
  assert.equal(cleanClickInfo("x", 1), null);
  const info = cleanClickInfo({ type: "bogus", tag: "DIV", hrefs: ["https://a.example/", 5, "x".repeat(5000)], label: "  Pay \n now  " }, 42);
  assert.deepEqual(info, { type: "other", tag: "div", href: "https://a.example/", hrefs: ["https://a.example/"], label: "Pay now", player: false, playerHosts: [], at: 42 });
  assert.equal(cleanClickInfo({ type: "link", href: "https://b.example/" }, 1).hrefs[0], "https://b.example/");
});

/* Where the decision plugs into tabs */

function gateFixture(onWindowOpen) {
  const views = [];
  const tabs = createTabManager({
    attachPageView() {},
    onWindowOpen,
    createWebContentsView: () => {
      const view = {
        webContents: {
          loadURL() {}, focus() {}, close() {}, canGoBack: () => false, canGoForward: () => false, setZoomFactor() {},
          getURL: () => "", getTitle: () => "", on() {}, setWindowOpenHandler(handler) { view.openHandler = handler; }
        }
      };
      views.push(view);
      return view;
    }
  });
  return { tabs, views };
}

test("tabs ask the pop-up gate before opening anything, and a refusal opens nothing", () => {
  const asked = [];
  const { tabs, views } = gateFixture(request => { asked.push(request.url); return request.url.includes("blocked") ? { action: "deny" } : { action: "open" }; });
  tabs.createTab("https://one.example");
  assert.deepEqual(views[0].openHandler({ url: "https://blocked.example/", disposition: "foreground-tab" }), { action: "deny" });
  assert.deepEqual(views[0].openHandler({ url: "https://fine.example/", disposition: "foreground-tab" }), { action: "deny" });
  assert.deepEqual(asked, ["https://blocked.example/", "https://fine.example/"]);
  assert.deepEqual(tabs.getState().tabs.map(tab => tab.url), ["https://one.example/", "https://fine.example/"]);
});

test("a blank window the gate allows is created as a tab and handed back to the page", () => {
  let opened = null;
  const { tabs, views } = gateFixture(() => ({ action: "blank", opened: (id, contents) => { opened = { id, contents }; } }));
  tabs.createTab("https://one.example");
  const answer = views[0].openHandler({ url: "about:blank", disposition: "foreground-tab" });
  assert.equal(answer.action, "allow");
  const contents = answer.createWindow({});
  assert.equal(tabs.getState().tabs.length, 2);
  assert.equal(opened.id, tabs.getState().activeTabId);
  assert.equal(opened.contents, contents);
  assert.equal(contents, views[1].webContents);
});

test("without a gate, or for a blank window the gate does not allow, no blank window is ever created", () => {
  const plain = gateFixture(null);
  plain.tabs.createTab("https://one.example");
  assert.deepEqual(plain.views[0].openHandler({ url: "about:blank", disposition: "new-window" }), { action: "deny" });
  const gated = gateFixture(() => ({ action: "deny" }));
  gated.tabs.createTab("https://one.example");
  assert.deepEqual(gated.views[0].openHandler({ url: "", disposition: "new-window" }), { action: "deny" });
  assert.equal(gated.tabs.getState().tabs.length, 1);
  assert.deepEqual(gated.views[0].openHandler({ url: "javascript:alert(1)", disposition: "new-window" }), { action: "deny" });
});

/* Player clicks and the tab-under trick */

const playerClick = (extra = {}) => cleanClickInfo({ type: "other", tag: "div", hrefs: [], label: "", player: true, playerHosts: ["embed.example"], ...extra }, 10_000);
const open = (targetUrl, click, extra = {}) => decideWindowOpen({ openerUrl: "https://stream.example/watch", targetUrl, click, now: 10_100, prefs: {}, ...extra });

test("a click on a video player that opens another site is blocked even though it is a real click", () => {
  assert.deepEqual(open("https://ads.example/offer", playerClick()), { allow: false, reason: "player-click", watch: false });
  // an invisible link laid over the player is no more welcome than a plain overlay
  const overlayLink = playerClick({ type: "link", tag: "a", hrefs: ["https://ads.example/offer"] });
  assert.equal(open("https://ads.example/offer", overlayLink).reason, "player-click");
});

test("a player click may still open the player's own embed site, the page's own site, and a blank window that is watched", () => {
  assert.equal(open("https://embed.example/real", playerClick()).allow, true);
  assert.equal(open("https://cdn.embed.example/real", playerClick()).allow, true);
  assert.equal(open("https://stream.example/other", playerClick()).reason, "same-site");
  const blank = open("about:blank", playerClick());
  assert.deepEqual([blank.allow, blank.watch], [true, true]);
});

test("a visible link or labelled button the user clicked still opens, and the allowlist still wins", () => {
  const link = cleanClickInfo({ type: "link", tag: "a", hrefs: ["https://news.example/story"], label: "Read the story" }, 10_000);
  assert.deepEqual(open("https://news.example/story", link), { allow: true, reason: "link-click", watch: false });
  assert.equal(open("https://ads.example/offer", playerClick(), { allowlist: ["stream.example"] }).allow, true);
  assert.equal(open("https://ads.example/offer", playerClick(), { prefs: { popupBlocker: false } }).allow, true);
  assert.equal(cleanClickInfo({ type: "link", hrefs: [] }, 1).player, false, "the player flag defaults to off");
  assert.deepEqual(cleanClickInfo({ player: true, playerHosts: ["A.example", 5, "b.example"] }, 1).playerHosts, ["a.example", "b.example"]);
});

const redirect = (destinationUrl, extra = {}) => decideRedirect({
  openerUrl: "https://stream.example/watch", destinationUrl, opened: { at: 10_000, clickAt: 9_990, targetSite: "stream.example" },
  click: { at: 9_990 }, now: 10_400, prefs: {}, ...extra
});

test("a tab sent to another site right after the same click opened a window is a tab-under and is cancelled", () => {
  assert.deepEqual(redirect("https://ads.example/landing"), { allow: false, reason: "tab-under" });
});

test("a tab that navigates for other reasons is left alone", () => {
  assert.equal(redirect("https://ads.example/x", { now: 25_000 }).reason, "no-recent-click", "well after the click");
  assert.equal(redirect("https://ads.example/x", { now: 14_000, click: { at: 11_000 } }).reason, "no-recent-click", "the user clicked again since");
  assert.equal(redirect("https://ads.example/x", { click: null }).reason, "no-recent-click", "no click at all");
  assert.equal(redirect("https://stream.example/next").reason, "same-site");
  assert.equal(redirect("https://accounts.google.com/o/oauth2/auth").reason, "trusted-host");
  assert.equal(redirect("https://stream.example/next", { opened: { at: 10_000, clickAt: 9_990, targetSite: "other.example" } }).allow, true);
  assert.equal(redirect("https://ads.example/x", { opened: { at: 10_000, clickAt: 9_990, targetSite: "ads.example" } }).reason, "same-as-opened");
  assert.equal(redirect("https://ads.example/x", { allowlist: ["stream.example"] }).reason, "allowlisted");
  assert.equal(redirect("https://ads.example/x", { prefs: { popupBlocker: false } }).reason, "disabled");
  assert.equal(decideRedirect({ openerUrl: "fox://newtab", destinationUrl: "https://ads.example/" }).allow, true);
});

test("a tab-under that waits a few seconds, with no click since the window opened, is still cancelled", () => {
  assert.deepEqual(redirect("https://ads.example/landing", { now: 13_000 }), { allow: false, reason: "tab-under" });
  assert.deepEqual(redirect("https://ads.example/landing", { now: 19_500 }), { allow: false, reason: "tab-under" });
  assert.equal(redirect("https://ads.example/landing", { now: 13_000, opened: { at: 10_000, clickAt: 9_990, targetSite: "ads.example" } }).reason, "same-as-opened");
  // A sign-in or payment window that finishes later and sends the page on is the flow working.
  assert.equal(redirect("https://sso.corp.example/login?done=1", { now: 13_000 }).allow, true);
  assert.equal(redirect("https://shop.example/thanks", { now: 13_000, click: { at: 9_990, label: "Pay now" } }).allow, true);
});

test("a page sending itself to a listed ad host with no click is a forced redirect and is cancelled", () => {
  const forced = extra => decideRedirect({ openerUrl: "https://stream.example/watch", destinationUrl: "https://ads.example/landing", now: 50_000, prefs: {}, ...extra });
  assert.deepEqual(forced({ adDestination: true }), { allow: false, reason: "forced-ad-redirect" });
  assert.equal(forced({}).reason, "no-recent-click", "an unlisted host is left alone");
  assert.equal(forced({ adDestination: true, allowlist: ["stream.example"] }).reason, "allowlisted");
  assert.equal(forced({ adDestination: true, prefs: { popupBlocker: false } }).reason, "disabled");
  assert.equal(forced({ adDestination: true, click: { at: 49_900, type: "link", hrefs: ["https://ads.example/landing"] } }).reason, "link-click", "a link the user pressed still goes");
});

// A click on a film poster (a link to the film on the same site) that sends the tab to an ad instead.
const hijack = (destinationUrl, click) => decideRedirect({
  openerUrl: "https://stream.example/", destinationUrl, opened: null, click: { at: 9_900, hrefs: [], label: "", ...click }, now: 10_300, prefs: {}
});

test("a click that sends the tab to another site it didn't point at is a hijack and is cancelled", () => {
  assert.deepEqual(hijack("https://ck.ads.example/cx/123", { type: "link", hrefs: ["https://stream.example/watch/movie/1"] }), { allow: false, reason: "click-hijack" });
  assert.deepEqual(hijack("https://shop.example/?trafficFrom=1", { type: "button", label: "Play" }), { allow: false, reason: "click-hijack" });
  assert.deepEqual(hijack("https://ck.ads.example/cx/123", { type: "other" }), { allow: false, reason: "click-hijack" });
});

test("what the click really asked for still goes through", () => {
  assert.equal(hijack("https://news.example/story", { type: "link", hrefs: ["https://news.example/story"] }).reason, "link-click");
  assert.equal(hijack("https://search.example/?q=film", { type: "submit" }).reason, "form-submit");
  assert.equal(hijack("https://shop.example/cart", { type: "button", label: "Checkout" }).reason, "sign-in-or-pay");
  assert.equal(hijack("https://id.example/login?next=1", { type: "button", label: "Continue" }).reason, "sign-in-or-pay");
});

/* Server redirects of a page opened on the opener's own site */

const serverRedirect = (destinationUrl, options = {}) => decideServerRedirect({
  openerUrl: "https://stream.example/watch", startUrl: "https://stream.example/go/xyz", destinationUrl, now: 1000, newWindow: true,
  click: { type: "button", hrefs: [], label: "Play", at: 900 }, ...options
});
const linkClick = (href, label = "") => ({ type: "link", hrefs: [href], label, at: 900 });

test("a same-site address that the server redirects to an ad is refused", () => {
  assert.equal(decideWindowOpen({ openerUrl: "https://stream.example/", targetUrl: "https://stream.example/go/xyz" }).watchRedirects, true);
  assert.equal(serverRedirect("https://ads.example/land", { listed: true }).reason, "ad-redirect");
  assert.equal(serverRedirect("https://ads.example/land", { listed: true, newWindow: false }).allow, false);
  assert.equal(serverRedirect("https://ads.example/land", { listed: true, newWindow: false, click: linkClick("https://stream.example/go/xyz") }).allow, false);
  assert.equal(serverRedirect("https://network.example/afu.php?zoneid=12345").allow, false, "a pop-under endpoint no list names");
  assert.equal(serverRedirect("https://network.example/afu.php?zoneid=12345", { newWindow: false }).allow, false);
});

test("ordinary redirects, sign-ins, payments, downloads and outgoing links are let through", () => {
  const allowed = (url, options) => assert.equal(serverRedirect(url, options).allow, true, url);
  const long = "AbCdEf0123456789_abCdEf0123456789";
  for (const newWindow of [true, false]) {
    allowed("https://news.example/story", { newWindow });
    allowed("https://stream.example/watch/1", { newWindow, listed: true });
    allowed("https://accounts.google.com/o/oauth2/v2/auth?client_id=1", { newWindow, listed: true });
    allowed(`https://sso.example/redirect/${long}`, { newWindow, startUrl: "https://stream.example/login" });
    allowed(`https://bank.example/redirect/${long}`, { newWindow, click: { type: "button", hrefs: [], label: "Pay now", at: 900 } });
    allowed(`https://bank.example/redirect/${long}`, { newWindow, click: { type: "submit", hrefs: [], label: "", at: 900 } });
    allowed(`https://files.example/click/${long}/film.srt`, { newWindow });
    allowed(`https://files.example/click/${long}`, { newWindow, startUrl: "https://stream.example/download/7" });
    // A mail or video site's own outgoing-link address.
    allowed(`https://click.shop.example/click/${long}`, { newWindow, startUrl: "https://stream.example/redirect?q=https%3A%2F%2Fshort.example%2Fa" });
    allowed("https://ads.example/x", { newWindow, listed: true, listException: true });
  }
  const named = "https://stream.example/url?q=https%3A%2F%2Fads.example%2Fabout";
  allowed("https://ads.example/about", { listed: true, startUrl: named, click: linkClick(named) });
  // In the page's own tab a clicked link may go to a shop through an affiliate address, directly or not.
  allowed("https://www.amazon.com/dp/1?tag=site-20", { newWindow: false, click: linkClick("https://stream.example/go/xyz") });
});

test("server redirects respect the switch and the allowed sites", () => {
  for (const options of [{ prefs: { popupBlocker: false } }, { allowlist: ["stream.example"] }, { blockerAllowlist: ["stream.example"] }]) {
    assert.equal(serverRedirect("https://ads.example/land", { listed: true, ...options }).allow, true);
  }
});

test("tracker-list hosts, which sit between links and shops, can be left out of the ad host check", () => {
  const blocker = createBlocker({ hosts: new Set(["ads.example", "clicks.example"]), trackerHosts: new Set(["clicks.example"]) });
  assert.equal(blocker.isAdUrl("https://go.clicks.example/x"), true);
  assert.equal(blocker.isAdUrl("https://go.clicks.example/x", { trackers: false }), false);
  assert.equal(blocker.isAdUrl("https://go.ads.example/x", { trackers: false }), true);
});

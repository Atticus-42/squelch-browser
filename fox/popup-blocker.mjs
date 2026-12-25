// Pop-up and pop-under ad blocking: decides whether a page may open a new tab or window.
// Pure functions only (the wiring is in features/popup-ui.mjs), so every case is unit-tested.
import { siteOf } from "./content-blocker.mjs";
import { evaluatePopupRules } from "./popup-rules.mjs";

// A click opens things for about as long as the browser's own user activation lasts.
export const GESTURE_MS = 5000;
// A pop-up that leaves a blank page is watched for this many navigations and this long.
export const WATCH_NAVIGATIONS = 3;
export const WATCH_MS = 5000;
// A page that opens a window and then sends its own tab to another site within this long (from the same click) is a tab-under ad.
export const TAB_UNDER_MS = 1500;
// ...or later, with no click on the page since that window opened (a tab-under that waits).
export const TAB_UNDER_IDLE_MS = 10_000;
// A page that sends its own tab to another site this soon after a click on something that isn't a
// link there is hijacking the click (film sites send the tab to an ad this way).
export const HIJACK_MS = 1500;

// Sign-in and payment services pop-ups legitimately open. Host suffix, plus an optional path pattern.
const TRUSTED = Object.freeze([
  ["accounts.google.com"], ["appleid.apple.com"], ["idmsa.apple.com"], ["login.microsoftonline.com"], ["login.live.com"],
  ["login.microsoft.com"], ["login.yahoo.com"], ["accounts.spotify.com"], ["id.twitch.tv"], ["auth0.com"], ["okta.com"],
  ["paypal.com"], ["paypalobjects.com"], ["checkout.stripe.com"], ["js.stripe.com"], ["pay.google.com"], ["secure.checkout.visa.com"],
  ["facebook.com", /^\/(?:v[\d.]+\/)?dialog\/|^\/login|^\/plugins\//u],
  ["github.com", /^\/login/u], ["discord.com", /^\/oauth2/u], ["slack.com", /^\/oauth/u], ["linkedin.com", /^\/oauth|^\/uas\/login/u],
  ["x.com", /^\/i\/oauth2|^\/oauth|^\/intent\//u], ["twitter.com", /^\/i\/oauth2|^\/oauth|^\/intent\//u], ["api.twitter.com", /^\/oauth/u],
  ["amazon.com", /^\/ap\//u], ["google.com", /^\/o\/oauth2|^\/accounts|^\/signin/u]
]);

// Buttons that open a sign-in, payment, or share window.
const LABEL = /\b(?:pay|payment|checkout|check\s?out|buy|purchase|place order|sign[\s-]?in|sign[\s-]?up|log[\s-]?in|login|connect|continue with|authori[sz]e|donate|subscribe|share|tweet|verify|link account)\b/iu;
const AUTH_PATH = /\/(?:oauth2?|authorize|auth|login|log-in|signin|sign-in|sso|saml|connect|checkout|pay|payment|payments|share|sharer|intent\/tweet)(?:[/?#.]|$)/iu;

// Used only for unrelated, untrusted pop-up destinations. A TLD or a generic
// query key alone is not enough: ordinary sign-in and shopping URLs use both.
function isAdDestination(url) {
  const params = new Map([...url.searchParams].map(([key, value]) => [key.toLowerCase(), value]));
  if (["laz_trackid", "trafficfrom", "mkttid", "exlaz", "af_click_lookback", "smtt"].some(key => params.has(key))) return true;
  if (params.get("utm_medium")?.toLowerCase() === "affiliate") return true;
  if (/(?:^|\.)amazon\.(?:com|co\.[a-z]{2}|com\.[a-z]{2}|[a-z]{2})$/iu.test(url.hostname) && params.has("tag")) return true;
  // Pop-under ad networks: zone-id endpoints (afu.php?zoneid=..., link2?...&z=..., rhd?z=...) and their
  // routing params (scontext_r, ymid). No normal sign-in or shop page uses these.
  if (/\/(?:afu\.php|link2|rhd)$/iu.test(url.pathname) && (params.has("zoneid") || params.has("z") || params.has("var"))) return true;
  if (params.has("scontext_r") || (params.has("ymid") && params.has("var"))) return true;
  const throwaway = /\.(?:cyou|xyz|top|click|icu|sbs|cfd|monster|quest|buzz|rest|bond)$/iu.test(url.hostname);
  // Throwaway domain whose path starts with a random mixed-case code (e.g. /iLbJSCuTDVIdFyQR/147821/).
  // At least 3 capitals and 3 lowercase letters, so ordinary CamelCase names like /ProductCatalog don't count.
  const first = /^\/([a-zA-Z\d]{12,})(?:\/|$)/u.exec(url.pathname)?.[1] ?? "";
  if (throwaway && (first.match(/[A-Z]/gu)?.length ?? 0) >= 3 && (first.match(/[a-z]/gu)?.length ?? 0) >= 3) return true;
  const route = /\/(?:cx|click|aff|affiliate|redirect)(?:\/|$)/iu.exec(url.pathname);
  if (!route) return false;
  const payload = url.pathname.slice(route.index + route[0].length) + url.search;
  return /[a-z\d_-]{24,}/iu.test(payload) || (throwaway && payload.length > 0);
}

const httpUrl = value => {
  try {
    const url = new URL(String(value ?? ""));
    return /^https?:$/u.test(url.protocol) && url.hostname ? url : null;
  } catch {
    return null;
  }
};

export function isBlankTarget(url) {
  const value = String(url ?? "").trim().toLowerCase();
  return !value || value === "about:blank" || value === "about:blank#blocked";
}

export function isTrustedHost(url) {
  const parsed = httpUrl(url);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  return TRUSTED.some(([suffix, path]) => (host === suffix || host.endsWith(`.${suffix}`)) && (!path || path.test(parsed.pathname)));
}

const sameAddress = (a, b) => {
  const left = httpUrl(a);
  const right = httpUrl(b);
  if (!left || !right) return false;
  left.hash = "";
  right.hash = "";
  return left.href === right.href;
};

// What the page-tools preload reports about the user's last real click, cleaned up. Everything else is dropped.
export function cleanClickInfo(input, at) {
  if (!input || typeof input !== "object") return null;
  const type = ["link", "button", "submit", "other"].includes(input.type) ? input.type : "other";
  const text = (value, max) => (typeof value === "string" ? value.replace(/\s+/gu, " ").trim().slice(0, max) : "");
  const hrefs = (Array.isArray(input.hrefs) ? input.hrefs : [input.href]).filter(item => typeof item === "string" && item.length <= 2048).slice(0, 4);
  // player: the click landed on a video or embedded player, or on something bare or oversized above one.
  // playerHosts: the addresses of the players under the click (the embed sites a pop-up may legitimately go to).
  const playerHosts = (Array.isArray(input.playerHosts) ? input.playerHosts : []).filter(item => typeof item === "string" && item.length <= 253).slice(0, 4).map(item => item.toLowerCase());
  return { type, tag: text(input.tag, 20).toLowerCase(), href: hrefs[0] ?? "", hrefs, label: text(input.label, 80), player: input.player === true, playerHosts, at: Number.isFinite(at) ? at : Date.now() };
}

const fresh = (click, now) => Boolean(click) && now - click.at <= GESTURE_MS && now - click.at >= -250;

// Does the clicked link lead to where the page is opening a window?
function linkLeadsTo(click, target) {
  return click.hrefs.some(href => sameAddress(href, target.href) || (httpUrl(href) && siteOf(httpUrl(href).hostname) === siteOf(target.hostname)));
}

// Decides one request to open a new tab or window.
//   openerUrl: the page asking; targetUrl: where the new window goes ("" or about:blank for a blank one);
//   click: the last trusted click the page reported ({ type, hrefs, label, at }); now: milliseconds;
//   prefs: { popupBlocker, contentBlocking }; allowlist: sites with pop-ups allowed; blockerAllowlist: Shield-off sites;
//   rules: matchers from the filter lists' $popup rules.
// Returns { allow, reason, watch }: `watch` asks the caller to close the new window if it later lands on an ad;
// `watchRedirects` asks it only to put the server's own redirects to decideServerRedirect.
export function decideWindowOpen({ openerUrl, targetUrl, click = null, now = Date.now(), prefs = {}, allowlist = [], blockerAllowlist = [], rules = [] }) {
  const opener = httpUrl(openerUrl);
  // Squelch's own pages and anything that is not a web page: nothing to judge.
  if (!opener) return { allow: true, reason: "not-a-web-page", watch: false };
  if (prefs.popupBlocker === false) return { allow: true, reason: "disabled", watch: false };
  const openerSite = siteOf(opener.hostname);
  if (allowlist.includes(openerSite) || blockerAllowlist.includes(openerSite)) return { allow: true, reason: "allowlisted", watch: false };
  const recent = fresh(click, now) ? click : null;

  if (isBlankTarget(targetUrl)) {
    // A blank window is where redirect chains start; with no click behind it, it is an ad.
    return recent ? { allow: true, reason: "blank-after-click", watch: true } : { allow: false, reason: "no-gesture", watch: false };
  }
  const target = httpUrl(targetUrl);
  if (!target) return { allow: false, reason: "not-a-web-address", watch: false };

  // The filter lists' $popup rules (and their exceptions), unless content blocking is off.
  if (prefs.contentBlocking !== false) {
    const verdict = evaluatePopupRules(rules, target.href, opener.href);
    if (verdict === "block") return { allow: false, reason: "list", watch: false };
    if (verdict === "allow") return { allow: true, reason: "list-exception", watch: false };
  }
  if (isTrustedHost(target.href)) return { allow: true, reason: "trusted-host", watch: false };
  // Allowed, but the site's own server can still send it on to an ad: see decideServerRedirect.
  if (siteOf(target.hostname) === openerSite) return { allow: true, reason: "same-site", watch: false, watchRedirects: true };

  // A different site. Real links, form submits, and sign-in or payment buttons are what the user asked for.
  if (!recent) return { allow: false, reason: "no-gesture", watch: false };
  // A click on a video player (or something bare or oversized sitting on it) that opens another site is an ad,
  // even though it is a real click; the click itself still reaches the player. The player's own embed site is fine.
  if (recent.player && recent.type !== "submit") {
    const embedded = (recent.playerHosts ?? []).some(host => siteOf(host) === siteOf(target.hostname));
    return embedded ? { allow: true, reason: "player-embed", watch: false } : { allow: false, reason: "player-click", watch: false };
  }
  // Ad overlays are often an invisible full-page <a> to a click redirector, so even a "real" link click
  // may not open an affiliate or redirector address in a new window. Always allow still overrides this.
  if (isAdDestination(target)) return { allow: false, reason: "ad-destination", watch: false };
  if (recent.type === "link" && linkLeadsTo(recent, target)) return { allow: true, reason: "link-click", watch: false };
  if (recent.type === "submit") return { allow: true, reason: "form-submit", watch: false };
  if ((recent.label && LABEL.test(recent.label)) || (recent.type === "button" && AUTH_PATH.test(target.pathname))) {
    return { allow: true, reason: "labelled-button", watch: true };
  }
  return { allow: false, reason: "cross-site-click", watch: false };
}

// Decides one navigation of a page's own tab to another address (the tab-under trick: a click opens the real
// content in a new window and sends the original tab to an ad).
//   opened: the last window the page was allowed to open, { at, clickAt } (clickAt: the click behind it).
//   click: the page's last click now. Only a redirect from the same click as a recent window.open is refused.
//   adDestination: the destination is on a listed ad host (the caller asks the filter lists).
export function decideRedirect({ openerUrl, destinationUrl, opened = null, click = null, now = Date.now(), prefs = {}, allowlist = [], blockerAllowlist = [], adDestination = false }) {
  const opener = httpUrl(openerUrl);
  const destination = httpUrl(destinationUrl);
  if (!opener || !destination) return { allow: true, reason: "not-a-web-page" };
  if (prefs.popupBlocker === false) return { allow: true, reason: "disabled" };
  const openerSite = siteOf(opener.hostname);
  if (allowlist.includes(openerSite) || blockerAllowlist.includes(openerSite)) return { allow: true, reason: "allowlisted" };
  const site = siteOf(destination.hostname);
  if (site === openerSite) return { allow: true, reason: "same-site" };
  if (isTrustedHost(destination.href)) return { allow: true, reason: "trusted-host" };
  // Tab-under: the same click opened a window and now sends this tab elsewhere. Film sites often wait a few
  // seconds (the user is looking at the new tab by then), so it counts until the user clicks this page again;
  // after the first moment a sign-in or payment flow finishing and sending the page on is let through.
  const openedAge = opened && Number.isFinite(opened.clickAt) && click?.at === opened.clickAt ? now - opened.at : NaN;
  if (openedAge >= -250 && openedAge <= TAB_UNDER_IDLE_MS) {
    const signInOrPay = (click.label && LABEL.test(click.label)) || AUTH_PATH.test(destination.pathname);
    if (openedAge <= TAB_UNDER_MS || !signInOrPay) {
      return opened.targetSite && opened.targetSite === site ? { allow: true, reason: "same-as-opened" } : { allow: false, reason: "tab-under" };
    }
  }
  const fromClick = Boolean(click) && now - click.at <= Math.max(TAB_UNDER_MS, HIJACK_MS) && now - click.at >= -250;
  // With no click at all, only a listed ad host is refused (a forced redirect to an ad network).
  if (!fromClick) return adDestination ? { allow: false, reason: "forced-ad-redirect" } : { allow: true, reason: "no-recent-click" };
  // Click hijack: what was clicked wasn't a way to that site. Real links there, sent forms, and
  // sign-in or payment buttons are what the user asked for.
  if (click.type === "submit") return { allow: true, reason: "form-submit" };
  if (click.type === "link" && linkLeadsTo(click, destination)) return { allow: true, reason: "link-click" };
  if ((click.label && LABEL.test(click.label)) || AUTH_PATH.test(destination.pathname)) return { allow: true, reason: "sign-in-or-pay" };
  return { allow: false, reason: "click-hijack" };
}

// Does this address say itself that it leads to another site ("/redirect?q=https://shop.example/...")?
// Returns those sites.
function namedSites(url) {
  return [...url.searchParams.values()].map(value => httpUrl(value)).filter(Boolean).map(named => siteOf(named.hostname)).filter(site => site !== siteOf(url.hostname));
}

const DOWNLOAD_PATH = /\/(?:downloads?|dl|files?|attachments?|export)(?:[/?#.]|$)/iu;
const FILE_NAME = /\.(?!(?:html?|php\d?|aspx?|jsp|cgi)$)[a-z][a-z\d]{1,4}$/iu;

// Decides one server redirect of a page that was opened at an address on the opener's own site ("/go/xyz"),
// in a new tab or in the opener's tab. Only an address identified as an ad is refused; anything else goes on.
//   click, now: the page's last click, and when the navigation started; newWindow: it opened a new tab;
//   listed: the destination is on a listed ad host; listException: a filter list says to let it through.
export function decideServerRedirect({ openerUrl, startUrl, destinationUrl, click = null, now = Date.now(), newWindow = false, prefs = {}, allowlist = [], blockerAllowlist = [], listed = false, listException = false }) {
  const opener = httpUrl(openerUrl);
  const start = httpUrl(startUrl);
  const destination = httpUrl(destinationUrl);
  if (!opener || !start || !destination) return { allow: true, reason: "not-a-web-page" };
  if (prefs.popupBlocker === false) return { allow: true, reason: "disabled" };
  const openerSite = siteOf(opener.hostname);
  if (allowlist.includes(openerSite) || blockerAllowlist.includes(openerSite)) return { allow: true, reason: "allowlisted" };
  const site = siteOf(destination.hostname);
  if (site === openerSite) return { allow: true, reason: "same-site" };
  if (listException) return { allow: true, reason: "list-exception" };
  if (isTrustedHost(destination.href)) return { allow: true, reason: "trusted-host" };
  const recent = fresh(click, now) ? click : null;
  const clickedLink = recent?.type === "link" && recent.hrefs.some(href => sameAddress(href, start.href));
  const named = namedSites(start);
  // A real link that says where it goes is the same as a direct link there.
  if (clickedLink && named.includes(site)) return { allow: true, reason: "named-link" };
  if (listed) return { allow: false, reason: "ad-redirect" };
  // The rest is recognised by its address alone, so whatever may be a sign-in, a payment, a sent form, a
  // download or an outgoing link (a mail or video site's "/redirect?q=...") is let through.
  if (!isAdDestination(destination)) return { allow: true, reason: "not-an-ad" };
  if (named.length) return { allow: true, reason: "outgoing-link" };
  if (recent?.type === "submit") return { allow: true, reason: "form-submit" };
  if ((recent?.label && LABEL.test(recent.label)) || AUTH_PATH.test(start.pathname) || AUTH_PATH.test(destination.pathname)) return { allow: true, reason: "sign-in-or-pay" };
  if (DOWNLOAD_PATH.test(start.pathname) || FILE_NAME.test(destination.pathname)) return { allow: true, reason: "download" };
  // In the page's own tab, a clicked link (or no click at all) may go to such an address directly
  // (decideRedirect), so it may by redirect too.
  if (!newWindow && (!recent || clickedLink)) return { allow: true, reason: "own-tab" };
  return { allow: false, reason: "ad-redirect" };
}

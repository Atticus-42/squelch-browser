// Built-in versions of popular extensions: ClearURLs-style link cleaning, SponsorBlock,
// YouTube upgrades, and cookie-banner handling. Everything here is pure or builds scripts;
// main.mjs decides where they run.

/* ---------- Clean links (ClearURLs) ---------- */

const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "gclsrc", "dclid", "gbraid", "wbraid", "msclkid", "mc_cid", "mc_eid", "_hsenc", "_hsmi",
  "__hssc", "__hstc", "__hsfp", "hsctatracking", "igshid", "igsh", "yclid", "ysclid", "twclid", "ttclid",
  "li_fat_id", "oly_anon_id", "oly_enc_id", "vero_conv", "vero_id", "wickedid", "rb_clickid", "s_cid",
  "mkt_tok", "_openstat", "ref_src", "ref_url", "srsltid"
]);
// Parameters that only track on specific sites (they mean something elsewhere).
const SITE_PARAMS = [
  [/(^|\.)(youtube\.com|youtu\.be)$/u, ["si", "pp", "feature"]],
  [/(^|\.)spotify\.com$/u, ["si", "context"]],
  [/(^|\.)(twitter\.com|x\.com)$/u, ["s", "t"]],
  [/(^|\.)instagram\.com$/u, ["igsh", "igshid", "img_index"]],
  [/(^|\.)tiktok\.com$/u, ["_r", "_t", "is_from_webapp", "sender_device", "is_copy_url"]],
  [/(^|\.)amazon\.[a-z.]+$/u, ["ref", "ref_", "pd_rd_i", "pd_rd_r", "pd_rd_w", "pd_rd_wg", "pf_rd_i", "pf_rd_m", "pf_rd_p", "pf_rd_r", "pf_rd_s", "pf_rd_t", "_encoding", "content-id", "psc", "qid", "sr", "sprefix", "crid", "dib", "dib_tag"]]
];
// Redirect wrappers whose real destination is in a query parameter.
const REDIRECTS = [
  [/^(www\.)?google\.[a-z.]+$/u, "/url", ["q", "url"]],
  [/^l\.facebook\.com$/u, "/l.php", ["u"]],
  [/^lm\.facebook\.com$/u, "/l.php", ["u"]],
  [/^l\.instagram\.com$/u, "/", ["u"]],
  [/^(www\.)?youtube\.com$/u, "/redirect", ["q"]],
  [/^out\.reddit\.com$/u, null, ["url"]],
  [/^steamcommunity\.com$/u, "/linkfilter/", ["url", "u"]]
];

function webUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

// Returns the URL without tracking parameters, following known redirect wrappers.
export function cleanUrl(value) {
  let url = webUrl(value);
  if (!url) return value;
  for (let hops = 0; hops < 3; hops++) {
    const wrapper = REDIRECTS.find(([host, path]) => host.test(url.hostname) && (path === null || url.pathname === path));
    const target = wrapper && wrapper[2].map(name => url.searchParams.get(name)).map(webUrl).find(Boolean);
    if (!target) break;
    url = target;
  }
  const siteParams = SITE_PARAMS.filter(([host]) => host.test(url.hostname)).flatMap(([, names]) => names);
  for (const name of [...url.searchParams.keys()]) {
    const lower = name.toLowerCase();
    if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower) || siteParams.includes(lower)) url.searchParams.delete(name);
  }
  // Amazon also puts tracking in the path: /dp/B0123/ref=sr_1_1
  if (/(^|\.)amazon\.[a-z.]+$/u.test(url.hostname)) url.pathname = url.pathname.replace(/\/ref=[^/]*$/u, "");
  return url.href;
}

/* ---------- YouTube ---------- */

const YOUTUBE_HOST = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/u;

export function isYouTube(url) {
  return Boolean(webUrl(url) && YOUTUBE_HOST.test(new URL(url).hostname));
}

export function youtubeVideoId(value) {
  const url = webUrl(value);
  if (!url || !YOUTUBE_HOST.test(url.hostname)) return null;
  const candidate = url.hostname.endsWith("youtu.be")
    ? url.pathname.slice(1)
    : url.pathname === "/watch" ? url.searchParams.get("v") : (/^\/(shorts|embed|live)\/([^/?#]+)/u.exec(url.pathname)?.[2] ?? null);
  return candidate && /^[\w-]{11}$/u.test(candidate) ? candidate : null;
}

/* ---------- SponsorBlock ---------- */

export const SPONSOR_CATEGORIES = Object.freeze({
  sponsor: "Sponsor",
  selfpromo: "Self-promotion",
  interaction: "Like/subscribe reminder",
  intro: "Intro animation",
  outro: "Endcards/credits",
  preview: "Preview/recap",
  filler: "Filler tangent",
  music_offtopic: "Non-music section"
});
export const DEFAULT_SPONSOR_CATEGORIES = Object.freeze(["sponsor"]);
export const SPONSORBLOCK_API = "https://sponsor.ajay.app/api/skipSegments/";

// The privacy-preserving lookup: only a 4-character hash prefix of the video ID is sent.
export function sponsorLookupUrl(hashPrefix, categories) {
  const cats = categories.filter(name => Object.hasOwn(SPONSOR_CATEGORIES, name));
  return `${SPONSORBLOCK_API}${hashPrefix}?categories=${encodeURIComponent(JSON.stringify(cats))}&actionTypes=${encodeURIComponent('["skip"]')}`;
}

export function pickSegments(response, videoId, categories) {
  const allowed = new Set(categories);
  const video = Array.isArray(response) ? response.find(item => item?.videoID === videoId) : null;
  return (video?.segments ?? [])
    .filter(item => allowed.has(item?.category) && (item.actionType ?? "skip") === "skip" && Array.isArray(item.segment))
    .map(item => ({ start: Number(item.segment[0]), end: Number(item.segment[1]), category: item.category, uuid: String(item.UUID ?? "").slice(0, 80) }))
    .filter(item => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end - item.start >= 1 && item.start >= 0)
    .sort((a, b) => a.start - b.start)
    .slice(0, 50);
}

// Runs in an isolated world on YouTube: skips the given segments and offers Undo.
export function sponsorSkipScript(videoId, segments) {
  const labels = JSON.stringify(SPONSOR_CATEGORIES);
  return `(() => {
  const state = globalThis.__foxSponsor ??= { videoId: null, segments: [], skipped: new Set(), installed: false };
  if (state.videoId !== ${JSON.stringify(videoId)}) state.skipped = new Set();
  state.videoId = ${JSON.stringify(videoId)};
  state.segments = ${JSON.stringify(segments)};
  if (state.installed) return state.segments.length;
  state.installed = true;
  const labels = ${labels};
  function toast(video, segment) {
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = '<style>div{position:fixed;left:24px;bottom:84px;z-index:2147483647;display:flex;gap:12px;align-items:center;padding:10px 14px;border-radius:10px;background:#261811;color:#fbeee0;font:14px Segoe UI,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.45)}button{border:1px solid #f07a2b;border-radius:6px;background:none;color:#ff9a4d;font:inherit;padding:3px 10px;cursor:pointer}</style><div><span></span><button>Undo</button></div>';
    root.querySelector("span").textContent = "Skipped " + (labels[segment.category] || "segment").toLowerCase();
    root.querySelector("button").addEventListener("click", () => { video.currentTime = segment.start; host.remove(); });
    document.documentElement.append(host);
    setTimeout(() => host.remove(), 5000);
  }
  document.addEventListener("timeupdate", event => {
    const video = event.target;
    if (!(video instanceof HTMLVideoElement) || !state.segments.length) return;
    const current = new URLSearchParams(location.search).get("v") || location.pathname.split("/")[2];
    if (current && current !== state.videoId) return;
    const time = video.currentTime;
    for (const segment of state.segments) {
      const key = segment.uuid || segment.start;
      if (time >= segment.start && time < segment.end - 0.3 && !state.skipped.has(key)) {
        state.skipped.add(key);
        video.currentTime = segment.end;
        toast(video, segment);
        break;
      }
    }
  }, true);
  return state.segments.length;
})()`;
}

// Hides YouTube Shorts shelves, sidebar entries, and Shorts results (Unhook-style).
export const HIDE_SHORTS_CSS = [
  "ytd-reel-shelf-renderer", "ytd-rich-shelf-renderer[is-shorts]", "ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])",
  "ytd-guide-entry-renderer:has(a[title=\"Shorts\"])", "ytd-mini-guide-entry-renderer[aria-label=\"Shorts\"]",
  "ytd-video-renderer:has(a[href^=\"/shorts/\"])", "ytd-grid-video-renderer:has(a[href^=\"/shorts/\"])",
  "ytd-rich-item-renderer:has(a[href^=\"/shorts/\"])", "grid-shelf-view-model:has(a[href^=\"/shorts/\"])",
  "yt-tab-shape[tab-title=\"Shorts\"]", "ytm-shorts-lockup-view-model", "ytm-shorts-lockup-view-model-v2"
].map(selector => `${selector}{display:none!important}`).join("\n");

// Runs in the page (the YouTube player's API lives there): best available quality and a
// default playback speed, applied as each new video loads.
// Default YouTube quality choices, best first; values are the player's own quality names.
export const YOUTUBE_QUALITIES = Object.freeze([
  ["auto", "Auto (YouTube decides)"], ["highest", "Highest available"], ["hd2160", "4K (2160p)"], ["hd1440", "1440p"],
  ["hd1080", "1080p"], ["hd720", "720p"], ["large", "480p"], ["medium", "360p"], ["small", "240p"], ["tiny", "144p"]
]);
const QUALITY_ORDER = ["highres", "hd2880", "hd2160", "hd1440", "hd1080", "hd720", "large", "medium", "small", "tiny"];

export const validYouTubeQuality = value => (YOUTUBE_QUALITIES.some(([id]) => id === value) ? value : null);

// The level to play: the chosen quality, or the best one below it when the video doesn't have it.
export function pickQualityLevel(available, wanted) {
  const levels = (available ?? []).filter(level => QUALITY_ORDER.includes(level)).sort((a, b) => QUALITY_ORDER.indexOf(a) - QUALITY_ORDER.indexOf(b));
  if (!levels.length || !wanted || wanted === "auto") return null;
  if (wanted === "highest") return levels[0];
  const limit = QUALITY_ORDER.indexOf(wanted);
  return levels.find(level => QUALITY_ORDER.indexOf(level) >= limit) ?? levels.at(-1);
}

export function youtubePlayerScript({ quality = "auto", speed }) {
  return `(() => {
  const settings = ${JSON.stringify({ quality: validYouTubeQuality(quality) ?? "auto", speed: Number(speed) || 1 })};
  const order = ${JSON.stringify(QUALITY_ORDER)};
  const pick = ${pickQualityLevel.toString().replace("QUALITY_ORDER", "order").replace(/QUALITY_ORDER/gu, "order")};
  window.__foxYouTube = settings;
  if (window.__foxYouTubeInstalled) return true;
  window.__foxYouTubeInstalled = true;
  const apply = () => {
    const player = document.getElementById("movie_player");
    const now = window.__foxYouTube;
    if (!player?.getAvailableQualityLevels) return;
    const level = pick(player.getAvailableQualityLevels(), now.quality);
    if (level) player.setPlaybackQualityRange?.(level, level);
    if (now.speed !== 1 && player.getPlaybackRate?.() === 1) player.setPlaybackRate?.(now.speed);
  };
  document.addEventListener("loadeddata", event => { if (event.target instanceof HTMLVideoElement) setTimeout(apply, 300); }, true);
  window.addEventListener("yt-navigate-finish", () => setTimeout(apply, 800));
  setTimeout(apply, 800);
  return true;
})()`;
}

/* ---------- Cookie banners ---------- */

// Runs in the page after it loads: asks common consent platforms to reject all optional
// cookies, or presses a visible "Reject"/"Only necessary" button inside a consent banner.
// If a banner Squelch hid left the page unable to scroll, scrolling is restored.
export const REJECT_COOKIES_SCRIPT = `(() => {
  const done = [];
  const containerSelector = '[id*="cookie" i],[class*="cookie" i],[id*="consent" i],[class*="consent" i],[id*="gdpr" i],[class*="gdpr" i],[aria-label*="cookie" i],[aria-label*="consent" i]';
  const visible = node => node.isConnected && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden" && getComputedStyle(node).display !== "none";
  const roots = [...document.querySelectorAll(containerSelector)].filter(visible);
  const banners = roots.filter(root => !roots.some(other => other !== root && other.contains(root)));
  const seen = window.__foxClosedBanners ??= new WeakSet();
  const attempt = (name, run) => { try { if (run()) done.push(name); } catch { /* platform not present */ } };
  attempt("onetrust", () => { if (window.OneTrust?.RejectAll && document.querySelector("#onetrust-banner-sdk")) { window.OneTrust.RejectAll(); return true; } });
  attempt("cookiebot", () => { const c = window.Cookiebot; if (c?.submitCustomConsent && c.hasResponse === false) { c.submitCustomConsent(false, false, false); return true; } });
  attempt("didomi", () => { const d = window.Didomi; if (d?.setUserDisagreeToAll && d.notice?.isVisible?.()) { d.setUserDisagreeToAll(); return true; } });
  attempt("usercentrics", () => { const u = window.UC_UI; if (u?.denyAllConsents && u.isConsentRequired?.()) { u.denyAllConsents().then(() => u.closeCMP?.()); return true; } });
  attempt("complianz", () => { if (typeof window.cmplz_deny_all === "function" && document.querySelector(".cmplz-cookiebanner:not(.cmplz-hidden)")) { window.cmplz_deny_all(); return true; } });
  if (!done.length) {
    const reject = /^(reject all( cookies)?|reject( optional| non-essential)?( cookies)?|decline( all)?( cookies)?|refuse( all)?|deny( all)?|disagree|only (necessary|essential|required)( cookies)?|(necessary|essential|required) (cookies )?only|use (only )?(necessary|essential) cookies( only)?|allow (only )?(necessary|essential)( cookies)?( only)?|continue without accepting)$/i;
    outer: for (const root of document.querySelectorAll(containerSelector)) {
      for (const button of root.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"]')) {
        const text = (button.innerText || button.value || button.textContent || "").trim().replace(/\\s+/g, " ");
        if (text.length <= 60 && reject.test(text) && button.offsetParent !== null) {
          button.click();
          done.push("button");
          break outer;
        }
      }
    }
  }
  const locked = element => getComputedStyle(element).overflow === "hidden" || getComputedStyle(element).overflowY === "hidden";
  const hiddenBanner = [...document.querySelectorAll(containerSelector)].some(element => getComputedStyle(element).display === "none" && getComputedStyle(element).position !== "static");
  if (hiddenBanner && (locked(document.documentElement) || locked(document.body))) {
    document.documentElement.style.setProperty("overflow", "auto", "important");
    document.body.style.setProperty("overflow", "auto", "important");
    done.push("unlocked-scroll");
  }
  return new Promise(resolve => setTimeout(() => {
    let closed = 0;
    if (done.some(name => name !== "unlocked-scroll")) {
      for (const banner of banners) {
        if (!seen.has(banner) && !visible(banner)) { seen.add(banner); closed++; }
      }
    }
    resolve({ closed });
  }, 250));
})()`;

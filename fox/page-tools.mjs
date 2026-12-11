// Settings and per-page configuration for preload-page-tools.cjs (fingerprint protection,
// Backspace to go back, video speed controller, scroll to top, Reddit tools).
import { createHash } from "node:crypto";

import { GEOMETRY_SOURCE } from "./video-button.mjs";
import { canTryDownload } from "./ytdlp.mjs";
import { isGrabbable } from "./media-grabber.mjs";
import { cleanUserTags, EXPANDO_SOURCE, TAG_COLORS } from "./reddit-extras.mjs";
import { JSON_VIEWER_SOURCE } from "./json-viewer.mjs";
import { FILM_SOURCE } from "./film-mode.mjs";

export const REDDIT_HOSTS = Object.freeze(["reddit.com", "www.reddit.com", "old.reddit.com", "new.reddit.com", "np.reddit.com"]);
const MAX_FILTER_ITEMS = 300;

// FOX_E2E_REDDIT_HOST: the stand-in Reddit host for tests (reddit.com itself is HTTPS-only in Chromium).
// FOX_E2E_YOUTUBE_HOST: a stand-in YouTube host for tests (youtube.com is HTTPS-only).
export const isYouTubeHost = host => /(^|\.)(youtube\.com|youtube-nocookie\.com)$/u.test(String(host ?? "").toLowerCase())
  || (Boolean(process.env.FOX_E2E_YOUTUBE_HOST) && String(host ?? "").toLowerCase() === process.env.FOX_E2E_YOUTUBE_HOST);

export const isRedditHost = host => REDDIT_HOSTS.includes(String(host ?? "").toLowerCase())
  || (Boolean(process.env.FOX_E2E_REDDIT_HOST) && String(host ?? "").toLowerCase() === process.env.FOX_E2E_REDDIT_HOST);

export function cleanRedditFilters(input) {
  const list = (value, clean) => [...new Set((Array.isArray(value) ? value : String(value ?? "").split(/[\n,]+/u))
    .map(item => clean(String(item).trim().toLowerCase())).filter(Boolean))].slice(0, MAX_FILTER_ITEMS);
  return {
    subreddits: list(input?.subreddits, item => item.replace(/^\/?r\//u, "").replace(/[^a-z0-9_]/gu, "").slice(0, 40)),
    users: list(input?.users, item => item.replace(/^\/?u(ser)?\//u, "").replace(/[^a-z0-9_-]/gu, "").slice(0, 40)),
    keywords: list(input?.keywords, item => item.slice(0, 80))
  };
}

// A per-site, per-session seed: the same site sees the same tiny changes all session, other sites
// see different ones, and the next session starts over.
export function fingerprintSeed(sessionSecret, site) {
  return createHash("sha256").update(`${sessionSecret}|${site}`).digest("hex").slice(0, 24);
}

// What one page gets. `prefs` are Squelch's UI prefs; `site` is the page's registrable domain.
export function pageToolsConfig({ url, prefs, site, blockerAllowlist = [], popupAllowlist = [], sessionSecret, redditFilters, redditTags, videoSpeeds = new Map(), testing = false }) {
  let host = "";
  try { host = new URL(url).hostname; } catch { return null; }
  const reddit = isRedditHost(host) ? {
    ...cleanRedditFilters(redditFilters),
    hidePromoted: prefs.redditHidePromoted !== false,
    neverEnding: prefs.redditNeverEnding !== false,
    keyboard: prefs.redditKeyboard !== false,
    commentNav: prefs.redditCommentNav !== false,
    expandos: prefs.redditExpandos !== false ? { source: EXPANDO_SOURCE } : false,
    userTags: prefs.redditUserTags !== false ? { tags: cleanUserTags(redditTags), colors: TAG_COLORS } : false
  } : null;
  return {
    // Turning off protections for a site (the shield) turns off fingerprint protection there too.
    fingerprint: Boolean(prefs.fingerprintProtection) && !blockerAllowlist.includes(site),
    seed: fingerprintSeed(sessionSecret, site || host),
    backspaceBack: Boolean(prefs.backspaceBack),
    videoSpeed: Boolean(prefs.videoSpeed),
    videoSpeedValue: videoSpeeds.get(site || host) ?? 1,
    scrollToTop: Boolean(prefs.scrollToTop),
    // The "Download this video" button on players: not on DRM services, and not when switched off.
    // Resume where you stopped (YouTube remembers itself); main decides per page, never for Private tabs.
    resumeVideos: prefs.resumeVideos !== false && !isYouTubeHost(host),
    videoButton: prefs.videoButton !== false && canTryDownload(url) ? { youtube: isYouTubeHost(host), geometry: GEOMETRY_SOURCE } : false,
    // The pop-up and overlay blocker; sites the user allowed pop-ups on (the Shield popover) are left alone.
    overlayBlocker: prefs.overlayBlocker !== false && !popupAllowlist.includes(site) && !blockerAllowlist.includes(site),
    // Pop-up and pop-under blocking: the page reports what the user clicks (see preload-page-tools.cjs).
    popupBlocker: prefs.popupBlocker !== false && !popupAllowlist.includes(site) && !blockerAllowlist.includes(site),
    // YouTube's video ads come from its own servers, so the blocker handles them in the page.
    ...(isYouTubeHost(host) ? { youtube: true } : {}),
    youtubeAds: prefs.contentBlocking !== false && isYouTubeHost(host) && !blockerAllowlist.includes(site),
    reddit,
    // Raw JSON responses shown as a collapsible tree (the page tools check the content type).
    jsonViewer: prefs.jsonViewer !== false ? { source: JSON_VIEWER_SOURCE } : false,
    // Finds HLS stream lists the player loads under any name (they start with #EXTM3U), for the
    // download list; never on services whose video is protected.
    mediaSniffer: isGrabbable(url),
    // Film mode (F): the video fills the whole window; its picker's source travels with the config.
    filmMode: prefs.filmMode !== false ? { source: FILM_SOURCE } : false,
    ...(testing ? { testing: true } : {})
  };
}

// An embedded frame (a player inside a page) gets only the video tools.
export function frameConfig(full) {
  if (!full) return null;
  return {
    subframe: true,
    videoSpeed: full.videoSpeed,
    videoSpeedValue: full.videoSpeedValue,
    videoButton: full.videoButton,
    resumeVideos: full.resumeVideos,
    mediaSniffer: full.mediaSniffer,
    // Film mode works for players inside cross-origin iframes too.
    filmMode: full.filmMode,
    ...(full.testing ? { testing: true } : {})
  };
}

// "Always use old Reddit": www.reddit.com pages go to old.reddit.com, except pages old Reddit
// doesn't have (media viewer, settings, chat, share links that must resolve first).
export function oldRedditUrl(input) {
  let url;
  try { url = new URL(input); } catch { return null; }
  if (!["reddit.com", "www.reddit.com", "new.reddit.com"].includes(url.hostname) || url.protocol !== "https:") return null;
  if (/^\/(media|settings|chat|mod\/|poll|appeal|answers|topics|community-points|notifications|submit\/?\?)|^\/r\/[^/]+\/s\/|^\/login|^\/account|^\/avatar/u.test(url.pathname)) return null;
  url.hostname = "old.reddit.com";
  return url.href;
}

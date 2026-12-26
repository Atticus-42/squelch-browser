const { contextBridge, ipcRenderer, webFrame } = require("electron");

// Squelch's built-in page tools, in every web page (each part only when its setting is on):
// fingerprint protection, Backspace to go back, the video speed controller, the scroll-to-top
// button, and the Reddit tools. Squelch's own pages (file://) get none of this.
const web = /^https?:$/u.test(location.protocol);
let config = null;
if (web) {
  try {
    config = ipcRenderer.sendSync("fox:page-tools:config", location.href);
  } catch {
    config = null;
  }
}
const isTop = window === window.top;

/* Stream finder: players load their HLS stream list (a text file that starts with #EXTM3U) under
   all sorts of names and types, so the network alone can't always tell it apart. A small watcher in
   the page's own world looks at text the page's player fetches and reports any stream list, so it
   joins the download list (like IDM). Only reads text the page loaded anyway, and only small ones. */
function watchPlaylists(eventName) {
  const seen = new Set();
  const report = url => {
    try {
      const absolute = new URL(String(url), location.href).href;
      if (!/^https?:/u.test(absolute) || seen.has(absolute) || seen.size >= 40) return;
      seen.add(absolute);
      window.dispatchEvent(new CustomEvent(eventName, { detail: absolute }));
    } catch { /* not an address */ }
  };
  const isPlaylist = text => typeof text === "string" && text.trimStart().startsWith("#EXTM3U");
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (...args) {
    this.addEventListener("load", () => {
      try {
        if ((this.responseType === "" || this.responseType === "text") && isPlaylist(this.responseText.slice(0, 64))) report(this.responseURL || args[1]);
      } catch { /* the page's own request */ }
    });
    return open.apply(this, args);
  };
  const original = window.fetch;
  if (typeof original !== "function") return;
  window.fetch = function (...args) {
    const pending = original.apply(this, args);
    pending.then(response => {
      try {
        const type = (response.headers.get("content-type") || "").toLowerCase();
        const length = Number(response.headers.get("content-length") || 0);
        const url = response.url || String(args[0]?.url ?? args[0]);
        const textual = type === "" || /mpegurl|^text\/plain/u.test(type) || /\.m3u8(\?|$)/iu.test(url);
        if (textual && length < 1_000_000) response.clone().text().then(text => { if (isPlaylist(text.slice(0, 64))) report(url); }, () => {});
      } catch { /* the page's own request */ }
    }, () => {});
    return pending;
  };
}
if (config?.mediaSniffer) {
  const eventName = `squelch-stream-${Math.random().toString(36).slice(2)}`;
  window.addEventListener(eventName, event => {
    if (typeof event.detail === "string") ipcRenderer.send("fox:media:found", event.detail.slice(0, 4096));
  });
  if (typeof contextBridge.executeInMainWorld === "function") contextBridge.executeInMainWorld({ func: watchPlaylists, args: [eventName] });
  else void webFrame.executeJavaScript(`(${watchPlaylists})(${JSON.stringify(eventName)})`);
}

/* Fingerprint protection, like Brave's "farbling" plus Firefox-style generalising: canvas and audio
   readouts get tiny changes that are the same all session for one site but differ between sites,
   the graphics card is reported generically, and CPU/memory are rounded. Runs in the page's own
   world before any of its scripts. */
function protectFingerprint(seedText) {
  let seed = 2166136261;
  for (let index = 0; index < seedText.length; index++) seed = Math.imul(seed ^ seedText.charCodeAt(index), 16777619) >>> 0;
  const randomFrom = start => {
    let state = start >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const nativeNames = new WeakMap();
  const originalToString = Function.prototype.toString;
  const disguise = (fake, real) => { nativeNames.set(fake, originalToString.call(real)); return fake; };
  Function.prototype.toString = disguise(function toString() {
    return nativeNames.has(this) ? nativeNames.get(this) : originalToString.call(this);
  }, originalToString);
  const wrap = (target, name, make) => {
    const real = target?.[name];
    if (typeof real !== "function") return;
    Object.defineProperty(target, name, { value: disguise(make(real), real), configurable: true, writable: true });
  };
  // A few pixels change by one step; which ones depends on the site's seed and the image size.
  const farblePixels = data => {
    const random = randomFrom(seed ^ data.length);
    const count = Math.max(1, Math.min(10, Math.floor(data.length / 4000)));
    for (let step = 0; step < count; step++) {
      const at = Math.floor(random() * (data.length / 4)) * 4 + Math.floor(random() * 3);
      data[at] = data[at] ^ 1;
    }
    return data;
  };
  const farbledCopy = canvas => {
    if (!canvas.width || !canvas.height) return null;
    const copy = document.createElement("canvas");
    copy.width = canvas.width;
    copy.height = canvas.height;
    const context = copy.getContext("2d");
    context.drawImage(canvas, 0, 0);
    const image = realGetImageData.call(context, 0, 0, copy.width, copy.height);
    farblePixels(image.data);
    context.putImageData(image, 0, 0);
    return copy;
  };
  const realGetImageData = CanvasRenderingContext2D.prototype.getImageData;
  wrap(CanvasRenderingContext2D.prototype, "getImageData", real => function getImageData(...args) {
    const image = real.apply(this, args);
    farblePixels(image.data);
    return image;
  });
  wrap(HTMLCanvasElement.prototype, "toDataURL", real => function toDataURL(...args) {
    try {
      const copy = farbledCopy(this);
      if (copy) return real.apply(copy, args);
    } catch { /* a WebGL canvas without its buffer: fall through */ }
    return real.apply(this, args);
  });
  wrap(HTMLCanvasElement.prototype, "toBlob", real => function toBlob(...args) {
    try {
      const copy = farbledCopy(this);
      if (copy) return real.apply(copy, args);
    } catch { /* fall through */ }
    return real.apply(this, args);
  });
  for (const proto of [window.WebGLRenderingContext?.prototype, window.WebGL2RenderingContext?.prototype]) {
    wrap(proto, "getParameter", real => function getParameter(name) {
      if (name === 0x9245) return "Google Inc.";
      if (name === 0x9246) return "ANGLE (Generic GPU)";
      return real.call(this, name);
    });
    wrap(proto, "readPixels", real => function readPixels(...args) {
      real.apply(this, args);
      const pixels = args[6];
      if (pixels && pixels.length) farblePixels(pixels);
    });
  }
  const audioNoise = data => {
    const random = randomFrom(seed ^ data.length);
    for (let index = 0; index < data.length; index += 97) data[index] += (random() - 0.5) * 1e-7;
    return data;
  };
  wrap(window.AudioBuffer?.prototype, "getChannelData", real => function getChannelData(...args) {
    return audioNoise(real.apply(this, args));
  });
  wrap(window.AnalyserNode?.prototype, "getFloatFrequencyData", real => function getFloatFrequencyData(array) {
    real.call(this, array);
    audioNoise(array);
  });
  const getter = (proto, name, value) => {
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    if (!descriptor?.get) return;
    Object.defineProperty(proto, name, { ...descriptor, get: disguise(function () { return value; }, descriptor.get) });
  };
  getter(Navigator.prototype, "hardwareConcurrency", Math.min(8, Math.max(4, navigator.hardwareConcurrency >= 8 ? 8 : 4)));
  getter(Navigator.prototype, "deviceMemory", 8);
}

if (config?.fingerprint) {
  try {
    if (typeof contextBridge.executeInMainWorld === "function") contextBridge.executeInMainWorld({ func: protectFingerprint, args: [config.seed] });
    else void webFrame.executeJavaScript(`(${protectFingerprint})(${JSON.stringify(config.seed)})`);
  } catch {
    // Pages with odd prototypes keep working unprotected rather than breaking.
  }
}

/* youtube-ads:start */
/* YouTube ads (uBlock Origin's method): YouTube serves ads from the same servers as videos, so
   blocking addresses can't catch them. Instead the ad entries are removed from YouTube's data before
   the page reads it — in the page's first player data, JSON.parse, fetch and XHR answers:
   - player data (/youtubei/v1/player, ytInitialPlayerResponse): the ad schedule, so no video ad starts;
   - feed, search and watch-page answers (/browse, /search, /next): ad tiles, sponsored results,
     promoted sidebar videos, the ads panel and the masthead ad, so no empty gap is left where they were.
   Self-contained: it is copied into the page's world, so it can't use anything from this file. */
function blockYouTubeAds() {
  // Player data: these keys schedule the video ads (before, during and after the video).
  const AD_KEYS = ["adPlacements", "playerAds", "adSlots", "adBreakHeartbeatParams"];
  // Feed, search and sidebar: an entry whose only renderer is one of these is an ad.
  const AD_RENDERERS = ["adSlotRenderer", "promotedSparklesWebRenderer", "promotedSparklesTextSearchRenderer", "promotedVideoRenderer",
    "compactPromotedVideoRenderer", "displayAdRenderer", "searchPyvRenderer", "inFeedAdLayoutRenderer", "bannerPromoRenderer",
    "statementBannerRenderer", "videoMastheadAdV3Renderer", "actionCompanionAdRenderer", "adsEngagementPanelContentRenderer"];
  const AD_RENDERER = new Set(AD_RENDERERS);
  // A cheap look at an answer's text before parsing it: only answers naming an ad key are rewritten.
  const AD_TEXT = new RegExp(`"(?:${["adPlacements", "playerAds", "adSlots", ...AD_RENDERERS].join("|")})"`, "u");
  // YouTube's /browse, /next and /search answers start with one of these; only those are walked.
  const FEED_ROOTS = ["contents", "onResponseReceivedActions", "onResponseReceivedCommands", "onResponseReceivedEndpoints", "continuationContents", "engagementPanels"];
  // Wrappers that hold one entry: a grid tile, a feed section, a side panel.
  const WRAPPERS = ["richItemRenderer", "richSectionRenderer", "engagementPanelSectionListRenderer"];
  const isObject = value => value !== null && typeof value === "object";
  const isAdEntry = item => {
    if (!isObject(item) || Array.isArray(item)) return false;
    const keys = Object.keys(item);
    if (keys.length !== 1) return false;
    if (AD_RENDERER.has(keys[0])) return true;
    return WRAPPERS.includes(keys[0]) && isObject(item[keys[0]]) && isAdEntry(item[keys[0]].content);
  };
  // Removes ad entries from lists, and the masthead when it is an ad; true when anything went.
  const pruneFeed = (node, depth) => {
    if (depth > 64) return false;
    let changed = false;
    if (Array.isArray(node)) {
      for (let index = node.length - 1; index >= 0; index--) {
        const item = node[index];
        if (!isObject(item)) continue;
        if (isAdEntry(item)) { node.splice(index, 1); changed = true; } else if (pruneFeed(item, depth + 1)) changed = true;
      }
      return changed;
    }
    for (const key in node) {
      const child = node[key];
      if (!isObject(child)) continue;
      if (key === "masthead" && isAdEntry(child)) { delete node[key]; changed = true; } else if (pruneFeed(child, depth + 1)) changed = true;
    }
    return changed;
  };
  const prunePlayer = value => {
    let changed = false;
    for (const key of AD_KEYS) if (key in value) { delete value[key]; changed = true; }
    return changed;
  };
  // Cleans one parsed answer in place; true when it had ads.
  const clean = (value, depth = 0) => {
    if (!isObject(value) || depth > 2) return false;
    let changed = false;
    if (Array.isArray(value)) {
      for (const item of value) if (clean(item, depth + 1)) changed = true;
      return changed;
    }
    if (prunePlayer(value)) changed = true;
    if (isObject(value.playerResponse) && prunePlayer(value.playerResponse)) changed = true;
    if (isObject(value.response) && clean(value.response, depth + 1)) changed = true;
    if (FEED_ROOTS.some(key => key in value) && pruneFeed(value, 0)) changed = true;
    return changed;
  };
  const realParse = JSON.parse;
  const realStringify = JSON.stringify;
  const cleanText = text => {
    if (typeof text !== "string" || !AD_TEXT.test(text)) return text;
    try {
      const data = realParse(text);
      return clean(data) ? realStringify(data) : text;
    } catch {
      return text;
    }
  };
  // The player reads a request's text more than once: rewrite it once per request.
  const cleanedText = new WeakMap();
  const nativeNames = new WeakMap();
  const originalToString = Function.prototype.toString;
  const looksNative = (fake, real) => {
    nativeNames.set(fake, originalToString.call(real));
    return fake;
  };
  const toString = function toString() { return nativeNames.has(this) ? nativeNames.get(this) : originalToString.call(this); };
  if (!Function.prototype.toString.__fox) {
    Function.prototype.toString = looksNative(toString, originalToString);
    Object.defineProperty(Function.prototype.toString, "__fox", { value: true });
  }
  JSON.parse = looksNative(function parse(...args) {
    const value = realParse.apply(this, args);
    clean(value);
    return value;
  }, realParse);
  const realJson = Response.prototype.json;
  Response.prototype.json = looksNative(function json() {
    return realJson.call(this).then(value => { clean(value); return value; });
  }, realJson);
  const realText = Response.prototype.text;
  Response.prototype.text = looksNative(function text() {
    return realText.call(this).then(cleanText);
  }, realText);
  for (const name of ["responseText", "response"]) {
    const descriptor = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, name);
    if (!descriptor?.get) continue;
    Object.defineProperty(XMLHttpRequest.prototype, name, {
      ...descriptor,
      get: looksNative(function () {
        const value = descriptor.get.call(this);
        if (typeof value === "string") {
          const last = cleanedText.get(this);
          if (last?.raw === value) return last.text;
          const text = cleanText(value);
          cleanedText.set(this, { raw: value, text });
          return text;
        }
        clean(value);
        return value;
      }, descriptor.get)
    });
  }
  // The watch page's first player data: `var ytInitialPlayerResponse = {…}` goes through this setter.
  for (const name of ["ytInitialPlayerResponse", "playerResponse"]) {
    let stored;
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        get: () => stored,
        set: value => { clean(value); stored = value; }
      });
    } catch { /* already defined by the page */ }
  }
}
/* youtube-ads:end */

if (config?.youtubeAds) {
  try {
    if (typeof contextBridge.executeInMainWorld === "function") contextBridge.executeInMainWorld({ func: blockYouTubeAds });
    else void webFrame.executeJavaScript(`(${blockYouTubeAds})()`);
  } catch {
    // Leave YouTube working even if the page changed shape.
  }
}

/* Helpers shared by the tools below. */
// Takes the event, not its target: for a box inside a shadow root (Reddit's and archive.org's search), the
// target a listener outside sees is the component around it, and only the event's path starts at the box.
const typing = event => {
  const target = event.composedPath?.()[0] ?? event.target;
  const element = target instanceof Element ? target : document.activeElement;
  if (!element) return false;
  if (element.isContentEditable || document.designMode === "on") return true;
  if (element.tagName === "TEXTAREA" || element.tagName === "SELECT") return true;
  if (element.tagName === "INPUT") return !["button", "checkbox", "radio", "range", "color", "file", "image", "reset", "submit"].includes(element.type);
  return false;
};
const plainKey = event => !event.ctrlKey && !event.metaKey && !event.altKey;
const whenReady = run => (document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", run, { once: true }) : run());
// In HTML fullscreen only the fullscreen element (and the top layer above it) is drawn, so an overlay
// that should stay visible there (the speed badge) is shown as a manual popover while something is
// fullscreen: the top layer works even when the fullscreen element is a <video>, which can't hold children.
const fullscreenHosts = new Set();
const syncFullscreenHosts = () => {
  for (const host of fullscreenHosts) {
    try {
      if (host.matches(":popover-open")) host.hidePopover();
      if (document.fullscreenElement) {
        host.setAttribute("popover", "manual");
        host.showPopover();
      } else host.removeAttribute("popover");
    } catch { /* leave the overlay where it is */ }
  }
};
document.addEventListener("fullscreenchange", syncFullscreenHosts, true);
const overlayHost = ({ inFullscreen = false } = {}) => {
  const host = document.createElement("fox-page-tools");
  host.style.cssText = "all: initial; position: fixed; z-index: 2147483647; inset: auto; pointer-events: none;";
  const shadow = host.attachShadow({ mode: "closed" });
  (document.documentElement ?? document).append(host);
  if (inFullscreen) {
    fullscreenHosts.add(host);
    if (document.fullscreenElement) syncFullscreenHosts();
  }
  return shadow;
};

/* sealed-videos:start */
/* Players built as web components (archive.org) keep their <video> inside a shadow root. A search of the page
   does not find it, and its events never reach a listener on the document. Each time something starts playing
   in the tab the main process says so, and this frame then looks through its open shadow roots, and listens
   in those that hold a video from then on. A closed shadow root stays out of reach. */
const videoRoots = new Set(); // only the speed keys search these again
const heardRoots = new WeakSet();
const videoListeners = [];
// A video of the page shown through a component's slot passes through both: only its own root counts.
const listenIn = (root, name, run) => root.addEventListener(name, event => {
  if (event.target instanceof HTMLVideoElement && event.target.getRootNode() === root) run(event.target);
}, true);
const onVideo = (name, run) => { videoListeners.push([name, run]); listenIn(document, name, run); };
// Players taken out of the page are let go.
const dropGoneRoots = () => { for (const root of videoRoots) if (!root.host.isConnected) videoRoots.delete(root); };
const allVideos = () => {
  dropGoneRoots();
  return [document, ...videoRoots].flatMap(root => [...root.querySelectorAll("video")]);
};
const findSealedVideos = () => {
  dropGoneRoots();
  const search = root => {
    for (const element of root.querySelectorAll("*")) if (element.shadowRoot) visit(element.shadowRoot);
  };
  const visit = root => {
    const videos = root.querySelectorAll("video");
    if (videos.length && config.videoSpeed) videoRoots.add(root);
    if (videos.length && !heardRoots.has(root)) {
      heardRoots.add(root);
      for (const [name, run] of videoListeners) listenIn(root, name, run);
      // What these videos already told before anyone listened. Only our own tools hear it, not the page.
      const tell = (name, video) => { for (const [heard, run] of videoListeners) if (heard === name) run(video); };
      for (const video of videos) {
        if (video.readyState >= 1) tell("loadedmetadata", video);
        if (!video.paused && !video.ended) tell("play", video);
      }
    }
    search(root);
  };
  search(document);
};
if (config?.resumeVideos || config?.videoSpeed) {
  // At once, and again a second later for a player that puts its video in the page only after it started.
  let again = null;
  ipcRenderer.on("fox:media:started", () => {
    if (again) return;
    findSealedVideos();
    again = setTimeout(() => { again = null; findSealedVideos(); }, 1000);
  });
}
/* sealed-videos:end */

/* When the person last pressed a key or a mouse button in this frame: tells their own pause or seek from
   one the site made. Listens before the video keys below, which keep their keys from later listeners. */
let lastInputAt = -Infinity;
if (config?.resumeVideos || config?.youtubeAds) {
  const noteInput = event => { if (event.isTrusted && (event.type !== "pointermove" || event.buttons)) lastInputAt = Date.now(); };
  for (const name of ["pointerdown", "pointerup", "pointermove", "keydown"]) window.addEventListener(name, noteInput, { capture: true, passive: true });
}

/* YouTube, second line of defence: hide ad boxes and the "ad blockers aren't allowed" popup, and if
   an ad still starts, mute it, run it to its end and press Skip. */
if (config?.youtubeAds && isTop) {
  whenReady(() => {
    const style = document.createElement("style");
    style.textContent = `#masthead-ad, ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-banner-promo-renderer,
      ytd-statement-banner-renderer, ytd-promoted-sparkles-web-renderer, ytd-promoted-video-renderer, ytd-display-ad-renderer,
      ytd-compact-promoted-video-renderer, ytd-action-companion-ad-renderer, ytd-player-legacy-desktop-watch-ads-renderer,
      #player-ads, .ytp-ad-overlay-container, .ytp-ad-image-overlay, ytd-rich-item-renderer:has(ytd-ad-slot-renderer),
      ytd-reel-video-renderer:has(ytd-ad-slot-renderer), ytm-promoted-sparkles-web-renderer, ad-slot-renderer, ytm-companion-ad-renderer,
      ytd-search-pyv-renderer, ytd-promoted-sparkles-text-search-renderer, ytd-video-masthead-ad-v3-renderer, ytd-companion-slot-renderer,
      ytd-rich-section-renderer:has(ytd-statement-banner-renderer), ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"],
      .ytp-ad-module .ytp-ad-overlay-slot,
      ytd-enforcement-message-view-model, tp-yt-paper-dialog:has(ytd-enforcement-message-view-model),
      tp-yt-iron-overlay-backdrop:has(~ tp-yt-paper-dialog ytd-enforcement-message-view-model) { display: none !important; }`;
    (document.head ?? document.documentElement).append(style);
    let mutedByFox = false;
    // YouTube plays the ad and then the film in the same video element, so the film's speed is kept
    // while an ad runs fast and put back as soon as the ad ends.
    let rateBeforeAd = null;
    // The anti-adblock popup pauses the video. It is started again once per popup, soon after it shows, and
    // never when the pause was the person's own. YouTube can leave the popup's element in the page for good
    // (hidden by the style above, which needs it there to hide the dimmed backdrop too), so finding it says
    // nothing about a later pause.
    const WARNING_MS = 10_000;
    let warned = null; // the popup being dealt with: { element, film, until, resumed }
    let pausedByPerson = false;
    document.addEventListener("pause", event => { if (event.target instanceof HTMLVideoElement) pausedByPerson = Date.now() - lastInputAt < 500; }, true);
    document.addEventListener("play", event => { if (event.target instanceof HTMLVideoElement) pausedByPerson = false; }, true);
    const resumeAfterWarning = (video, adShowing) => {
      const element = document.querySelector("ytd-enforcement-message-view-model");
      if (!element || element.closest("tp-yt-paper-dialog")?.style.display === "none") { warned = null; return; }
      const film = new URLSearchParams(location.search).get("v");
      if (warned?.element !== element || warned.film !== film) warned = { element, film, until: Date.now() + WARNING_MS, resumed: false };
      if (warned.resumed || Date.now() > warned.until || !video?.paused || adShowing || pausedByPerson) return;
      warned.resumed = true;
      void video.play().catch(() => {});
    };
    const skip = () => {
      const player = document.querySelector("#movie_player, .html5-video-player");
      const video = player?.querySelector("video");
      const adShowing = Boolean(player?.classList.contains("ad-showing") || player?.classList.contains("ad-interrupting"));
      if (adShowing && video) {
        if (!video.muted) { video.muted = true; mutedByFox = true; }
        // Until the ad's length is known it can't be run to its end: play it at top speed meanwhile.
        if (rateBeforeAd === null) rateBeforeAd = video.playbackRate;
        try { if (video.playbackRate !== 16) video.playbackRate = 16; } catch { /* the player refused */ }
        if (Number.isFinite(video.duration) && video.duration > 0 && video.currentTime < video.duration - 0.2) video.currentTime = video.duration - 0.1;
        document.querySelector(".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-slot button, .ytp-ad-skip-button-container button")?.click();
      } else if (video) {
        if (mutedByFox) { video.muted = false; mutedByFox = false; }
        if (rateBeforeAd !== null) {
          try { if (video.playbackRate === 16) video.playbackRate = rateBeforeAd; } catch { /* leave it */ }
          rateBeforeAd = null;
        }
      }
      resumeAfterWarning(video, adShowing);
    };
    new MutationObserver(skip).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["class"], childList: true });
    setInterval(skip, 1000);
  });
}

/* Backspace goes back (Shift+Backspace forward), like browsers used to — except while typing, and
   never away from a form you've started filling in (the reason Chrome and Firefox dropped it). */
// Only what the person typed or chose themselves counts, on the page where they did it: a site that
// fills in a field by itself (YouTube keeps the last search in its search box) must not stop
// Backspace, and a field typed in before the site moved to another page in place no longer counts.
let editedContent = "";
const typedFields = new Map(); // field -> the page address it was changed on
// A one-line drop-down shows its first option until told otherwise, so that counts as untouched.
const selectTouched = field => field.multiple ? [...field.options].some(option => option.selected !== option.defaultSelected)
  : field.selectedIndex !== Math.max([...field.options].findIndex(option => option.defaultSelected), field.size > 1 ? -1 : 0);
const fieldChanged = field =>
  field.type === "checkbox" || field.type === "radio" ? field.checked !== field.defaultChecked
    : field.tagName === "SELECT" ? selectTouched(field)
    : field.type === "file" ? field.files.length > 0
    : !["hidden", "button", "submit", "reset", "image", "file"].includes(field.type) && field.value !== field.defaultValue;
const formTouched = () => editedContent === location.href
  || [...typedFields].some(([field, page]) => field.isConnected && page === location.href && fieldChanged(field));
if (web && isTop) {
  const noteTyping = event => {
    if (!event.isTrusted) return;
    const target = event.target;
    if (target?.isContentEditable) editedContent = location.href;
    else if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) typedFields.set(target, location.href);
  };
  document.addEventListener("input", noteTyping, true);
  document.addEventListener("change", noteTyping, true);
  // A form that was sent is no longer half-filled.
  document.addEventListener("submit", event => {
    for (const field of typedFields.keys()) if (field.form === event.target) typedFields.delete(field);
  }, true);
}
if (web && isTop) {
  const reportSafety = token => ipcRenderer.send("fox:archive:safety", {
    ready: document.readyState !== "loading", unsavedInput: formTouched(),
    pictureInPicture: Boolean(document.pictureInPictureElement || window.documentPictureInPicture?.window)
  }, token);
  ipcRenderer.on("fox:archive:probe", (_event, token) => reportSafety(token));
  whenReady(() => reportSafety());
  document.addEventListener("input", () => reportSafety(), true);
  for (const name of ["change", "enterpictureinpicture", "leavepictureinpicture"]) document.addEventListener(name, () => reportSafety(), true);
  document.addEventListener("reset", () => setTimeout(() => reportSafety(), 0), true);
}
if (config?.backspaceBack) {
  window.addEventListener("keydown", event => {
    if (event.key !== "Backspace" || !plainKey(event) || event.defaultPrevented || typing(event)) return;
    if (formTouched()) return;
    event.preventDefault();
    ipcRenderer.send("fox:page-tools:history", event.shiftKey ? "forward" : "back");
  }, true);
}

/* Shortcuts a site may use itself, as in Chrome (Ctrl+K in GitHub or Slack, Ctrl+U in Docs): the main
   process lets these through to the page, and Squelch acts only once the page has passed on the key.
   Keep in step with pageFirstCommand in keyboard-shortcuts.mjs. */
const pageFirstCommand = event => {
  const key = String(event.key ?? "").toLowerCase();
  const primary = event.ctrlKey || event.metaKey;
  if (event.altKey) return null;
  if (primary && !event.shiftKey) {
    return { k: "command-bar", f: "find", d: "bookmark", h: "history", j: "downloads", u: "view-source", s: "save-page", p: "print", g: "find-next" }[key] ?? null;
  }
  if (primary && event.shiftKey && key === "g") return "find-previous";
  if (!primary && key === "f3") return event.shiftKey ? "find-previous" : "find-next";
  return null;
};
// Only real key presses count, so a page's script can't make Squelch print, save or bookmark. Squelch
// listens first (capture), so a page that stops the key spreading can't swallow the shortcut by accident;
// only a page that cancels the key (preventDefault, as Chrome honours) keeps it for itself.
window.addEventListener("keydown", event => {
  if (!event.isTrusted) return;
  const name = event.repeat ? null : pageFirstCommand(event);
  // Wait until every listener on the page has seen the key before deciding.
  if (name) setTimeout(() => { if (!event.defaultPrevented) ipcRenderer.send("fox:page-tools:shortcut", name); }, 0);
}, true);

/* Pop-up blocker support: Squelch decides whether a new tab or window the page asks for is something the
   user asked for, and needs to know what they really clicked. Only real clicks count (never ones a script
   makes), and what is reported is the kind of element, the link address if any, and a short button label.
   The report is synchronous so it is in before the page's own click handler can call window.open. */
/* click-catcher:start */
// The layers to switch off from a clicked element up: each must be positioned (fixed or absolute), have no
// words, no form field or media inside, and cover half of a video player (that it doesn't hold) or of the
// window. The first ancestor that fails stops the walk, so page content and the player itself are never
// touched. fox/test/click-catcher.test.mjs runs this block on its own.
function findClickCatchers(start, { window: win, measure, viewport }) {
  const doc = win.document;
  const area = rect => Math.max(0, rect.width) * Math.max(0, rect.height);
  const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const players = [...doc.querySelectorAll("video, iframe, embed, object")].slice(0, 60)
    .map(element => ({ element, rect: measure(element) })).filter(({ rect }) => rect.width >= 160 && rect.height >= 90);
  const { width, height } = viewport();
  const page = { left: 0, top: 0, right: width, bottom: height, width, height };
  const found = [];
  for (let node = start; node && node.nodeType === 1 && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
    if (node.matches("video, iframe, embed, object, input, select, textarea") || node.querySelector("video, iframe, embed, object, input, select, textarea")) break;
    if ((node.textContent ?? "").trim()) break;
    if (!["fixed", "absolute"].includes(win.getComputedStyle(node).position)) break;
    const rect = measure(node);
    const covers = target => overlap(rect, target) >= 0.5 * area(target);
    if (!players.some(player => covers(player.rect)) && !covers(page)) break;
    found.push(node);
  }
  return found;
}
/* click-catcher:end */

// Only the top-level page reports clicks, as before frames ran the page tools.
const trackClicks = isTop && (config ? config.popupBlocker === true : /^(about|blob):$/u.test(location.protocol));
if (trackClicks) {
  const BUTTONS = "button, input[type=button], input[type=reset], summary, [role=button]";
  const SUBMITS = "button:not([type]), button[type=submit], input[type=submit], input[type=image]";
  let lastSent = { key: "", at: 0 };
  const clean = (value, max) => String(value ?? "").replace(/\s+/gu, " ").trim().slice(0, max);
  const resolved = element => {
    try { return new URL(element.getAttribute("href") ?? "", document.baseURI).href; } catch { return ""; }
  };
  // Is the click on a video player: a <video> or an embedded <iframe>, or on something above one that is bare
  // (no visible words), invisible, or covers most of it? Those are what ad overlays look like. Also reports the
  // hosts of the players under the click, which are the sites a window may legitimately open.
  const area = rect => Math.max(0, rect.width) * Math.max(0, rect.height);
  const effectiveOpacity = element => {
    let opacity = 1;
    for (let node = element; node && node.nodeType === 1 && opacity > 0; node = node.parentElement) {
      try {
        const style = getComputedStyle(node);
        if (style.visibility === "hidden") return 0;
        opacity *= Number(style.opacity);
      } catch { return 1; }
    }
    return opacity;
  };
  const hostOfAddress = value => {
    try { return new URL(String(value || ""), document.baseURI).hostname.toLowerCase(); } catch { return ""; }
  };
  const playerAt = (event, subject, label) => {
    const none = { player: false, playerHosts: [] };
    try {
      const x = event.clientX;
      const y = event.clientY;
      if (!Number.isFinite(x) || !Number.isFinite(y) || (event.type === "click" && event.detail === 0)) return none;
      const hits = [];
      for (const element of [...document.querySelectorAll("video, iframe, embed, object")].slice(0, 60)) {
        const rect = element.getBoundingClientRect();
        if (rect.width >= 160 && rect.height >= 90 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom && effectiveOpacity(element) > 0) hits.push({ element, rect });
      }
      if (!hits.length) return none;
      const hosts = [...new Set(hits.flatMap(({ element }) => [element.getAttribute("src"), element.getAttribute("data"), element.currentSrc].map(hostOfAddress)).filter(Boolean))].slice(0, 4);
      const rect = subject.getBoundingClientRect();
      const over = hits.some(hit => {
        if (subject === hit.element || subject.contains(hit.element)) return true;
        const w = Math.min(rect.right, hit.rect.right) - Math.max(rect.left, hit.rect.left);
        const h = Math.min(rect.bottom, hit.rect.bottom) - Math.max(rect.top, hit.rect.top);
        return w > 0 && h > 0 && (w * h) >= 0.5 * area(hit.rect);
      });
      const bare = !label || effectiveOpacity(subject) < 0.1;
      return { player: over || bare, playerHosts: hosts };
    } catch { return none; }
  };
  const describe = event => {
    const path = (event.composedPath?.() ?? []).filter(node => node && node.nodeType === 1);
    const first = path[0] ?? (event.target?.nodeType === 1 ? event.target : null);
    if (!first) return null;
    const anchor = path.find(node => node.matches?.("a[href], area[href]"));
    const control = path.find(node => node.matches?.(BUTTONS)) ?? path.find(node => node.matches?.("input, label"));
    const subject = anchor ?? control ?? first;
    let type = "other";
    if (anchor) type = "link";
    else if (control?.matches?.(SUBMITS) && control.form) type = "submit";
    else if (control?.matches?.(BUTTONS)) type = "button";
    // The words on the clicked thing, only when short enough to be a label rather than a page of text.
    const text = clean(subject.getAttribute?.("aria-label") || subject.value || subject.getAttribute?.("title") || subject.textContent, 200);
    const label = text.length <= 60 ? text : "";
    return { type, tag: clean(subject.localName, 20), hrefs: anchor ? [resolved(anchor)] : [], label, ...playerAt(event, subject, label), node: subject };
  };
  let previous = null;
  const report = (event, kind) => {
    if (!event.isTrusted) return;
    let info = describe(event);
    // Typing is not a click: only keys that press a link or button count.
    if (!info || (kind === "key" && info.type === "other")) return;
    // A site that rewrites a link's address while it is pressed: both addresses count.
    if (previous && previous.node === info.node && Date.now() - previous.at < 2000) info.hrefs = [...new Set([...previous.hrefs, ...info.hrefs])].slice(0, 4);
    const { node, ...payload } = info;
    const key = JSON.stringify(payload);
    previous = { ...info, at: Date.now() };
    if (kind === "click" && key === lastSent.key && Date.now() - lastSent.at < 1000) return;
    lastSent = { key, at: Date.now() };
    try { ipcRenderer.send("fox:page-tools:click", payload); } catch { /* the browser went away */ }
  };
  window.addEventListener("pointerdown", event => report(event, "pointerdown"), true);
  window.addEventListener("click", event => report(event, "click"), true);
  window.addEventListener("auxclick", event => report(event, "click"), true);
  window.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") report(event, "key"); }, true);
  // Pressing Enter in a form field submits it; the form is what the user used.
  window.addEventListener("submit", event => {
    if (!event.isTrusted) return;
    const hrefs = [];
    const payload = { type: "submit", tag: "form", hrefs, label: "" };
    try { ipcRenderer.send("fox:page-tools:click", payload); } catch { /* the browser went away */ }
  }, true);
  // Squelch refused a pop-up the last click asked for. If what was pressed is a click-catcher (a wordless
  // layer over the player or the page), it stops catching clicks, so the next click reaches the player.
  // Real player controls are left alone: only layers that just tried to open a pop-up are ever touched.
  ipcRenderer.on("fox:page-tools:popup-blocked", () => {
    if (!previous?.node?.isConnected || Date.now() - previous.at > 5000) return;
    const layers = findClickCatchers(previous.node, {
      window,
      measure: element => element.getBoundingClientRect(),
      viewport: () => ({ width: window.innerWidth, height: window.innerHeight })
    });
    for (const layer of layers) layer.style.setProperty("pointer-events", "none", "important");
  });
}

/* Context menu: some sites cancel right-click to stop copying or "inspect". Shift+right-click always
   opens Squelch's menu (as in Firefox): Squelch listens first, so the page never sees that one. */
if (web) {
  window.addEventListener("contextmenu", event => {
    if (event.isTrusted && event.shiftKey) event.stopImmediatePropagation();
  }, true);
}

/* Video speed controller: A slower and D faster by 0.1, S back to 1×, G to your preferred speed (the
   last one you chose), Z/X jump 10 s, V hides the badge. The speed you choose is remembered for
   the site. */
if (config?.videoSpeed) {
  let speed = Number(config.videoSpeedValue) || 1;
  let remembered = speed !== 1 ? speed : 1.5;
  let settingRate = false;
  let badge = null;
  let badgeTimer = null;
  let hidden = false;
  const videos = allVideos;
  const current = () => videos().find(video => !video.paused) ?? videos().find(underPointer) ?? videos().find(video => video.getBoundingClientRect().width > 80) ?? videos()[0];
  const showBadge = (video, text) => {
    if (hidden || !video) return;
    if (!badge) {
      const shadow = overlayHost({ inFullscreen: true });
      badge = document.createElement("div");
      badge.style.cssText = "position: fixed; padding: 3px 8px; border-radius: 6px; background: rgba(0,0,0,.72); color: #fff; font: 600 13px/1.4 system-ui, sans-serif; transition: opacity .3s; opacity: 0;";
      shadow.append(badge);
    }
    const rect = video.getBoundingClientRect();
    badge.style.left = `${Math.max(4, rect.left + 10)}px`;
    badge.style.top = `${Math.max(4, rect.top + 10)}px`;
    badge.textContent = text;
    badge.style.opacity = "1";
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => { if (badge) badge.style.opacity = "0"; }, 1500);
  };
  const apply = next => {
    speed = Math.round(Math.min(16, Math.max(0.1, next)) * 100) / 100;
    if (speed !== 1) remembered = speed;
    settingRate = true;
    for (const video of videos()) video.playbackRate = speed;
    settingRate = false;
    showBadge(current(), `${speed.toFixed(Math.round(speed * 100) % 10 ? 2 : 1)}×`);
    ipcRenderer.send("fox:page-tools:speed", speed);
  };
  // The keys only act while a video is playing or under the mouse, so they don't clash with a
  // site's own shortcuts the rest of the time.
  let pointer = { x: -1, y: -1 };
  window.addEventListener("pointermove", event => { pointer = { x: event.clientX, y: event.clientY }; }, { passive: true, capture: true });
  const underPointer = video => {
    const rect = video.getBoundingClientRect();
    return pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom;
  };
  const inUse = () => videos().some(video => (!video.paused && !video.ended) || underPointer(video));
  window.addEventListener("keydown", event => {
    if (!plainKey(event) || event.shiftKey || typing(event)) return;
    const key = String(event.key).toLowerCase();
    if (!["d", "a", "s", "g", "z", "x", "v"].includes(key)) return;
    // A player inside a shadow root is only known once something has played: look now if no known video is in use.
    if (!event.repeat && !inUse()) findSealedVideos();
    if (!inUse()) return;
    const video = current();
    if (key === "d") apply(speed + 0.1);
    else if (key === "a") apply(speed - 0.1);
    else if (key === "s") apply(1);
    else if (key === "g") apply(speed === remembered ? 1 : remembered);
    else if (key === "z" && video) { video.currentTime = Math.max(0, video.currentTime - 10); showBadge(video, "−10 s"); }
    else if (key === "x" && video) { video.currentTime += 10; showBadge(video, "+10 s"); }
    else if (key === "v") { hidden = !hidden; if (badge) badge.style.opacity = "0"; }
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  // New videos (next episode, next Short) keep your speed; the site's own speed menu still works.
  onVideo("play", video => {
    if (speed === 1 || video.playbackRate === speed) return;
    // YouTube's own "default speed" (Settings › Built-in tools) applies until you pick one here.
    settingRate = true;
    video.playbackRate = speed;
    settingRate = false;
  });
  onVideo("ratechange", video => { if (!settingRate) speed = video.playbackRate; });
}

/* Resume where you stopped: a video of 10 minutes or more remembers its place (every 10 s while it plays,
   on pause, and when the page is left), and next time offers "Resume from 42:17 · Start over" over the
   video. A film that plays by itself from the start does not replace the saved place: that takes the person
   choosing, seeking, or watching on for some minutes. Runs in every frame, so players inside iframes work too. Main files the place under the tab's
   top page (a frame can't choose that), ignores Private tabs, and decides what is too short to keep. */
if (config?.resumeVideos) {
  const MIN_DURATION = 600;
  const SAVE_EVERY_MS = 10_000;
  const PROMPT_MS = 12_000; // then the offer shrinks to a small button
  const SETTLED_SECONDS = 300; // watched on this long without a break means they want the new place
  const SETTLED_SHARE = 0.2; // or this much of a shorter video
  const qualifies = video => video instanceof HTMLVideoElement && Number.isFinite(video.duration) && video.duration >= MIN_DURATION;
  let playing = null;
  let ticker = null;
  const chosen = new WeakSet(); // videos whose place the person picked themselves
  let ownSeekAt = -Infinity; // when the Resume or Start over button last moved a video
  let playedAt = -Infinity;
  const settled = video => {
    if (chosen.has(video)) return true;
    const at = video.currentTime;
    for (let index = 0; index < video.played.length; index++) {
      if (at < video.played.start(index) || at > video.played.end(index) + 1) continue;
      return at - video.played.start(index) >= Math.min(SETTLED_SECONDS, video.duration * SETTLED_SHARE);
    }
    return false;
  };
  const save = video => {
    if (!qualifies(video) || !(video.currentTime > 0)) return;
    ipcRenderer.send("fox:watch:save", { position: Math.floor(video.currentTime), duration: Math.floor(video.duration), settled: settled(video), playing: !video.paused && !video.ended });
  };
  const clock = seconds => {
    const total = Math.max(0, Math.floor(seconds));
    const pad = number => String(number).padStart(2, "0");
    const hours = Math.floor(total / 3600);
    return hours ? `${hours}:${pad(Math.floor(total % 3600 / 60))}:${pad(total % 60)}` : `${Math.floor(total / 60)}:${pad(total % 60)}`;
  };
  const prompted = new WeakSet();
  const offer = async video => {
    if (prompted.has(video) || !qualifies(video)) return;
    prompted.add(video);
    let saved = null;
    try { saved = await ipcRenderer.invoke("fox:watch:position", video.duration); } catch { return; }
    const position = Number(saved?.position);
    // Not when this is another video than the one saved, or the person is already past that point.
    const page = location.href.split("#")[0];
    const another = () => !video.isConnected || !(Math.abs(Number(saved.duration) - video.duration) <= 30) || location.href.split("#")[0] !== page;
    const pointless = () => another() || video.currentTime >= position - 5 || settled(video);
    if (!(position >= 30) || another()) return;
    const resumeHere = () => {
      ownSeekAt = Date.now();
      video.currentTime = Math.min(position, video.duration);
    };
    const beginAgain = () => {
      ownSeekAt = Date.now();
      chosen.add(video);
      video.currentTime = 0;
      ipcRenderer.send("fox:watch:save", { position: 0, duration: Math.floor(video.duration), startOver: true });
    };
    // Already chosen on the start page. Should the player ignore the move, the offer comes after all.
    // Start over also holds when the site has already gone to its own remembered place.
    if (saved.open === "over") return beginAgain();
    if (pointless()) return;
    if (saved.open === "resume") {
      resumeHere();
      setTimeout(() => { if (!pointless()) { prompted.delete(video); void offer(video); } }, 2000);
      return;
    }
    const host = document.createElement("squelch-resume-prompt");
    host.style.cssText = "all: initial; position: fixed; z-index: 2147483647; inset: auto; pointer-events: none;";
    const shadow = host.attachShadow({ mode: config.testing ? "open" : "closed" });
    const bar = document.createElement("div");
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "Resume this video");
    bar.style.cssText = "position: fixed; left: 0; top: 0; display: flex; align-items: center; gap: 4px; padding: 5px 8px; border-radius: 18px; background: rgba(10,24,25,.9); color: #fff; font: 600 13px/1 system-ui, 'Segoe UI', sans-serif; white-space: nowrap; box-shadow: 0 2px 10px rgba(0,0,0,.4); transition: opacity .4s; pointer-events: auto;";
    const choice = (id, text, accent) => {
      const button = document.createElement("button");
      button.type = "button";
      button.id = id;
      button.textContent = text;
      button.style.cssText = `all: initial; cursor: pointer; padding: 6px 10px; border-radius: 13px; font: inherit; color: ${accent ? "#071011" : "#fff"}; background: ${accent ? "#fed504" : "transparent"};`;
      return button;
    };
    const resume = choice("resume", `Resume from ${clock(position)}`, true);
    const dot = document.createElement("span");
    dot.textContent = "·";
    dot.style.opacity = ".6";
    const startOver = choice("start-over", "Start over", false);
    bar.append(resume, dot, startOver);
    // Screen readers announce text that appears in a status region already on the page.
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    status.style.cssText = "position: fixed; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;";
    shadow.append(bar, status);
    setTimeout(() => { status.textContent = `You stopped this video at ${clock(position)}. Resume and Start over buttons are available.`; }, 200);
    (document.documentElement ?? document).append(host);
    fullscreenHosts.add(host);
    if (document.fullscreenElement) syncFullscreenHosts();
    const place = () => {
      const rect = video.getBoundingClientRect();
      bar.style.visibility = rect.width && rect.height ? "visible" : "hidden";
      bar.style.left = `${Math.min(Math.max(8, rect.left + 14), Math.max(8, innerWidth - bar.offsetWidth - 8))}px`;
      bar.style.top = `${Math.min(Math.max(8, rect.bottom - 76), Math.max(8, innerHeight - bar.offsetHeight - 8))}px`;
    };
    place();
    const follow = setInterval(() => { if (pointless()) close(); else place(); }, 300);
    // After a while only a small button with the time stays; pointing at it or tabbing to it opens it again.
    let shrinkTimer = null;
    const resize = small => {
      dot.style.display = startOver.style.display = small ? "none" : "";
      resume.textContent = small ? `▶ ${clock(position)}` : `Resume from ${clock(position)}`;
      resume.style.padding = small ? "3px 8px" : "6px 10px";
      bar.style.padding = small ? "2px" : "5px 8px";
      bar.style.opacity = small ? ".7" : "1";
      place();
    };
    const shrinkIn = ms => {
      clearTimeout(shrinkTimer);
      shrinkTimer = setTimeout(() => { if (bar.matches(":hover") || shadow.activeElement) shrinkIn(ms); else resize(true); }, ms);
    };
    const open = () => { resize(false); shrinkIn(3000); };
    resume.setAttribute("aria-label", `Resume from ${clock(position)}`);
    bar.addEventListener("pointerenter", open);
    bar.addEventListener("focusin", open);
    shrinkIn(PROMPT_MS);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(follow);
      clearTimeout(shrinkTimer);
      video.removeEventListener("emptied", close);
      bar.style.pointerEvents = "none";
      bar.style.opacity = "0";
      setTimeout(() => { fullscreenHosts.delete(host); host.remove(); }, 450);
    };
    video.addEventListener("emptied", close); // another video in the same player gets its own offer
    // Resume does not mark the place as chosen: if the player ignores the seek, the saved place survives.
    resume.addEventListener("click", () => {
      resumeHere();
      close();
    });
    startOver.addEventListener("click", () => {
      beginAgain();
      close();
    });
  };
  // A seek right after a key or mouse press is the person's own. Not one that follows the press that
  // started playback (players often seek once then), nor the seek our own buttons make.
  onVideo("seeking", video => {
    const now = Date.now();
    if (now - lastInputAt < 1000 && playedAt < lastInputAt && now - ownSeekAt > 1500) chosen.add(video);
  });
  onVideo("play", video => {
    playedAt = Date.now();
    playing = video;
    if (!ticker) ticker = setInterval(() => { if (playing && !playing.paused) save(playing); }, SAVE_EVERY_MS);
  });
  onVideo("pause", video => {
    save(video);
    if (playing === video) { clearInterval(ticker); ticker = null; }
  });
  onVideo("ended", save);
  onVideo("loadedmetadata", offer);
  onVideo("durationchange", offer);
  onVideo("emptied", video => { prompted.delete(video); chosen.delete(video); });
  const leave = () => save(playing);
  window.addEventListener("pagehide", leave, true);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") leave(); });
  // A video that was ready before this ran.
  whenReady(() => {
    for (const video of document.getElementsByTagName("video")) {
      if (video.readyState >= 1) void offer(video);
      if (!video.paused && !video.ended) video.dispatchEvent(new Event("play"));
    }
  });
}

/* Scroll to top: a small round button once you're well down a long page. */
if (config?.scrollToTop && isTop) {
  whenReady(() => {
    const shadow = overlayHost();
    const button = document.createElement("button");
    button.type = "button";
    // Not the stock "Back to top": annoyance filter lists hide any element with that exact label (user-level CSS reaches into shadow roots), which made this button vanish a moment after the page loaded.
    button.title = "Scroll to the top of the page (Squelch)";
    button.setAttribute("aria-label", "Scroll to the top of the page (Squelch)");
    button.textContent = "↑";
    button.style.cssText = "position: fixed; right: 22px; bottom: 22px; width: 40px; height: 40px; border: 0; border-radius: 50%; background: rgba(10,24,25,.82); color: #fff; font: 700 18px/40px system-ui, sans-serif; cursor: pointer; box-shadow: 0 4px 14px rgba(0,0,0,.35); opacity: 0; transform: translateY(8px); transition: opacity .2s, transform .2s; pointer-events: none;";
    // Animated, unless the person asked for less motion (Windows "Animation effects" off): then straight there.
    button.addEventListener("click", () => window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" }));
    shadow.append(button);
    let shown = false;
    const update = () => {
      const show = window.scrollY > Math.max(800, window.innerHeight * 1.5);
      if (show === shown) return;
      shown = show;
      button.style.opacity = show ? "1" : "0";
      button.style.transform = show ? "none" : "translateY(8px)";
      button.style.pointerEvents = show ? "auto" : "none";
    };
    window.addEventListener("scroll", update, { passive: true });
    update();
  });
}

/* "Download this video": a small button at the top-right corner of a playing or visible video (at
   least 320x180), while the pointer is over it or for 3 seconds after playback starts. It lives in
   a closed shadow root on its own element beside <html>, never inside the player; only the button
   takes pointer events; its position follows scroll, resize and fullscreen changes (one update per
   frame); and it stays out of fullscreen unless the fullscreen element contains it. The placement
   maths is video-button.mjs, whose source arrives with the config (a sandboxed preload can't import). */
if (config?.videoButton) {
  whenReady(() => {
    let geometry;
    try {
      geometry = new Function(config.videoButton.geometry)();
    } catch {
      return;
    }
    const { qualifiesForButton, buttonPlacement } = geometry;
    const videos = document.getElementsByTagName("video");
    const youtube = Boolean(config.videoButton.youtube);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const SHOW_AFTER_PLAY_MS = 3000;

    const host = document.createElement("squelch-video-button");
    host.style.cssText = "all: initial; display: block; position: fixed; left: 0; top: 0; width: 0; height: 0; z-index: 2147483647; pointer-events: none;";
    const shadow = host.attachShadow({ mode: config.testing ? "open" : "closed" });
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", "Download this video with Squelch");
    button.title = "Download this video";
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("width", "16");
    icon.setAttribute("height", "16");
    icon.setAttribute("aria-hidden", "true");
    const arrow = document.createElementNS("http://www.w3.org/2000/svg", "path");
    arrow.setAttribute("d", "M12 4v10m0 0-4-4m4 4 4-4M5 19h14");
    arrow.setAttribute("fill", "none");
    arrow.setAttribute("stroke", "currentColor");
    arrow.setAttribute("stroke-width", "2.2");
    arrow.setAttribute("stroke-linecap", "round");
    arrow.setAttribute("stroke-linejoin", "round");
    icon.append(arrow);
    const label = document.createElement("span");
    label.textContent = "Download";
    button.append(icon, label);
    button.style.cssText = "all: initial; position: fixed; left: 0; top: 0; box-sizing: border-box; display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 14px 0 11px; border: 1px solid rgba(255,255,255,.28); border-radius: 17px; background: rgba(10,24,25,.82); color: #fff; font: 600 13px/1 system-ui, 'Segoe UI', sans-serif; white-space: nowrap; cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,.4); opacity: 0; visibility: hidden; pointer-events: none;";
    shadow.append(button);
    if (config.testing) host.dataset.shown = "false";

    let target = null;
    let pointer = null;
    let focused = false;
    let playUntil = 0;
    let queued = false;
    let shown = false;
    let observed = null;
    const resizeWatcher = typeof ResizeObserver === "function" ? new ResizeObserver(() => schedule()) : null;

    const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });
    // On YouTube the visible player (not just the video element) is what the person sees.
    const rectOf = video => ((youtube ? video.closest(".html5-video-player") : null) ?? video).getBoundingClientRect();
    const usable = video => !video.mediaKeys && getComputedStyle(video).visibility !== "hidden" && qualifiesForButton(rectOf(video), viewport());
    const area = video => { const rect = rectOf(video); return rect.width * rect.height; };
    const inside = (rect, point) => Boolean(point) && point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;

    function choose() {
      const found = [...videos].filter(usable);
      if (!found.length) return { video: null, hovered: false };
      const under = found.filter(video => inside(rectOf(video), pointer)).sort((a, b) => area(a) - area(b))[0];
      if (under) return { video: under, hovered: true };
      const playing = found.filter(video => !video.paused && !video.ended);
      return { video: (playing.length ? playing : found).sort((a, b) => area(b) - area(a))[0], hovered: false };
    }

    function setShown(on) {
      if (on === shown) return;
      shown = on;
      const rest = reducedMotion.matches ? "none" : "translateY(-3px)";
      button.style.opacity = on ? "1" : "0";
      button.style.transform = on ? "none" : rest;
      button.style.pointerEvents = on ? "auto" : "none";
      if (config.testing) host.dataset.shown = String(on);
    }

    // The lowest edge of the page's own small controls (buttons, links) under a box, or null. A link
    // or button as big as the player itself (a whole video card that is a link) doesn't count.
    const CONTROL = "button, a[href], [role='button'], input, select";
    function controlsUnder(box, player) {
      let lowest = null;
      for (const fx of [0.1, 0.5, 0.9]) {
        for (const fy of [0.15, 0.5, 0.85]) {
          const x = box.left + (box.right - box.left) * fx;
          const y = box.top + (box.bottom - box.top) * fy;
          for (const element of document.elementsFromPoint(x, y)) {
            if (element === host || host.contains(element)) continue;
            const control = element.closest?.(CONTROL);
            if (!control) continue;
            const rect = control.getBoundingClientRect();
            if (rect.width >= player.width * 0.5 || rect.height >= player.height * 0.5 || rect.width === 0) continue;
            lowest = Math.max(lowest ?? -Infinity, rect.bottom);
          }
        }
      }
      return lowest;
    }

    function refresh() {
      const { video, hovered } = choose();
      // The element is only added to a page that has a video worth a button.
      if (video && !host.isConnected) (document.documentElement ?? document).append(host);
      const fullscreen = document.fullscreenElement;
      const blocked = Boolean(fullscreen) && !fullscreen.contains(host);
      if (!video || blocked) {
        target = null;
        button.style.visibility = "hidden";
        setShown(false);
        return;
      }
      if (video !== observed) {
        if (observed) resizeWatcher?.unobserve(observed);
        resizeWatcher?.observe(video);
        observed = video;
      }
      target = video;
      const width = button.offsetWidth || 120;
      const height = button.offsetHeight || 34;
      const shortsTop = youtube && location.pathname.startsWith("/shorts/") ? 44 : 0;
      const place = buttonPlacement(rectOf(video), viewport(), { width, height }, 12, shortsTop);
      if (!place) {
        button.style.visibility = "hidden";
        setShown(false);
        return;
      }
      // The player's own controls in that corner stay reachable (YouTube's mini player has its
      // close button there): the button moves down below any of them it would cover.
      const player = rectOf(video);
      for (let tries = 0; tries < 3; tries++) {
        const bottom = controlsUnder({ left: place.left, top: place.top, right: place.left + width, bottom: place.top + height }, player);
        if (bottom === null || bottom + 6 + height > player.bottom - 12) break;
        place.top = Math.round(bottom + 6);
      }
      button.style.left = `${place.left}px`;
      button.style.top = `${place.top}px`;
      button.style.visibility = "visible";
      setShown(hovered || focused || Date.now() < playUntil);
    }

    function schedule() {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        refresh();
      });
    }
    const scheduleIfVideos = () => { if (videos.length || shown) schedule(); };
    const applyMotion = () => {
      button.style.transition = reducedMotion.matches ? "none" : "opacity .18s ease, transform .18s ease";
      if (!shown) button.style.transform = reducedMotion.matches ? "none" : "translateY(-3px)";
    };
    applyMotion();
    reducedMotion.addEventListener?.("change", applyMotion);

    document.addEventListener("pointermove", event => {
      pointer = { x: event.clientX, y: event.clientY };
      scheduleIfVideos();
    }, { capture: true, passive: true });
    document.addEventListener("mouseout", event => {
      if (event.relatedTarget) return;
      pointer = null;
      scheduleIfVideos();
    }, true);
    document.addEventListener("playing", event => {
      if (!(event.target instanceof HTMLVideoElement)) return;
      playUntil = Date.now() + SHOW_AFTER_PLAY_MS;
      schedule();
      setTimeout(schedule, SHOW_AFTER_PLAY_MS + 60);
    }, true);
    for (const name of ["pause", "ended", "loadedmetadata", "emptied"]) document.addEventListener(name, event => { if (event.target instanceof HTMLVideoElement) schedule(); }, true);
    window.addEventListener("scroll", scheduleIfVideos, { capture: true, passive: true });
    window.addEventListener("resize", scheduleIfVideos, { passive: true });
    document.addEventListener("fullscreenchange", schedule);
    document.addEventListener("webkitfullscreenchange", schedule);
    // Pages add videos as you browse; look again now and then, but only while the page is showing.
    setInterval(() => { if (!document.hidden) scheduleIfVideos(); }, 2000);
    schedule();

    button.addEventListener("focus", () => {
      focused = true;
      if (button.matches(":focus-visible")) button.style.outline = "2px solid #fff";
      schedule();
    });
    button.addEventListener("blur", () => {
      focused = false;
      button.style.outline = "none";
      schedule();
    });
    // Nothing the person does on the button reaches the page (it would pause the video or open links).
    for (const name of ["pointerdown", "pointerup", "mousedown", "mouseup", "dblclick", "keydown", "keyup", "touchstart"]) button.addEventListener(name, event => event.stopPropagation());
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      if (!target) return;
      playUntil = 0;
      ipcRenderer.send("fox:page-tools:video-download", String(target.currentSrc || target.src || "").slice(0, 4096));
    });
  });
}

/* film-mode:start */
/* Film mode: F (or the toolbar's film button) makes the video fill the whole window, with the page, its
   ads and Squelch's toolbar hidden; Esc or F again leaves. Every frame reports its best video (the playing
   one, else the largest visible one of at least 320x180) to the main process, which picks the frame and
   tells it to enter. That frame puts the video into the top layer as a manual popover styled to fill the
   viewport, with the native controls on. Each ancestor frame does the same for the <iframe> holding it,
   found by matching the child's postMessage against iframe.contentWindow (the token comes from the main
   process, so a page can't start this). Every attribute touched is put back exactly on leaving. The main
   process hides the toolbar, catches Esc, and leaves on navigation and tab switches (features/film-mode.mjs);
   this frame leaves by itself if the video is taken out of the page. */
if (config?.filmMode && web) {
  let film = null;
  try {
    film = new Function(config.filmMode.source)();
  } catch {
    film = null;
  }
  if (film) {
    const { pickFilmVideo, FILM_STYLE } = film;
    const validToken = value => typeof value === "string" && value.startsWith("squelch-film:") && value.length < 100;
    const videos = document.getElementsByTagName("video");
    const best = () => pickFilmVideo([...videos].map(video => ({
      video, rect: video.getBoundingClientRect(), playing: !video.paused && !video.ended,
      hidden: getComputedStyle(video).visibility === "hidden"
    })), { width: window.innerWidth, height: window.innerHeight });

    // The lifted elements (the video, or the <iframe> on the way to it) with their original attributes.
    const lifted = new Map();
    let token = null;
    let watcher = null;
    const put = (element, name, value) => (value === null ? element.removeAttribute(name) : element.setAttribute(name, value));
    const dress = element => {
      element.style.cssText = FILM_STYLE;
      lifted.get(element).wearing = element.getAttribute("style");
      if (element instanceof HTMLVideoElement && !element.controls) element.controls = true;
    };
    const restore = () => {
      watcher?.disconnect();
      watcher = null;
      token = null;
      for (const [element, original] of lifted) {
        try {
          if (element.matches(":popover-open")) element.hidePopover();
        } catch { /* already out of the top layer */ }
        put(element, "popover", original.popover);
        put(element, "style", original.style);
        if (element instanceof HTMLVideoElement) put(element, "controls", original.controls);
      }
      lifted.clear();
    };
    // Film mode broke from the page's side (the video or its frame was removed): leave it everywhere.
    const end = () => {
      const ended = token;
      restore();
      if (ended) ipcRenderer.send("fox:film:ended", ended);
    };
    const keepUp = element => {
      if (element.getAttribute("popover") !== "manual") element.setAttribute("popover", "manual");
      if (element.getAttribute("style") !== lifted.get(element).wearing) dress(element);
      if (element instanceof HTMLVideoElement && !element.controls) element.controls = true;
      if (!element.matches(":popover-open")) element.showPopover();
    };
    const start = (next, element) => {
      restore();
      try {
        lifted.set(element, { style: element.getAttribute("style"), popover: element.getAttribute("popover"), controls: element.getAttribute("controls") });
        if (element.matches(":popover-open")) element.hidePopover();
        element.setAttribute("popover", "manual");
        dress(element);
        element.showPopover();
      } catch {
        restore();
        return false;
      }
      token = next;
      // The page's player may restyle the element, drop its controls or close the popover: put ours back.
      // Removing the element (or the frame holding it) ends film mode.
      watcher = new MutationObserver(records => {
        if ([...lifted.keys()].some(item => !item.isConnected)) return end();
        for (const { target } of records) {
          if (!lifted.has(target)) continue;
          try { keepUp(target); } catch { return end(); }
        }
      });
      watcher.observe(document, { childList: true, subtree: true });
      watcher.observe(element, { attributes: true, attributeFilter: ["style", "popover", "controls"] });
      element.addEventListener("toggle", event => {
        if (token !== next || event.newState !== "closed" || !lifted.has(element)) return;
        try { keepUp(element); } catch { end(); }
      });
      if (element instanceof HTMLVideoElement) {
        try { element.focus({ preventScroll: true }); } catch { /* the frame may not take focus */ }
      }
      return true;
    };
    const entered = (next, ok) => {
      if (ok && !isTop) window.parent.postMessage({ squelchFilm: next }, "*");
      ipcRenderer.send("fox:film:entered", next, ok);
    };

    // The frame holding the video.
    ipcRenderer.on("fox:film:enter", (_event, next) => {
      if (!validToken(next)) return;
      const chosen = best();
      entered(next, Boolean(chosen) && start(next, chosen.video));
    });
    // An ancestor frame: lift the <iframe> whose window sends the token. Its message may arrive before or
    // after the main process's request, so both are kept for a moment.
    const heard = new Map();
    let awaiting = null;
    const frameOf = source => {
      const search = root => {
        for (const element of root.querySelectorAll("iframe, frame, object")) {
          try {
            if (element.contentWindow === source) return element;
          } catch { /* not a frame we can see into */ }
        }
        for (const host of root.querySelectorAll("*")) {
          const found = host.shadowRoot ? search(host.shadowRoot) : null;
          if (found) return found;
        }
        return null;
      };
      return search(document);
    };
    const liftFrame = () => {
      const next = awaiting.token;
      clearTimeout(awaiting.timer);
      awaiting = null;
      const element = frameOf(heard.get(next));
      entered(next, Boolean(element) && start(next, element));
    };
    window.addEventListener("message", event => {
      const next = event.data?.squelchFilm;
      if (!validToken(next)) return;
      // Squelch's own message: the page never sees it.
      event.stopImmediatePropagation();
      if (!event.source || event.source === window) return;
      heard.set(next, event.source);
      setTimeout(() => heard.delete(next), 5000);
      if (awaiting?.token === next) liftFrame();
    }, true);
    ipcRenderer.on("fox:film:lift", (_event, next) => {
      if (!validToken(next)) return;
      restore();
      if (awaiting) clearTimeout(awaiting.timer);
      awaiting = { token: next, timer: setTimeout(() => { if (awaiting?.token === next) { awaiting = null; entered(next, false); } }, 4000) };
      if (heard.has(next)) liftFrame();
    });
    ipcRenderer.on("fox:film:leave", (_event, ended) => {
      if (awaiting?.token === ended) {
        clearTimeout(awaiting.timer);
        awaiting = null;
      }
      if (token === ended) restore();
    });

    // F toggles film mode: a real, plain key press, not held down, not while typing. The key is taken from
    // the page only in a frame that has the film (or is showing it); the main process checks the others.
    window.addEventListener("keydown", event => {
      if (!event.isTrusted || event.repeat || !plainKey(event) || event.shiftKey || String(event.key).toLowerCase() !== "f" || typing(event)) return;
      if (token || best()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      ipcRenderer.send("fox:film:key");
    }, true);

    // Whether this frame has a film (for the toolbar button and for routing), reported only on change.
    const NOTHING = JSON.stringify({ available: false, playing: false, area: 0 });
    let reported = NOTHING;
    let queued = null;
    let watchingPage = null;
    const report = () => {
      queued = null;
      const chosen = best();
      const state = chosen ? { available: true, playing: chosen.playing, area: Math.round(chosen.rect.width * chosen.rect.height) } : JSON.parse(NOTHING);
      // Once a page has had a video, videos coming and going are noticed without a media event.
      if (videos.length && !watchingPage) {
        watchingPage = new MutationObserver(() => schedule());
        watchingPage.observe(document, { childList: true, subtree: true });
      }
      const text = JSON.stringify(state);
      if (text === reported) return;
      reported = text;
      ipcRenderer.send("fox:film:videos", state);
    };
    const schedule = () => { if (!queued) queued = setTimeout(report, 300); };
    const resizes = typeof ResizeObserver === "function" ? new ResizeObserver(() => schedule()) : null;
    const seen = new WeakSet();
    for (const name of ["loadstart", "loadedmetadata", "play", "playing", "pause", "ended", "emptied", "resize"]) {
      document.addEventListener(name, event => {
        if (!(event.target instanceof HTMLVideoElement)) return;
        if (resizes && !seen.has(event.target)) {
          seen.add(event.target);
          resizes.observe(event.target);
        }
        schedule();
      }, true);
    }
    for (const name of ["resize", "scroll"]) window.addEventListener(name, () => { if (videos.length || reported !== NOTHING) schedule(); }, { passive: true });
    whenReady(schedule);
    window.addEventListener("load", schedule);
  }
}
/* film-mode:end */

/* Pop-up and overlay blocker, like PopUpOFF: newsletter and sign-up prompts, "turn off your ad blocker" walls
   and similar overlays that cover the page get removed, and scrolling the site switched off comes back.
   Careful by design: it only acts on things that appear by themselves (within 15 s of the page loading, or
   while you scroll, never right after a click or key press), never on dialogs you opened, cookie choices,
   video players, or sign-in forms. fox/test/overlay-blocker.test.mjs runs this block against fixture pages,
   so keep it self-contained (the markers below are how the test finds it). */
/* overlay-blocker:start */
function createOverlayBlocker(win, options = {}) {
  const doc = win.document;
  const now = options.now ?? (() => Date.now());
  const trusted = options.trusted ?? (event => event.isTrusted);
  const viewport = options.viewport ?? (() => ({ width: win.innerWidth, height: win.innerHeight }));
  const measure = options.measure ?? (element => element.getBoundingClientRect());
  const onRemove = options.onRemove ?? (() => {});
  const schedule = options.schedule ?? ((run, delay) => win.setTimeout(run, delay));
  const loadWindowMs = options.loadWindowMs ?? 15_000;
  const interactionMs = options.interactionMs ?? 2_500;
  const scrollMs = options.scrollMs ?? 1_500;
  const startedAt = now();
  let lastInteraction = -Infinity;
  let lastScroll = -Infinity;
  let removedTotal = 0;
  let timer = null;
  const pending = new Set();
  const opened = new WeakSet();   // appeared right after a click or key press: the user's own
  const engaged = new WeakSet();  // the user clicked or typed inside it

  const PROMO = /subscri|newsletter|sign[\s-]?up|join (?:our|the|us)|e-?mail address|your e-?mail|ad[\s-]?block|ads? blocker|disable (?:your )?ad|turn off (?:your )?ad|white-?list|allow ads|support (?:us|our|independent)|(?:download|get) (?:our|the) app|open in (?:the )?app|free trial|exclusive offer|special offer|don'?t miss|never miss|\d+% off|push notifications|stay (?:up to date|informed)|create (?:a )?(?:free )?account|register (?:now|for free)|become a member|unlock (?:this|full|unlimited)|continue reading|premium/iu;
  const COOKIE = /cookie|consent|gdpr|ccpa|onetrust|cookiebot|didomi|trustarc|quantcast|usercentrics|sp_message|privacy (?:choices|settings|preferences)|\bcmp\b/iu;
  const VIDEO_FRAME = /youtube|vimeo|dailymotion|twitch|player|video|embed/iu;
  const SKIP_TAGS = new Set(["HTML", "BODY", "HEAD", "SCRIPT", "STYLE", "LINK", "META", "FOX-PAGE-TOOLS"]);
  const APP_ROOTS = new Set(["app", "root", "__next", "__nuxt", "___gatsby", "react-root", "main", "content", "page", "wrapper"]);

  const allowed = () => now() - startedAt <= loadWindowMs || now() - lastScroll <= scrollMs;
  const recentlyActive = () => now() - lastInteraction < interactionMs;

  const protectedNode = element => {
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      if (opened.has(node) || engaged.has(node)) return true;
    }
    return false;
  };

  const scrollLocked = () => [doc.documentElement, doc.body].some(element => {
    if (!element) return false;
    const style = win.getComputedStyle(element);
    return /^(hidden|clip)$/u.test(style.overflow) || /^(hidden|clip)$/u.test(style.overflowY) || style.position === "fixed" && element === doc.body;
  });

  function coverage(element) {
    const { width, height } = viewport();
    if (!width || !height) return 0;
    const rect = measure(element);
    const w = Math.max(0, Math.min(rect.right ?? rect.width, width) - Math.max(rect.left ?? 0, 0));
    const h = Math.max(0, Math.min(rect.bottom ?? rect.height, height) - Math.max(rect.top ?? 0, 0));
    return (w * h) / (width * height);
  }

  // Returns "promo" for an overlay to remove, "backdrop" for a bare full-screen layer (removed only
  // alongside a promo overlay), or null to leave the element alone.
  function classify(element, locked) {
    if (!element?.isConnected || SKIP_TAGS.has(element.tagName) || element.hasAttribute?.("data-fox-keep")) return null;
    if (element.tagName === "DIALOG" && !element.hasAttribute("open")) return null;
    if (doc.fullscreenElement && (element === doc.fullscreenElement || element.contains(doc.fullscreenElement) || doc.fullscreenElement.contains(element))) return null;
    if (protectedNode(element)) return null;
    const style = win.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) < 0.05) return null;
    const dialog = element.tagName === "DIALOG";
    if (!dialog && style.position !== "fixed" && style.position !== "sticky") return null;
    if (!dialog && !(Number.parseInt(style.zIndex, 10) >= 100)) return null;
    const covered = coverage(element);
    if (covered <= 0.4) return null;
    if (APP_ROOTS.has(element.id)) return null;
    const text = (element.textContent ?? "").replace(/\s+/gu, " ").trim();
    if (text.length > 2_000) return null;
    const label = `${element.id} ${typeof element.className === "string" ? element.className : ""} ${element.getAttribute?.("aria-label") ?? ""}`;
    if (COOKIE.test(label) || COOKIE.test(text.slice(0, 800))) return null;
    // Players, sign-in forms and the page's own content are never overlays.
    if (element.matches?.("video, audio, canvas, object, embed, iframe") || element.querySelector?.("video, audio, canvas, object, embed, input[type=password], main, article, [role=main]")) return null;
    for (const frame of element.querySelectorAll?.("iframe") ?? []) if (VIDEO_FRAME.test(frame.getAttribute("src") ?? "") || !frame.getAttribute("src")) return null;
    if (PROMO.test(text) || PROMO.test(label)) return "promo";
    const interactive = Boolean(element.querySelector?.("button, a[href], input, [role=button]"));
    if (locked && interactive && text.length >= 20) return "promo";
    if (!text && !interactive && covered >= 0.9 && !element.querySelector?.("img, svg, picture")) return "backdrop";
    return null;
  }

  function restoreScrolling() {
    for (const element of [doc.documentElement, doc.body]) {
      if (!element) continue;
      const style = win.getComputedStyle(element);
      if (/^(hidden|clip)$/u.test(style.overflow) || /^(hidden|clip)$/u.test(style.overflowY)) {
        element.style.setProperty("overflow", "auto", "important");
        element.style.setProperty("overflow-y", "auto", "important");
      }
      if (element === doc.body && style.position === "fixed") {
        const top = Number.parseInt(element.style.top, 10);
        element.style.setProperty("position", "static", "important");
        element.style.removeProperty("top");
        if (Number.isFinite(top) && top < 0) win.scrollTo(0, -top);
      }
      if (/blur/u.test(style.filter)) element.style.setProperty("filter", "none", "important");
    }
    for (const child of doc.body?.children ?? []) {
      if (child.hasAttribute("inert") && !protectedNode(child)) child.removeAttribute("inert");
    }
  }

  function candidates() {
    const found = new Set();
    const add = (element, depth = 0) => {
      if (!element || element.nodeType !== 1 || found.size > 600) return;
      found.add(element);
      if (depth < 3) for (const child of element.children) add(child, depth + 1);
    };
    for (const element of pending) if (element.isConnected) add(element);
    pending.clear();
    return found;
  }

  function scan(initial = false) {
    timer = null;
    if (!allowed() || recentlyActive() || !doc.body) return 0;
    if (initial) {
      for (const child of doc.body.children) pending.add(child);
      for (const element of doc.querySelectorAll('dialog[open], [role=dialog], [aria-modal=true], [class*=modal i], [class*=popup i], [class*=overlay i], [class*=subscribe i], [class*=newsletter i], [id*=modal i], [id*=popup i], [id*=overlay i]')) pending.add(element);
    }
    const locked = scrollLocked();
    const promos = [];
    const backdrops = [];
    for (const element of candidates()) {
      const kind = classify(element, locked);
      if (kind === "promo") promos.push(element);
      else if (kind === "backdrop") backdrops.push(element);
    }
    // Keep only the outermost elements, so a wrapper and its inner box count once.
    const outer = list => list.filter(element => !list.some(other => other !== element && other.contains(element)));
    const targets = outer(promos);
    if (targets.length) targets.push(...outer(backdrops).filter(element => !targets.some(other => other.contains(element))));
    let removed = 0;
    for (const element of targets) {
      try {
        if (element.tagName === "DIALOG" && typeof element.close === "function") element.close();
        element.remove();
        removed++;
      } catch { /* the page took it first */ }
    }
    if (removed) {
      removedTotal += removed;
      onRemove(removed);
    }
    if (removedTotal) restoreScrolling();
    return removed;
  }

  function soon(delay = 250) {
    if (!timer) timer = schedule(() => scan(false), delay);
  }

  const note = event => {
    if (!trusted(event)) return;
    lastInteraction = now();
    const origin = event.target;
    for (let node = origin?.nodeType === 1 ? origin : origin?.parentElement; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) engaged.add(node);
  };
  for (const type of ["pointerdown", "mousedown", "click", "keydown", "touchstart"]) doc.addEventListener(type, note, true);
  win.addEventListener("scroll", () => { lastScroll = now(); soon(400); }, { passive: true });

  const observer = new win.MutationObserver(records => {
    if (!allowed()) return;
    const mine = recentlyActive();
    for (const record of records) {
      const targets = record.type === "childList" ? [...record.addedNodes].filter(node => node.nodeType === 1) : [record.target];
      for (const element of targets) {
        // The page's own root elements are never "the user's dialog" or a candidate.
        if (element === doc.body || element === doc.documentElement) continue;
        if (mine) opened.add(element);
        else pending.add(element);
      }
    }
    if (pending.size > 800) pending.clear();
    soon();
    // A site that locks scrolling again after we lifted it gets it lifted again, during the same window.
    if (removedTotal) restoreScrolling();
  });
  const start = () => {
    observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "hidden", "open"] });
    scan(true);
    for (const delay of [1_000, 3_000, 6_000, 10_000]) schedule(() => { for (const child of doc.body?.children ?? []) pending.add(child); scan(false); }, delay);
  };
  return { start, scan, removed: () => removedTotal, stop: () => observer.disconnect() };
}
/* overlay-blocker:end */
if (config?.overlayBlocker && isTop) {
  whenReady(() => {
    createOverlayBlocker(window, {
      onRemove: count => ipcRenderer.send("fox:page-tools:overlay", count)
    }).start();
  });
}

/* Fact check, as a window on the tab: a panel at the right lists each claim with its verdict and
   sources. On articles the claims are highlighted in the text; on videos, a label pops up on the
   video when playback reaches a claim (Squelch checks the transcript just ahead of where you are). */
if (isTop && web) {
  const VERDICT_COLORS = {
    accurate: "#4ade80", "mostly accurate": "#a3e635", "missing context": "#fbbf24", misleading: "#fb923c", false: "#f87171", unverified: "#9ca3af",
    reliable: "#4ade80", "mostly reliable": "#a3e635", mixed: "#fbbf24", unreliable: "#f87171", "can't tell": "#9ca3af"
  };
  const secondsOf = at => String(at ?? "").split(":").reduce((total, part) => total * 60 + Number(part), 0);
  let panel = null;
  const claims = [];
  const shown = new Set();
  let mode = "article";
  let timeTimer = null;
  let captionTimer = null;

  const el = (tag, style = "", text = "") => {
    const node = document.createElement(tag);
    if (style) node.style.cssText = style;
    if (text) node.textContent = text;
    return node;
  };
  const chip = verdict => el("span", `display:inline-block;flex:0 0 auto;padding:2px 8px;border-radius:999px;background:${VERDICT_COLORS[verdict] ?? "#9ca3af"};color:#111;font:700 11px/1.4 system-ui,sans-serif;text-transform:capitalize;white-space:nowrap`, verdict);
  const mainVideo = () => [...document.querySelectorAll("video")].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];

  function build() {
    const host = document.createElement("fox-fact-check");
    host.style.cssText = "all: initial; position: fixed; z-index: 2147483647; top: 0; left: 0; width: 0; height: 0;";
    const shadow = host.attachShadow({ mode: config?.testing ? "open" : "closed" });
    const box = el("section", "position:fixed;top:16px;right:16px;width:360px;max-height:calc(100vh - 32px);display:flex;flex-direction:column;border-radius:14px;background:rgba(10,24,25,.96);color:#f3f4e9;box-shadow:0 12px 40px rgba(0,0,0,.45);border:1px solid rgba(255,255,255,.08);font:13px/1.5 system-ui,'Segoe UI',sans-serif;overflow:hidden");
    box.setAttribute("aria-label", "Fact check");
    const head = el("header", "display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid rgba(255,255,255,.08)");
    const title = el("strong", "flex:1;font-size:13px;letter-spacing:.02em", "✓ Fact check");
    const button = (label, tip) => {
      const node = el("button", "border:0;border-radius:7px;padding:3px 8px;background:rgba(255,255,255,.08);color:inherit;font:inherit;cursor:pointer", label);
      node.title = tip;
      return node;
    };
    const report = button("Report", "Open the full report in a new tab");
    const collapse = button("–", "Make it small");
    const close = button("×", "Close");
    head.append(title, report, collapse, close);
    const status = el("div", "display:flex;align-items:center;gap:8px;padding:8px 12px;color:#b4c8c2;font-size:12px");
    const spinner = el("span", "width:12px;height:12px;border:2px solid rgba(255,255,255,.2);border-top-color:#fed504;border-radius:50%;flex:0 0 auto");
    spinner.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }], { duration: 900, iterations: Infinity });
    const statusText = el("span", "", "Starting…");
    status.append(spinner, statusText);
    const overall = el("div", "display:none;gap:10px;align-items:flex-start;margin:4px 12px 8px;padding:10px;border-radius:10px;background:rgba(255,255,255,.05)");
    const list = el("ol", "list-style:none;margin:0;padding:4px 12px 8px;overflow-y:auto;display:flex;flex-direction:column;gap:8px");
    const foot = el("p", "margin:0;padding:8px 12px 10px;color:#a4bbb5;font-size:11px;border-top:1px solid rgba(255,255,255,.06)", "AI can make mistakes — open the sources and judge for yourself.");
    box.append(head, status, overall, list, foot);
    const pill = el("button", "position:fixed;top:16px;right:16px;display:none;border:0;border-radius:999px;padding:6px 12px;background:rgba(10,24,25,.96);color:#f3f4e9;font:600 12px system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.4);cursor:pointer", "✓ Fact check");
    const hud = el("div", "position:fixed;display:none;max-width:420px;padding:8px 10px;border-radius:10px;background:rgba(10,24,25,.92);color:#fff;font:13px/1.4 system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.45);cursor:pointer");
    shadow.append(box, pill, hud);
    (document.documentElement ?? document).append(host);
    collapse.addEventListener("click", () => { box.style.display = "none"; pill.style.display = "block"; });
    pill.addEventListener("click", () => { box.style.display = "flex"; pill.style.display = "none"; });
    close.addEventListener("click", () => {
      host.remove();
      panel = null;
      clearInterval(timeTimer);
      clearInterval(captionTimer);
      CSS.highlights?.clear?.();
      ipcRenderer.send("fox:factcheck:page", { type: "close" });
    });
    report.addEventListener("click", () => ipcRenderer.send("fox:factcheck:page", { type: "report" }));
    hud.addEventListener("click", () => { box.style.display = "flex"; pill.style.display = "none"; hud.style.display = "none"; });
    return { host, box, pill, hud, list, overall, status, spinner, statusText, title, report, pillText: count => { pill.textContent = `✓ Fact check · ${count} claim${count === 1 ? "" : "s"}`; } };
  }

  // Articles: find the quoted words in the page and highlight them in the verdict's colour.
  function highlight(claim) {
    if (!claim.quote || !window.Highlight || !CSS.highlights) return null;
    const wanted = claim.quote.replace(/\s+/gu, " ").trim().toLowerCase();
    // The start of the quote, found within one text node (quotes spanning links etc. are skipped).
    const probe = wanted.slice(0, 60);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement?.closest("script, style, fox-fact-check")) continue;
      const text = node.textContent.replace(/\s+/gu, " ").toLowerCase();
      const at = text.indexOf(probe);
      if (at < 0) continue;
      const range = document.createRange();
      const raw = node.textContent;
      // Map the position in the whitespace-collapsed text back to the node's own text.
      let index = 0;
      let collapsed = 0;
      while (index < raw.length && collapsed < at) {
        if (!(/\s/u.test(raw[index]) && /\s/u.test(raw[index + 1] ?? ""))) collapsed++;
        index++;
      }
      range.setStart(node, index);
      range.setEnd(node, Math.min(raw.length, index + wanted.length));
      const name = `fox-fact-${claim.verdict.replace(/[^a-z]/gu, "-")}`;
      const existing = CSS.highlights.get(name) ?? new Highlight();
      existing.add(range);
      CSS.highlights.set(name, existing);
      if (!document.getElementById("fox-fact-highlight-style")) {
        const style = document.createElement("style");
        style.id = "fox-fact-highlight-style";
        style.textContent = Object.entries(VERDICT_COLORS).map(([verdict, color]) =>
          `::highlight(fox-fact-${verdict.replace(/[^a-z]/gu, "-")}) { background-color: ${color}40; text-decoration: underline 2px ${color}; }`).join("\n");
        (document.head ?? document.documentElement).append(style);
      }
      return range;
    }
    return null;
  }

  function addClaim(claim) {
    claims.push(claim);
    const item = el("li", "padding:9px 10px;border-radius:10px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.06)");
    const top = el("div", "display:flex;gap:8px;align-items:flex-start");
    const text = el("span", "flex:1;font-weight:600", claim.claim);
    top.append(chip(claim.verdict), text);
    const range = mode === "article" ? highlight(claim) : null;
    if (claim.at || range) {
      const jump = el("button", "flex:0 0 auto;border:0;border-radius:999px;padding:1px 8px;background:rgba(255,255,255,.12);color:#f3f4e9;font:600 11px system-ui,sans-serif;cursor:pointer", claim.at ? `▶ ${claim.at}` : "Show");
      jump.title = claim.at ? "Play the video from here" : "Show it in the page";
      jump.addEventListener("click", () => {
        if (claim.at) {
          const video = mainVideo();
          if (video) { video.currentTime = secondsOf(claim.at); void video.play().catch(() => {}); }
        } else range?.startContainer.parentElement?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      top.append(jump);
    }
    item.append(top, el("p", "margin:6px 0 0;color:#e6ebe2", claim.explanation));
    if (claim.sources?.length) {
      const sources = el("div", "margin-top:6px;display:flex;flex-wrap:wrap;gap:4px 10px;font-size:12px");
      for (const source of claim.sources.slice(0, 4)) {
        const link = el("a", "color:#f3f4e9;text-decoration:underline", source.title);
        link.href = source.url;
        link.target = "_blank";
        link.rel = "noreferrer";
        sources.append(link);
      }
      item.append(sources);
    }
    panel.list.append(item);
    panel.pillText(claims.length);
  }

  // Videos: the label on the video when playback reaches a claim.
  function showHud(claim) {
    const video = mainVideo();
    if (!video || !panel) return;
    const rect = video.getBoundingClientRect();
    const { hud } = panel;
    hud.replaceChildren(chip(claim.verdict), el("span", "margin-left:8px", claim.claim.length > 140 ? `${claim.claim.slice(0, 140)}…` : claim.claim));
    hud.style.left = `${Math.max(8, rect.left + 16)}px`;
    hud.style.top = `${Math.max(8, rect.bottom - 90)}px`;
    hud.style.display = "block";
    hud.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 200 });
    setTimeout(() => { if (hud.firstChild && hud.lastChild?.textContent?.startsWith(claim.claim.slice(0, 20))) hud.style.display = "none"; }, 8000);
  }

  function watchVideo() {
    let lastSent = -10;
    timeTimer = setInterval(() => {
      const video = mainVideo();
      if (!video) return;
      const now = video.currentTime;
      if (Math.abs(now - lastSent) >= 5) {
        lastSent = now;
        ipcRenderer.send("fox:factcheck:page", { type: "time", t: now });
      }
      for (const claim of claims) {
        const at = secondsOf(claim.at);
        if (claim.at && !shown.has(claim) && now >= at && now - at < 3 && !video.paused) {
          shown.add(claim);
          showHud(claim);
        }
      }
    }, 500);
  }

  // Live streams without a transcript: read YouTube's on-screen captions as they appear.
  function readCaptions() {
    let buffer = [];
    let last = "";
    new MutationObserver(() => {
      const text = [...document.querySelectorAll(".ytp-caption-segment")].map(node => node.textContent).join(" ").trim();
      if (!text || text === last) return;
      const fresh = text.startsWith(last) ? text.slice(last.length).trim() : text;
      last = text;
      if (fresh) buffer.push({ t: mainVideo()?.currentTime ?? 0, text: fresh });
    }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    captionTimer = setInterval(() => {
      if (buffer.length && buffer.map(line => line.text).join(" ").length > 400) {
        ipcRenderer.send("fox:factcheck:page", { type: "captions", lines: buffer });
        buffer = [];
      }
    }, 20000);
  }

  ipcRenderer.on("fox:factcheck", (_event, message) => {
    if (message.type === "open") {
      if (panel) { panel.host.remove(); clearInterval(timeTimer); clearInterval(captionTimer); }
      claims.length = 0;
      shown.clear();
      CSS.highlights?.clear?.();
      mode = message.mode;
      panel = build();
      panel.title.textContent = mode === "video" ? "✓ Fact check · live" : "✓ Fact check";
      if (mode === "video") watchVideo();
      return;
    }
    if (!panel) return;
    if (message.type === "status") {
      panel.statusText.textContent = message.text;
      panel.spinner.style.display = message.busy === false ? "none" : "block";
    } else if (message.type === "claims") {
      for (const claim of message.claims ?? []) addClaim(claim);
    } else if (message.type === "overall" && message.overall) {
      panel.overall.replaceChildren(chip(message.overall.verdict), el("span", "", message.overall.summary));
      panel.overall.style.display = "flex";
    } else if (message.type === "captions") {
      readCaptions();
    } else if (message.type === "error") {
      panel.statusText.textContent = message.text;
      panel.spinner.style.display = "none";
    }
  });
}

/* Reddit tools (display only; nothing is posted, voted or automated). */
const reddit = config?.reddit;
if (reddit && isTop) {
  const lower = value => String(value ?? "").toLowerCase();
  const subs = new Set((reddit.subreddits ?? []).map(name => lower(name).replace(/^\/?r\//u, "")));
  const users = new Set((reddit.users ?? []).map(name => lower(name).replace(/^\/?u\//u, "")));
  const words = (reddit.keywords ?? []).map(lower).filter(Boolean);
  const onSub = () => lower(/^\/r\/([^/]+)/u.exec(location.pathname)?.[1]);
  const filtered = (sub, author, title) => {
    const cleanSub = lower(sub).replace(/^r\//u, "");
    if (cleanSub && subs.has(cleanSub) && cleanSub !== onSub()) return true;
    if (author && users.has(lower(author).replace(/^u\//u, ""))) return true;
    const text = lower(title);
    return words.some(word => text.includes(word));
  };
  const style = document.createElement("style");
  style.textContent = [
    reddit.hidePromoted ? "shreddit-ad-post, shreddit-comments-page-ad, shreddit-sidebar-ad, .promotedlink, .promoted, [data-promoted=\"true\"], xpromo-nsfw-blocking-modal, xpromo-app-selector, shreddit-experience-tree, [bundlename*=\"xpromo\"] { display: none !important; }" : "",
    ".fox-filtered { display: none !important; }",
    ".fox-selected { outline: 2px solid #1d7f86 !important; outline-offset: 2px; border-radius: 4px; }",
    ".fox-page-marker { margin: 12px 0; padding: 6px 10px; border-radius: 6px; background: rgba(29,127,134,.16); color: inherit; font: 600 12px system-ui, sans-serif; }"
  ].join("\n");
  const applyFilters = root => {
    if (!subs.size && !users.size && !words.length) return;
    for (const post of root.querySelectorAll("shreddit-post:not(.fox-seen)")) {
      post.classList.add("fox-seen");
      if (filtered(post.getAttribute("subreddit-prefixed-name"), post.getAttribute("author"), post.getAttribute("post-title"))) post.classList.add("fox-filtered");
    }
    for (const post of root.querySelectorAll(".thing.link:not(.fox-seen)")) {
      post.classList.add("fox-seen");
      if (filtered(post.dataset.subreddit, post.dataset.author, post.querySelector("a.title")?.textContent)) post.classList.add("fox-filtered");
    }
  };
  /* RES-style extras: user tags, inline media (expandos) and comment keys. Old Reddit first; new Reddit where its markup allows. */
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  style.textContent += [
    "",
    ".fox-user-tag { display: inline-block; margin: 0 4px; padding: 0 6px; border: 0; border-radius: 9px; font: 600 11px/16px system-ui, sans-serif; cursor: pointer; vertical-align: baseline; }",
    ".fox-user-tag.fox-tag-empty { padding: 0 4px; background: transparent; color: inherit; opacity: .35; font-weight: 400; }",
    ".fox-user-tag.fox-tag-empty:hover, .fox-user-tag:focus-visible { opacity: 1; outline: 1px solid currentColor; }",
    "#fox-tag-pop { position: absolute; z-index: 2147483000; width: 230px; padding: 10px; border-radius: 8px; border: 1px solid #4f6f6a; background: #fff; color: #222; box-shadow: 0 6px 22px rgba(0,0,0,.28); font: 13px system-ui, sans-serif; }",
    "#fox-tag-pop label { display: block; margin-bottom: 6px; font-weight: 600; }",
    "#fox-tag-pop input[type=text] { box-sizing: border-box; width: 100%; padding: 4px 6px; font: inherit; color: inherit; background: #fff; border: 1px solid #4f6f6a; border-radius: 4px; }",
    "#fox-tag-pop .fox-swatches { display: flex; gap: 5px; margin: 8px 0; }",
    "#fox-tag-pop .fox-swatches button { width: 20px; height: 20px; padding: 0; border-radius: 50%; border: 2px solid transparent; cursor: pointer; }",
    "#fox-tag-pop .fox-swatches button[aria-pressed=true] { border-color: #222; }",
    "#fox-tag-pop .fox-tag-actions { display: flex; gap: 6px; justify-content: flex-end; }",
    "#fox-tag-pop .fox-tag-actions button { padding: 3px 10px; font: inherit; cursor: pointer; }",
    "@media (prefers-color-scheme: dark) { #fox-tag-pop { background: #1d3b3d; color: #f3f4e9; border-color: #7f9f9a; } #fox-tag-pop input[type=text] { background: #0d2022; border-color: #7f9f9a; } #fox-tag-pop .fox-swatches button[aria-pressed=true] { border-color: #fff; } }",
    ".fox-expando-button { margin: 0 6px; padding: 0 8px; border: 1px solid #8a8a8a; border-radius: 4px; background: transparent; color: inherit; font: 12px/18px system-ui, sans-serif; cursor: pointer; }",
    ".fox-expando-button:hover { border-color: currentColor; }",
    ".fox-expando { margin: 8px 0 8px 4px; }",
    ".fox-expando img, .fox-expando video { display: block; max-width: min(100%, 900px); max-height: 80vh; border-radius: 4px; }",
    ".fox-expando iframe { display: block; width: min(100%, 720px); aspect-ratio: 16 / 9; border: 0; border-radius: 4px; }",
    ".fox-expando .fox-gallery-bar { display: flex; gap: 8px; align-items: center; margin-bottom: 6px; font: 12px system-ui, sans-serif; }",
    ".fox-expando .fox-note { font: 12px system-ui, sans-serif; opacity: .8; }"
  ].join("\n");

  // User tags.
  const startUserTags = () => {
    const config = reddit.userTags;
    if (!config) return;
    let tags = { ...(config.tags ?? {}) };
    const colors = config.colors?.length ? config.colors : ["#3e63dd"];
    const keyOf = name => lower(name).trim().replace(/^\/?u(ser)?\//u, "").replace(/[^a-z0-9_-]/gu, "").slice(0, 40);
    const markers = new Map();
    const light = hex => {
      const value = parseInt(hex.slice(1), 16);
      const [red, green, blue] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
      return red * 0.299 + green * 0.587 + blue * 0.114 > 150;
    };
    const paint = (button, user) => {
      const tag = tags[user];
      button.classList.toggle("fox-tag-empty", !tag);
      button.textContent = tag ? tag.text : "+";
      button.style.background = tag ? tag.color : "";
      button.style.color = tag ? (light(tag.color) ? "#111" : "#fff") : "";
      button.title = tag ? `Tag for u/${user}: ${tag.text} (click to change)` : `Add a tag for u/${user}`;
      button.setAttribute("aria-label", button.title);
    };
    const repaint = () => { for (const [button, user] of markers) paint(button, user); };
    let popup = null;
    const closePopup = () => { popup?.remove(); popup = null; };
    const openPopup = (button, user) => {
      closePopup();
      const current = tags[user];
      let color = current?.color ?? colors[5] ?? colors[0];
      popup = el("div");
      popup.id = "fox-tag-pop";
      popup.setAttribute("role", "dialog");
      popup.setAttribute("aria-label", `Tag for u/${user}`);
      const label = el("label", "", `Tag for u/${user}`);
      const input = el("input");
      input.type = "text";
      input.maxLength = 24;
      input.value = current?.text ?? "";
      input.setAttribute("aria-label", `Tag text for u/${user}`);
      label.append(input);
      const swatches = el("div", "fox-swatches");
      const choices = colors.map((value, index) => {
        const swatch = el("button");
        swatch.type = "button";
        swatch.style.background = value;
        swatch.setAttribute("aria-label", `Colour ${index + 1}`);
        swatch.setAttribute("aria-pressed", String(value === color));
        swatch.addEventListener("click", () => {
          color = value;
          for (const other of choices) other.setAttribute("aria-pressed", String(other === swatch));
        });
        return swatch;
      });
      swatches.append(...choices);
      const actions = el("div", "fox-tag-actions");
      const save = el("button", "fox-tag-save", "Save");
      const remove = el("button", "fox-tag-remove", "Remove");
      const cancel = el("button", "fox-tag-cancel", "Cancel");
      for (const node of [save, remove, cancel]) node.type = "button";
      const commit = async text => {
        const saved = await ipcRenderer.invoke("fox:reddit-tags:set", user, text, color).catch(() => null);
        if (saved) {
          tags = saved;
          repaint();
        }
        closePopup();
        button.focus();
      };
      save.addEventListener("click", () => void commit(input.value));
      remove.addEventListener("click", () => void commit(""));
      cancel.addEventListener("click", () => { closePopup(); button.focus(); });
      popup.addEventListener("keydown", event => {
        event.stopPropagation();
        if (event.key === "Enter") { event.preventDefault(); void commit(input.value); }
        else if (event.key === "Escape") { closePopup(); button.focus(); }
      });
      actions.append(save, remove, cancel);
      popup.append(label, swatches, actions);
      document.body.append(popup);
      const box = button.getBoundingClientRect();
      popup.style.left = `${Math.max(4, Math.min(window.scrollX + box.left, window.scrollX + document.documentElement.clientWidth - 240))}px`;
      popup.style.top = `${window.scrollY + box.bottom + 4}px`;
      input.focus();
      input.select();
    };
    const scan = () => {
      // New Reddit's author links are full addresses (https://www.reddit.com/user/name/) inside the comment's
      // header or the post's author slot; links to users in the text of a comment are left alone.
      for (const link of document.querySelectorAll("a.author:not([data-fox-tag]), shreddit-comment [slot='commentMeta'] a[href*='/user/']:not([data-fox-tag]), shreddit-post [slot='authorName'] a[href*='/user/']:not([data-fox-tag])")) {
        link.dataset.foxTag = "1";
        let path = "";
        try { path = new URL(link.getAttribute("href") ?? "", location.href).pathname; } catch { /* not an address */ }
        const fromHref = /^\/u(?:ser)?\/([^/?#]+)/u.exec(path)?.[1];
        const text = link.textContent.trim();
        if (/[[\]\s]/u.test(text) && !fromHref) continue;
        const user = keyOf(fromHref ?? text);
        if (!user) continue;
        const button = el("button", "fox-user-tag");
        button.type = "button";
        markers.set(button, user);
        paint(button, user);
        button.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
          openPopup(button, user);
        });
        // On new Reddit the link sits in a click tracker; the mark goes after the tracker, beside the name.
        (link.closest("shreddit-comment, shreddit-post") ? link.closest("faceplate-tracker") ?? link : link).after(button);
      }
    };
    scan();
    new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
    document.addEventListener("mousedown", event => { if (popup && !popup.contains(event.target) && !event.target.closest?.(".fox-user-tag")) closePopup(); }, true);
  };

  // Inline media.
  const startExpandos = oldReddit => {
    const config = reddit.expandos;
    if (!config) return;
    let helpers = null;
    try { helpers = new Function(config.source)(); } catch { helpers = null; }
    if (!helpers) return;
    const { classifyExpando, galleryImages, redditVideoSources } = helpers;
    const getJson = async path => {
      const response = await fetch(new URL(path, location.origin).href, { credentials: "same-origin", headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error(String(response.status));
      return response.json();
    };
    const note = text => el("p", "fox-note", text);
    const picture = (src, label) => {
      const image = el("img");
      image.referrerPolicy = "no-referrer";
      image.alt = label ?? "";
      image.addEventListener("error", () => image.replaceWith(note("This picture couldn't be loaded.")), { once: true });
      image.src = src;
      return image;
    };
    // v.redd.it keeps the sound in a separate file, so a hidden audio element follows the video.
    const redditVideo = async (info, permalink) => {
      let sources = { video: info.src, audio: [info.audio] };
      if (permalink) {
        try { sources = redditVideoSources(await getJson(`${permalink.replace(/\/?$/u, "/")}.json?raw_json=1`)) ?? sources; } catch { /* use the guessed address */ }
      }
      const video = el("video");
      video.controls = true;
      video.playsInline = true;
      video.preload = "metadata";
      video.src = sources.video;
      const queue = [...sources.audio];
      if (!queue.length) return video;
      const audio = new Audio();
      audio.preload = "auto";
      const nextAudio = () => { if (queue.length) audio.src = queue.shift(); };
      audio.addEventListener("error", nextAudio);
      nextAudio();
      const follow = () => { if (Math.abs(audio.currentTime - video.currentTime) > 0.35) audio.currentTime = video.currentTime; };
      video.addEventListener("play", () => { follow(); void audio.play().catch(() => {}); });
      video.addEventListener("playing", () => { follow(); void audio.play().catch(() => {}); });
      video.addEventListener("pause", () => audio.pause());
      video.addEventListener("waiting", () => audio.pause());
      video.addEventListener("seeked", follow);
      video.addEventListener("timeupdate", follow);
      video.addEventListener("ratechange", () => { audio.playbackRate = video.playbackRate; });
      video.addEventListener("volumechange", () => { audio.volume = video.volume; audio.muted = video.muted; });
      video.addEventListener("emptied", () => audio.pause());
      new MutationObserver(() => { if (!video.isConnected) { audio.pause(); audio.removeAttribute("src"); } }).observe(document.body, { childList: true, subtree: true });
      return video;
    };
    const gallery = async (id, permalink) => {
      const urls = galleryImages(await getJson(`${permalink ?? `/comments/${id}/`}.json?raw_json=1`));
      if (!urls.length) return note("This gallery couldn't be loaded.");
      const wrap = el("div");
      const bar = el("div", "fox-gallery-bar");
      const previous = el("button", "fox-expando-button", "previous");
      const next = el("button", "fox-expando-button", "next");
      const count = el("span");
      previous.type = next.type = "button";
      const view = el("div");
      let at = 0;
      const show = move => {
        at = (at + move + urls.length) % urls.length;
        count.textContent = `${at + 1} / ${urls.length}`;
        view.replaceChildren(picture(urls[at], `Picture ${at + 1}`));
      };
      previous.addEventListener("click", () => show(-1));
      next.addEventListener("click", () => show(1));
      bar.append(previous, count, next);
      wrap.append(urls.length > 1 ? bar : "", view);
      show(0);
      return wrap;
    };
    const build = async (info, permalink) => {
      if (info.kind === "image") return picture(info.src, "");
      if (info.kind === "video" && info.reddit) return redditVideo(info, permalink);
      if (info.kind === "video") {
        const video = el("video");
        video.controls = true;
        video.playsInline = true;
        video.preload = "metadata";
        video.src = info.src;
        return video;
      }
      if (info.kind === "embed") {
        const frame = el("iframe");
        frame.src = info.src;
        frame.title = "Video";
        frame.allow = "fullscreen; picture-in-picture; encrypted-media";
        frame.referrerPolicy = "strict-origin-when-cross-origin";
        frame.setAttribute("allowfullscreen", "");
        return frame;
      }
      if (info.kind === "gallery") return gallery(info.id, permalink);
      return note("Nothing to show.");
    };
    const attach = (anchor, target, permalink) => {
      const info = classifyExpando(target);
      if (!info) return;
      const button = el("button", "fox-expando-button", "expand");
      button.type = "button";
      button.setAttribute("aria-expanded", "false");
      button.title = "Show this media here";
      const box = el("div", "fox-expando");
      box.hidden = true;
      let busy = false;
      button.addEventListener("click", async event => {
        event.preventDefault();
        event.stopPropagation();
        if (busy) return;
        const open = button.getAttribute("aria-expanded") !== "true";
        if (!open) {
          box.replaceChildren();
          box.hidden = true;
          button.setAttribute("aria-expanded", "false");
          button.textContent = "expand";
          return;
        }
        busy = true;
        button.textContent = "loading…";
        try {
          box.replaceChildren(await build(info, permalink));
        } catch {
          box.replaceChildren(note("This media couldn't be loaded."));
        }
        busy = false;
        box.hidden = false;
        button.setAttribute("aria-expanded", "true");
        button.textContent = "collapse";
      });
      anchor.after(button, box);
    };
    const scan = () => {
      for (const thing of document.querySelectorAll(".thing.link:not([data-fox-expando])")) {
        thing.dataset.foxExpando = "1";
        if (thing.querySelector(".expando-button")) continue;
        const anchor = thing.querySelector("p.title") ?? thing.querySelector("a.title");
        const link = thing.dataset.url || thing.querySelector("a.title")?.href;
        if (anchor && link) attach(anchor, link, thing.dataset.permalink);
      }
      for (const post of document.querySelectorAll("shreddit-post[post-type='link']:not([data-fox-expando])")) {
        post.dataset.foxExpando = "1";
        const link = post.getAttribute("content-href");
        const holder = el("div");
        post.after(holder);
        if (link) attach(holder, link, post.getAttribute("permalink"));
      }
    };
    scan();
    new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
  };

  // Keys: J/K through posts and comments (old Reddit), ] [ between top-level comments, C to collapse.
  const startKeys = oldReddit => {
    const nav = { selected: null };
    const entries = () => (oldReddit
      ? [...document.querySelectorAll("#siteTable > .thing:not(.fox-filtered), .commentarea .comment:not(.collapsed) > .entry")]
      : [...document.querySelectorAll("shreddit-comment")]);
    const position = () => {
      const list = entries();
      let at = list.indexOf(nav.selected);
      if (at < 0 && nav.selected) at = list.filter(node => Boolean(nav.selected.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING)).length - 1;
      return at;
    };
    const mark = node => {
      if (!node) return;
      for (const old of document.querySelectorAll(".fox-selected")) old.classList.remove("fox-selected");
      nav.selected = node;
      node.classList.add("fox-selected");
      node.scrollIntoView({ block: "center", behavior: "smooth" });
    };
    const select = next => {
      const list = entries();
      if (list.length) mark(list[Math.max(0, Math.min(list.length - 1, next))]);
    };
    const commentOf = node => (oldReddit ? node?.closest(".comment") : node?.closest("shreddit-comment"));
    const topLevel = () => (oldReddit
      ? [...new Set(document.querySelectorAll(".commentarea > .sitetable > .comment, .commentarea .nestedlisting > .comment"))]
      : [...document.querySelectorAll("shreddit-comment[depth='0']")]);
    const entryOf = comment => (oldReddit ? comment?.querySelector(":scope > .entry") : comment);
    const topOf = node => {
      let comment = commentOf(node);
      if (!comment) return null;
      for (let parent = comment.parentElement && commentOf(comment.parentElement); parent; parent = comment.parentElement && commentOf(comment.parentElement)) comment = parent;
      return comment;
    };
    const toggleCollapsed = comment => {
      if (!comment) return;
      if (oldReddit) comment.querySelector(":scope > .entry a.expand")?.click();
      else if (comment.hasAttribute("collapsed")) comment.removeAttribute("collapsed");
      else comment.setAttribute("collapsed", "");
    };
    const isCollapsed = comment => (oldReddit ? comment.classList.contains("collapsed") : comment.hasAttribute("collapsed"));
    const moveTop = direction => {
      const list = topLevel();
      if (!list.length) return;
      const current = topOf(nav.selected);
      const at = current ? list.indexOf(current) : -1;
      let target;
      if (direction < 0 && current && entryOf(current) !== nav.selected) target = at;
      else target = Math.max(0, Math.min(list.length - 1, at + direction));
      mark(entryOf(list[target]));
    };
    const basicKeys = letter => {
      if (letter === "j") select(position() + 1);
      else if (letter === "k") select(position() - 1);
      else if (letter === "Enter" && nav.selected) nav.selected.querySelector("a.comments, a.bylink")?.click();
      else if (letter === "o" && nav.selected) nav.selected.querySelector("a.title")?.click();
      else if (letter === "x" && nav.selected) nav.selected.querySelector(".expando-button, .fox-expando-button")?.click();
      else return false;
      return true;
    };
    window.addEventListener("keydown", event => {
      if (!plainKey(event) || typing(event)) return;
      const handled = (reddit.keyboard && oldReddit && basicKeys(event.key)) || (reddit.commentNav && handleComments(event, event.key));
      if (handled) event.preventDefault();
    }, true);
    function handleComments(event, letter) {
      if (letter === "]") moveTop(1);
      else if (letter === "[") moveTop(-1);
      else if (letter === "c" && !event.shiftKey) toggleCollapsed(commentOf(nav.selected));
      else if (letter === "C") {
        const top = topOf(nav.selected);
        if (!top) return false;
        if (isCollapsed(top)) toggleCollapsed(top);
        else {
          toggleCollapsed(top);
          const list = topLevel();
          const after = list[list.indexOf(top) + 1];
          mark(entryOf(after ?? top));
        }
      } else return false;
      return true;
    }
  };
  const keysWanted = oldReddit => (oldReddit && reddit.keyboard) || reddit.commentNav;
  whenReady(() => {
    (document.head ?? document.documentElement).append(style);
    applyFilters(document);
    new MutationObserver(() => applyFilters(document)).observe(document.body, { childList: true, subtree: true });
    // Old Reddit's layout (old.reddit.com, or www with the old design chosen in Reddit's settings).
    const oldReddit = location.hostname === "old.reddit.com" || Boolean(document.querySelector("#header-bottom-left"));
    startUserTags();
    startExpandos(oldReddit);
    if (keysWanted(oldReddit)) startKeys(oldReddit);
    if (!oldReddit) return;

    // Old Reddit: never-ending pages, "expand all" media, and j/k keyboard navigation.
    const table = document.querySelector("#siteTable");
    if (reddit.neverEnding && table && document.querySelector(".nav-buttons .next-button a")) {
      let loading = false;
      let page = 1;
      const loadNext = async () => {
        const next = document.querySelector(".nav-buttons .next-button a");
        if (loading || !next) return;
        loading = true;
        try {
          const html = await (await fetch(next.href, { credentials: "include" })).text();
          const fresh = new DOMParser().parseFromString(html, "text/html");
          page += 1;
          const marker = document.createElement("div");
          marker.className = "fox-page-marker";
          marker.textContent = `Page ${page}`;
          table.append(marker, ...[...fresh.querySelectorAll("#siteTable > .thing")].map(node => document.importNode(node, true)));
          const buttons = fresh.querySelector(".nav-buttons");
          document.querySelector(".nav-buttons")?.replaceWith(buttons ? document.importNode(buttons, true) : document.createElement("span"));
          applyFilters(table);
        } catch {
          // Try again on the next scroll.
        } finally {
          loading = false;
        }
      };
      window.addEventListener("scroll", () => {
        if (window.innerHeight + window.scrollY > document.documentElement.scrollHeight - 1600) void loadNext();
      }, { passive: true });
    }
    // Comments page: hide all replies to skim the top-level comments (RES's "hide child comments").
    const commentArea = document.querySelector(".commentarea");
    if (commentArea) {
      const toggle = document.createElement("a");
      toggle.href = "#";
      toggle.className = "fox-hide-children";
      toggle.textContent = "hide all child comments";
      toggle.style.cssText = "display: inline-block; margin: 6px 0 10px; font-weight: bold;";
      let hiddenChildren = false;
      toggle.addEventListener("click", event => {
        event.preventDefault();
        hiddenChildren = !hiddenChildren;
        for (const child of commentArea.querySelectorAll(".sitetable.nestedlisting > .comment > .child")) child.style.display = hiddenChildren ? "none" : "";
        toggle.textContent = hiddenChildren ? "show all child comments" : "hide all child comments";
      });
      commentArea.querySelector(".panestack-title, .menuarea")?.after(toggle);
    }
    const menu = document.querySelector("#header-bottom-left .tabmenu");
    if (menu) {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = "#";
      link.textContent = "expand all media";
      let open = false;
      link.addEventListener("click", event => {
        event.preventDefault();
        open = !open;
        for (const button of document.querySelectorAll(open ? ".expando-button.collapsed, .fox-expando-button[aria-expanded='false']" : ".expando-button.expanded, .fox-expando-button[aria-expanded='true']")) button.click();
        link.textContent = open ? "collapse all media" : "expand all media";
      });
      item.append(link);
      menu.append(item);
    }
  });
}

/* JSON viewer: a raw JSON response shown as a collapsible, coloured tree with Raw and Pretty views. All local. */
if (config?.jsonViewer && isTop && /^(application|text)\/([\w.-]+\+)?json$/iu.test(document.contentType ?? "")) {
  whenReady(() => {
    let helpers = null;
    try { helpers = new Function(config.jsonViewer.source)(); } catch { helpers = null; }
    const source = document.querySelector("pre")?.textContent ?? document.body?.textContent ?? "";
    if (!helpers || !document.body) return;
    const parsed = helpers.parseJsonText(source);
    if (!parsed.ok) return;
    const { jsonSummary, jsonPath } = helpers;
    const raw = source.replace(/^﻿/u, "");
    const pretty = JSON.stringify(parsed.value, null, 2);
    const make = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const style = make("style");
    style.textContent = [
      ":root { color-scheme: light dark; --j-bg: #f5f9f5; --j-text: #0b1d1f; --j-muted: #355150; --j-key: #0d4a50; --j-string: #0f6a2e; --j-number: #0b5cad; --j-bool: #6b34c9; --j-null: #5c6f6b; --j-border: #8fa9a0; --j-hover: #dde8e2; --j-accent: #0d4a50; --j-on-accent: #ffffff; }",
      "@media (prefers-color-scheme: dark) { :root { --j-bg: #112729; --j-text: #f3f4e9; --j-muted: #a4bbb5; --j-key: #8fd6cf; --j-string: #7ee787; --j-number: #79c0ff; --j-bool: #d2a8ff; --j-null: #9fb2ad; --j-border: #34585a; --j-hover: #1d3b3d; --j-accent: #fed504; --j-on-accent: #071011; } }",
      "html, body { margin: 0; background: var(--j-bg); color: var(--j-text); }",
      "#fox-json { font: 13px/1.5 ui-monospace, Consolas, 'Cascadia Mono', monospace; padding: 0 16px 24px; }",
      "#fox-json .j-bar { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 0 -16px 12px; padding: 8px 16px; background: var(--j-bg); border-bottom: 1px solid var(--j-border); font: 13px system-ui, sans-serif; }",
      "#fox-json .j-bar button { padding: 3px 11px; border: 1px solid var(--j-border); border-radius: 6px; background: transparent; color: var(--j-text); font: inherit; cursor: pointer; }",
      "#fox-json .j-bar button:hover { border-color: var(--j-accent); }",
      "#fox-json .j-bar button[aria-pressed=true] { background: var(--j-accent); border-color: var(--j-accent); color: var(--j-on-accent); }",
      "#fox-json .j-sep { width: 1px; align-self: stretch; background: var(--j-border); margin: 0 4px; }",
      "#fox-json .j-note { color: var(--j-muted); margin-left: auto; }",
      "#fox-json pre { margin: 0; white-space: pre-wrap; word-break: break-word; }",
      "#fox-json .j-children { margin-left: 18px; padding-left: 8px; border-left: 1px dotted var(--j-border); }",
      "#fox-json .j-row { display: flex; align-items: baseline; gap: 4px; padding: 0 2px; border-radius: 4px; }",
      "#fox-json .j-row:hover { background: var(--j-hover); }",
      "#fox-json .j-toggle { width: 16px; padding: 0; border: 0; background: transparent; color: var(--j-muted); font: inherit; cursor: pointer; }",
      "#fox-json .j-spacer { display: inline-block; width: 16px; }",
      "#fox-json .j-key { color: var(--j-key); }",
      "#fox-json .j-string { color: var(--j-string); word-break: break-word; }",
      "#fox-json .j-number { color: var(--j-number); }",
      "#fox-json .j-bool { color: var(--j-bool); }",
      "#fox-json .j-null { color: var(--j-null); }",
      "#fox-json .j-summary { color: var(--j-muted); }",
      "#fox-json .j-copy { margin-left: 8px; padding: 0 6px; border: 1px solid var(--j-border); border-radius: 4px; background: transparent; color: var(--j-muted); font: 11px system-ui, sans-serif; cursor: pointer; visibility: hidden; }",
      "#fox-json .j-row:hover .j-copy, #fox-json .j-copy:focus-visible { visibility: visible; }"
    ].join("\n");
    const copy = text => ipcRenderer.send("fox:page-tools:copy", text);
    const root = make("div");
    root.id = "fox-json";
    const bar = make("div", "j-bar");
    const treeView = make("div");
    const prettyView = make("pre");
    const rawView = make("pre");
    prettyView.textContent = pretty;
    rawView.textContent = raw;
    prettyView.hidden = rawView.hidden = true;
    const modes = {};
    const show = mode => {
      for (const [name, button] of Object.entries(modes)) button.setAttribute("aria-pressed", String(name === mode));
      treeView.hidden = mode !== "tree";
      prettyView.hidden = mode !== "pretty";
      rawView.hidden = mode !== "raw";
    };
    for (const [name, label] of [["tree", "Tree"], ["pretty", "Pretty"], ["raw", "Raw"]]) {
      const button = make("button", "", label);
      button.type = "button";
      button.dataset.mode = name;
      button.addEventListener("click", () => show(name));
      modes[name] = button;
      bar.append(button);
    }
    const action = (label, run, id) => {
      const button = make("button", "", label);
      button.type = "button";
      if (id) button.id = id;
      button.addEventListener("click", run);
      return button;
    };
    const nodes = [];
    const render = (value, key, path) => {
      const container = value !== null && typeof value === "object";
      const node = make("div", "j-node");
      const row = make("div", "j-row");
      const toggle = container ? make("button", "j-toggle", "▸") : make("span", "j-spacer");
      if (container) {
        toggle.type = "button";
        toggle.setAttribute("aria-expanded", "false");
        toggle.setAttribute("aria-label", `Expand ${jsonPath(path)}`);
      }
      row.append(toggle);
      if (key !== undefined) row.append(make("span", "j-key", typeof key === "number" ? String(key) : JSON.stringify(key)), make("span", "", ":"));
      const children = make("div", "j-children");
      children.hidden = true;
      let built = false;
      const open = (wanted = true) => {
        if (!container) return;
        if (wanted && !built) {
          built = true;
          const entries = Array.isArray(value) ? value.map((item, index) => [index, item]) : Object.entries(value);
          for (const [childKey, child] of entries) {
            children.append(render(child, childKey, [...path, childKey]));
          }
        }
        children.hidden = !wanted;
        toggle.textContent = wanted ? "▾" : "▸";
        toggle.setAttribute("aria-expanded", String(wanted));
      };
      if (container) {
        const brackets = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
        row.append(make("span", "", brackets[0]), make("span", "j-summary", jsonSummary(value)), make("span", "j-closing", brackets[1]));
        toggle.addEventListener("click", () => open(children.hidden));
        node.expand = open;
      } else if (typeof value === "string") {
        row.append(make("span", "j-string", JSON.stringify(value)));
      } else {
        row.append(make("span", value === null ? "j-null" : typeof value === "boolean" ? "j-bool" : "j-number", String(value)));
      }
      const copyValue = make("button", "j-copy", "copy");
      copyValue.type = "button";
      copyValue.title = `Copy the value at ${jsonPath(path)}`;
      copyValue.addEventListener("click", () => copy(JSON.stringify(value, null, 2)));
      row.append(copyValue);
      node.append(row, children);
      nodes.push(node);
      return node;
    };
    const tree = render(parsed.value, undefined, []);
    treeView.append(tree);
    treeView.setAttribute("role", "tree");
    const everything = expanded => {
      if (expanded) {
        let left = 4000;
        const queue = [tree];
        while (queue.length && left-- > 0) {
          const node = queue.shift();
          node.expand?.(true);
          queue.push(...node.querySelectorAll(":scope > .j-children > .j-node"));
        }
      } else {
        for (const node of treeView.querySelectorAll(".j-node")) if (node !== tree) node.expand?.(false);
      }
    };
    bar.append(
      make("span", "j-sep"),
      action("Copy raw", () => copy(raw), "j-copy-raw"),
      action("Copy pretty", () => copy(pretty), "j-copy-pretty"),
      make("span", "j-sep"),
      action("Expand all", () => everything(true), "j-expand-all"),
      action("Collapse all", () => everything(false), "j-collapse-all"),
      make("span", "j-note", `${jsonSummary(parsed.value) || typeof parsed.value} · ${raw.length.toLocaleString()} characters`)
    );
    root.append(bar, treeView, prettyView, rawView);
    document.body.replaceChildren(root);
    (document.head ?? document.documentElement).append(style);
    tree.expand(true);
    show("tree");
  });
}

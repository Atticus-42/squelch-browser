"use strict";
// Squelch's YouTube extras, on watch pages (each part only when its setting in Settings > YouTube is on):
// the dislike count, wheel volume with a 300% boost, cinema mode, a loop button, the playback speed
// remembered per channel, hidden end-screen cards, a frame screenshot button, and an expand button that
// makes the player fill the page.
// Runs in the page's isolated world: it reads and changes the page's DOM and video elements only.
// The pure helpers at the top are exported so tests can load this file.

const MAX_BOOST = 3;
const VOLUME_STEP = 0.05;
const BOOST_STEP = 0.1;

// A boost is a gain from 1 (off) to 3 (300%), in hundredths.
function clampGain(value, max = MAX_BOOST) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1;
  return Math.min(max, Math.max(1, Math.round(number * 100) / 100));
}

// One wheel notch moves the volume by 5%, staying between 0 and 1.
function stepVolume(current, direction) {
  const base = Number.isFinite(Number(current)) ? Number(current) : 1;
  return Math.min(1, Math.max(0, Math.round((base + (direction < 0 ? -VOLUME_STEP : VOLUME_STEP)) * 20) / 20));
}

// "<video title> <mm-ss>.png", safe as a Windows file name.
function screenshotName(title, seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const stamp = `${String(Math.floor(total / 60)).padStart(2, "0")}-${String(total % 60).padStart(2, "0")}`;
  const clean = String(title ?? "").replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "").replace(/\s+/gu, " ").trim().replace(/[. ]+$/u, "").slice(0, 120).trim();
  return `${clean || "YouTube"} ${stamp}.png`;
}

// "/@name/videos" -> "@name"; "/channel/UC123" -> "channel/UC123". Empty when it isn't a channel link.
function channelFromHref(href) {
  try {
    const match = /^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)/u.exec(new URL(href, "https://www.youtube.com").pathname);
    return match ? decodeURIComponent(match[1]).slice(0, 100) : "";
  } catch {
    return "";
  }
}

// Only YouTube pages need the config round trip; every other site skips the synchronous IPC entirely.
// FOX_E2E_YOUTUBE_HOST: the tests' stand-in host, as in page-tools.mjs.
function isYouTubeHost(hostname) {
  const host = String(hostname ?? "");
  const standIn = typeof process === "undefined" ? "" : process.env?.FOX_E2E_YOUTUBE_HOST;
  return /(^|\.)(youtube\.com|youtube-nocookie\.com)$/iu.test(host) || (Boolean(standIn) && host === standIn);
}

if (typeof module !== "undefined") module.exports = { isYouTubeHost, clampGain, stepVolume, screenshotName, channelFromHref, MAX_BOOST };

const electron = typeof require === "function" ? require("electron") : {};
const { ipcRenderer, webFrame } = electron;
const inPage = typeof window !== "undefined" && typeof ipcRenderer?.invoke === "function" && /^https?:$/u.test(location.protocol) && window === window.top && isYouTubeHost(location.hostname);

if (inPage) {
  let flag = null;
  try {
    flag = ipcRenderer.sendSync("fox:page-tools:config", location.href)?.youtube;
  } catch {
    flag = null;
  }
  if (flag) {
    ipcRenderer.invoke("fox:youtube:config").then(config => {
      if (!config) return;
      const start = () => { try { install(config); } catch { /* leave YouTube working */ } };
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
      else start();
    }).catch(() => {});
  }
}

function install(config) {
  const SVG = "http://www.w3.org/2000/svg";
  const state = { volume: null, gain: 1, gainFor: "", ctx: null, nodes: new WeakMap(), pendingGain: null, dislike: null, fetching: "", speedKey: "", speedTimerKey: "", lastChannelSpeed: false, osdTimer: 0 };
  const speeds = new Map(Object.entries(config.channelSpeeds ?? {}));
  let quietUntil = Date.now() + 2500;
  const quiet = ms => { quietUntil = Math.max(quietUntil, Date.now() + ms); };

  const getVideo = () => document.querySelector("#movie_player video.html5-main-video, #movie_player video, video.html5-main-video, video");
  const getPlayer = () => document.querySelector("#movie_player, .html5-video-player");
  const videoId = () => new URLSearchParams(location.search).get("v") || (/^\/(?:shorts|live|embed)\/([^/?#]+)/u.exec(location.pathname)?.[1] ?? "");
  function channelKey() {
    for (const link of document.querySelectorAll("ytd-video-owner-renderer a[href], #owner a[href], #upload-info a[href], ytd-channel-name a[href]")) {
      const found = channelFromHref(link.getAttribute("href") ?? "");
      if (found) return found;
    }
    const meta = document.querySelector('meta[itemprop="channelId"]')?.getAttribute("content");
    return meta ? `channel/${meta}`.slice(0, 100) : "";
  }

  /* Styles: through the frame, so the page's content security policy can't block them. */
  const css = [
    // Sized like YouTube's own control buttons: a 24px icon centred in the button, so the row lines up.
    ".squelch-yt-btn{opacity:.9;cursor:pointer;display:inline-flex!important;align-items:center;justify-content:center;padding:0!important}.squelch-yt-btn:hover{opacity:1}",
    ".squelch-yt-btn svg{width:24px!important;height:24px!important;flex:none;fill:none;stroke:#fff;stroke-width:2.8;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}",
    '.squelch-yt-btn[aria-pressed="true"] svg{stroke:#ff9a4d}',
    ".squelch-dislike-count{margin-left:6px;font:inherit}",
    // Expand: a wide player with the page still below it (not fullscreen). On YouTube it is theater
    // mode made as tall as the window under YouTube's top bar; the title, comments and
    // recommendations stay underneath and the page scrolls as usual.
    "html.squelch-yt-expanded ytd-watch-flexy #full-bleed-container{height:calc(100vh - var(--ytd-masthead-height,56px))!important;max-height:none!important;min-height:0!important}",
    // Elsewhere (no theater mode to use) the player itself becomes as wide and as tall as the window, in the page.
    ".squelch-yt-expanded-player{width:100%!important;height:100vh!important;max-width:none!important;max-height:none!important}",
    ".squelch-yt-expanded-player .html5-video-container{width:100%!important;height:100%!important}",
    ".squelch-yt-expanded-player video{width:100%!important;height:100%!important;left:0!important;top:0!important;object-fit:contain!important}",
    "html.squelch-yt-expanded .squelch-yt-dim{display:none!important}",
    ".squelch-yt-osd{position:absolute;top:14%;left:50%;transform:translateX(-50%);z-index:60;display:flex;gap:10px;align-items:center;padding:8px 14px;border-radius:10px;background:rgba(20,14,10,.82);color:#fff;font:500 15px Roboto,Arial,sans-serif;opacity:0;pointer-events:none;transition:opacity .15s}",
    ".squelch-yt-osd.squelch-show{opacity:1;pointer-events:auto}.squelch-yt-osd input{width:120px;accent-color:#ff9a4d}"
  ];
  if (config.hideEndCards) css.push(".ytp-ce-element,.ytp-ce-covering-overlay,.ytp-cards-teaser,.ytp-cards-button,.ytp-endscreen-content,.html5-endscreen,.annotation,.video-annotations,.iv-drawer,.iv-branding{display:none!important}");
  try { webFrame?.insertCSS(css.join("\n")); } catch { /* optional */ }

  /* Player buttons */
  function icon(parts) {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 36 36");
    svg.setAttribute("aria-hidden", "true");
    for (const [tag, attrs] of parts) {
      const node = document.createElementNS(SVG, tag);
      for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
      svg.append(node);
    }
    return svg;
  }
  const buttons = [];
  if (config.loop) buttons.push({ id: "loop", label: "Loop video", toggle: true, run: () => { const video = getVideo(); if (video) video.loop = !video.loop; }, icon: () => icon([["path", { d: "M10 17v-2a3 3 0 0 1 3-3h13M23 9l3 3-3 3M26 19v2a3 3 0 0 1-3 3H10M13 27l-3-3 3-3" }]]), pressed: () => Boolean(getVideo()?.loop) });
  if (config.cinema) buttons.push({ id: "cinema", label: "Cinema mode", toggle: true, run: () => setCinema(!cinema.on), icon: () => icon([["path", { d: "M6 10h24v16H6zM11 15h14v6H11z" }]]), pressed: () => cinema.on });
  if (config.expand) buttons.push({ id: "expand", label: "Expand video", toggle: true, run: () => setExpand(!expand.on), icon: () => icon([["path", { d: "M8 14v-6h6M22 8h6v6M28 22v6h-6M14 28H8v-6" }]]), pressed: () => expand.on });
  if (config.screenshot) buttons.push({ id: "screenshot", label: "Save frame as PNG", run: () => { void screenshot(); }, icon: () => icon([["path", { d: "M8 13h4l2-3h8l2 3h4v12H8z" }], ["circle", { cx: "18", cy: "19", r: "4" }]]) });

  function ensureButtons() {
    const bar = document.querySelector(".ytp-right-controls");
    if (!bar) return;
    for (const def of [...buttons].reverse()) {
      let button = bar.querySelector(`[data-squelch-yt="${def.id}"]`);
      if (!button) {
        button = document.createElement("button");
        button.type = "button";
        button.className = "ytp-button squelch-yt-btn";
        button.dataset.squelchYt = def.id;
        button.setAttribute("aria-label", def.label);
        button.title = def.label;
        button.append(def.icon());
        button.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); def.run(); sync(); });
        bar.insertBefore(button, bar.firstChild);
      }
      if (def.toggle) {
        const pressed = String(Boolean(def.pressed()));
        if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
      }
    }
  }

  /* Dislike count */
  function ensureDislike() {
    const id = videoId();
    for (const stale of document.querySelectorAll(".squelch-dislike-count")) if (!state.dislike || state.dislike.videoId !== id || !state.dislike.text) stale.remove();
    if (!config.dislikes || !id) return;
    if (state.dislike?.videoId === id) {
      if (!state.dislike.text) return;
      // YouTube keeps more than one dislike button in the page; use the one on screen.
      const buttons = [...document.querySelectorAll("dislike-button-view-model button, #segmented-dislike-button button, #dislike-button button")];
      const button = buttons.find(item => item.offsetParent !== null && item.getClientRects().length) ?? buttons[0];
      if (!button) return;
      for (const other of document.querySelectorAll(".squelch-dislike-count")) if (!button.contains(other)) other.remove();
      // The dislike button is icon-only with a fixed width, which would hide the count: give it
      // YouTube's own "icon with text" shape, as the like button has.
      if (button.classList.contains("yt-spec-button-shape-next--icon-button")) {
        button.classList.remove("yt-spec-button-shape-next--icon-button");
        button.classList.add("yt-spec-button-shape-next--icon-leading");
      }
      let label = button.querySelector(".squelch-dislike-count");
      if (!label) {
        label = document.createElement("span");
        label.className = "squelch-dislike-count yt-spec-button-shape-next__button-text-content";
        button.append(label);
      }
      if (label.textContent !== state.dislike.text) label.textContent = state.dislike.text;
      return;
    }
    if (state.fetching === id) return;
    state.fetching = id;
    ipcRenderer.invoke("fox:youtube:dislikes", id).then(result => {
      state.dislike = { videoId: id, text: typeof result?.text === "string" ? result.text.slice(0, 12) : "" };
      state.fetching = "";
      sync();
    }).catch(() => { state.dislike = { videoId: id, text: "" }; state.fetching = ""; });
  }

  /* Volume: wheel over the player, boost with Shift+wheel or the overlay's slider */
  function osd() {
    const host = getPlayer();
    if (!host) return null;
    let box = host.querySelector(".squelch-yt-osd");
    if (!box) {
      box = document.createElement("div");
      box.className = "squelch-yt-osd";
      const text = document.createElement("span");
      text.className = "squelch-yt-osd-text";
      // The slider is the player's volume, 0-100%, so 100% fills it like YouTube's own. Boost past
      // 100% is Shift+wheel, and shows in the label.
      const slider = document.createElement("input");
      slider.type = "range";
      slider.min = "0";
      slider.max = "100";
      slider.step = "5";
      slider.value = "100";
      slider.setAttribute("aria-label", "Volume");
      slider.title = "Volume — Shift+scroll over the video boosts past 100%";
      slider.addEventListener("input", () => {
        const video = getVideo();
        if (!video) return;
        const value = Number(slider.value);
        // Turning the volume down below full ends any boost.
        if (value < 100 && state.gain > 1) setBoost(1);
        void setPlayerVolume(video, value).then(() => showOsd());
      });
      for (const type of ["click", "dblclick", "mousedown", "pointerdown", "keydown", "keyup", "contextmenu", "wheel"]) box.addEventListener(type, event => event.stopPropagation());
      box.append(text, slider);
      host.append(box);
    }
    return box;
  }
  function showOsd(message) {
    const box = osd();
    const video = getVideo();
    if (!box || !video) return;
    const draw = volume => {
      box.querySelector(".squelch-yt-osd-text").textContent = message ?? (state.gain > 1 ? `Volume ${volume}% · Boost ${Math.round(state.gain * 100)}%` : `Volume ${volume}%`);
      const slider = box.querySelector("input");
      if (!slider.matches(":active")) slider.value = String(volume);
    };
    draw(state.volume ?? Math.round(video.volume * 100));
    // The level may have been changed with YouTube's own slider since: read it from the player.
    void readPlayerVolume().then(level => {
      if (typeof level !== "number" || level === state.volume) return;
      state.volume = level;
      draw(level);
    });
    box.classList.add("squelch-show");
    clearTimeout(state.osdTimer);
    state.osdTimer = setTimeout(() => {
      if (box.matches(":hover") || box.contains(document.activeElement)) { showOsd(); return; }
      box.classList.remove("squelch-show");
    }, 1600);
  }
  // The audio graph is only built after a click or key press, because a browser keeps an audio
  // context silent until then (and routing the video into a silent context would mute it).
  function ensureAudio(video) {
    let entry = state.nodes.get(video);
    if (entry) return entry;
    if (!navigator.userActivation?.hasBeenActive) return null;
    try {
      state.ctx ??= new AudioContext();
      const source = state.ctx.createMediaElementSource(video);
      const gain = state.ctx.createGain();
      source.connect(gain);
      gain.connect(state.ctx.destination);
      entry = gain;
      state.nodes.set(video, gain);
      if (state.ctx.state === "suspended") void state.ctx.resume();
    } catch {
      return null;
    }
    return entry;
  }
  function setBoost(value) {
    const gain = clampGain(value);
    state.gain = gain;
    state.gainFor = videoId();
    const video = getVideo();
    if (!video) return;
    if (gain <= 1 && !state.nodes.has(video)) { state.pendingGain = null; return; }
    const node = ensureAudio(video);
    if (!node) {
      state.pendingGain = gain;
      showOsd("Press a key or click the page once, then boost works");
      return;
    }
    state.pendingGain = null;
    node.gain.value = gain;
    if (state.ctx?.state === "suspended") void state.ctx.resume();
  }
  function resetBoost() {
    state.gain = 1;
    state.gainFor = videoId();
    state.pendingGain = null;
    const video = getVideo();
    const node = video && state.nodes.get(video);
    if (node) node.gain.value = 1;
  }
  // YouTube's player keeps its own volume level: it draws its volume slider from it, remembers it
  // for the next video, and scales the video element's volume for loudness. So the level is changed
  // through the player's own API, which lives in the page's world, not by setting the video's volume
  // (that would leave the slider where it was and be undone by the player). Without the API, as on
  // an embedded or stand-in player, the video's volume is set directly.
  const PLAYER_VOLUME = direction => `(() => {
    const player = document.getElementById("movie_player");
    if (!player || typeof player.getVolume !== "function" || typeof player.setVolume !== "function") return null;
    const muted = typeof player.isMuted === "function" && player.isMuted();
    if (muted && ${direction} > 0 && typeof player.unMute === "function") player.unMute();
    const level = Math.min(100, Math.max(0, Math.round((Number(player.getVolume()) || 0) / 5) * 5 + ${direction} * 5));
    player.setVolume(level);
    return level;
  })()`;
  async function stepPlayerVolume(video, direction) {
    let level = null;
    try { level = await webFrame?.executeJavaScript(PLAYER_VOLUME(direction)); } catch { level = null; }
    if (typeof level === "number") state.volume = level;
    else {
      if (video.muted && direction > 0) video.muted = false;
      video.volume = stepVolume(video.volume, direction);
      state.volume = Math.round(video.volume * 100);
    }
    showOsd();
  }
  // Sets the volume to a level from 0 to 100, through the player when it has the API.
  const SET_PLAYER_VOLUME = level => `(() => {
    const player = document.getElementById("movie_player");
    if (!player || typeof player.setVolume !== "function") return null;
    if (${level} > 0 && typeof player.isMuted === "function" && player.isMuted() && typeof player.unMute === "function") player.unMute();
    player.setVolume(${level});
    return ${level};
  })()`;
  async function setPlayerVolume(video, level) {
    const clean = Math.min(100, Math.max(0, Math.round(Number(level) || 0)));
    let done = null;
    try { done = await webFrame?.executeJavaScript(SET_PLAYER_VOLUME(clean)); } catch { done = null; }
    if (typeof done !== "number") {
      if (clean > 0 && video.muted) video.muted = false;
      video.volume = clean / 100;
    }
    state.volume = clean;
  }
  // The player's own volume level (0 when muted), or null without the API.
  async function readPlayerVolume() {
    try {
      const level = await webFrame?.executeJavaScript(`(() => { const p = document.getElementById("movie_player"); if (!p || typeof p.getVolume !== "function") return null; return typeof p.isMuted === "function" && p.isMuted() ? 0 : Math.round(Number(p.getVolume()) || 0); })()`);
      return typeof level === "number" ? level : null;
    } catch {
      return null;
    }
  }
  if (config.volume) {
    document.addEventListener("wheel", event => {
      if (event.ctrlKey || event.altKey || event.metaKey || !(event.target instanceof Element)) return;
      const host = getPlayer();
      const video = getVideo();
      if (!host || !video || !host.contains(event.target) || event.target.closest(".ytp-popup,.ytp-panel,.ytp-settings-menu,.squelch-yt-osd")) return;
      const delta = event.deltaY || event.deltaX;
      if (!delta) return;
      event.preventDefault();
      if (state.gainFor && state.gainFor !== videoId()) resetBoost();
      const direction = delta < 0 ? 1 : -1;
      if (event.shiftKey) {
        setBoost(state.gain + direction * BOOST_STEP);
        showOsd();
      } else void stepPlayerVolume(video, direction);
    }, { capture: true, passive: false });
    const applyPending = () => {
      if (state.pendingGain === null) return;
      setBoost(state.pendingGain);
    };
    document.addEventListener("pointerdown", applyPending, true);
    document.addEventListener("keydown", applyPending, true);
  }

  /* Cinema mode */
  // Everything around the player is dimmed by one fixed layer with a hole cut where the player is.
  // Nothing on YouTube's page is moved or restyled: lifting the player's containers above a dark layer
  // would lift the recommendations and comments too (they share those containers), and would leave
  // YouTube's own layers, such as the hover preview on video cards, underneath the page. The hole
  // follows the player while the page scrolls or resizes; clicks in it reach the player.
  const cinema = { on: false, dim: null, player: null, frame: 0, rect: "" };
  function cutHole() {
    if (!cinema.on) return;
    cinema.frame = requestAnimationFrame(cutHole);
    const r = cinema.player?.getBoundingClientRect();
    if (!r) return;
    const key = [r.left, r.top, r.right, r.bottom].map(Math.round).join();
    if (key === cinema.rect) return;
    cinema.rect = key;
    const [left, top, right, bottom] = key.split(",").map(v => v + "px");
    cinema.dim.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${left} ${top}, ${right} ${top}, ${right} ${bottom}, ${left} ${bottom}, ${left} ${top})`;
  }
  function setCinema(on) {
    if (on === cinema.on) return;
    const host = getPlayer();
    if (on && !host) return;
    cinema.on = on;
    cinema.player = on ? host : null;
    if (on) {
      cinema.dim = document.createElement("div");
      cinema.dim.style.cssText = "position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.85);cursor:pointer;opacity:0;transition:opacity .25s";
      cinema.dim.className = "squelch-yt-dim";
      cinema.dim.setAttribute("aria-hidden", "true");
      cinema.dim.addEventListener("click", () => { setCinema(false); sync(); });
      document.documentElement.append(cinema.dim);
      cinema.rect = "";
      cutHole();
      requestAnimationFrame(() => { if (cinema.dim) cinema.dim.style.opacity = "1"; });
    } else {
      cancelAnimationFrame(cinema.frame);
      cinema.dim?.remove();
      cinema.dim = null;
    }
  }
  if (config.cinema) {
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && cinema.on && !expand.on) { setCinema(false); sync(); }
    }, true);
  }

  /* Expand: a wide player with the page below it, not fullscreen. On YouTube it switches to YouTube's own
     theater mode (switched back on leaving if Expand turned it on) and makes the player as tall as the
     window; without theater mode the player itself is widened in the page. Only classes are added, so
     leaving restores it exactly. */
  const expand = { on: false, player: null, videoId: "", madeTheater: false, wide: false };
  const relayout = () => { try { window.dispatchEvent(new Event("resize")); } catch { /* optional */ } };
  const watchPage = () => document.querySelector("ytd-watch-flexy");
  const theaterOn = () => Boolean(watchPage()?.hasAttribute("theater") || watchPage()?.hasAttribute("full-bleed-player"));
  const sizeButton = () => document.querySelector(".ytp-size-button");
  function setExpand(on) {
    if (on === expand.on) return;
    if (on) {
      const host = getPlayer();
      if (!host) return;
      expand.on = true;
      expand.player = host;
      expand.videoId = videoId();
      expand.madeTheater = false;
      expand.wide = false;
      if (watchPage() && sizeButton()) {
        if (!theaterOn()) {
          sizeButton().click();
          expand.madeTheater = true;
        }
      } else {
        host.classList.add("squelch-yt-expanded-player");
        expand.wide = true;
      }
      document.documentElement.classList.add("squelch-yt-expanded");
      // The player starts at the top of the window.
      try { host.scrollIntoView({ block: "start" }); } catch { /* optional */ }
    } else {
      expand.on = false;
      if (expand.wide) expand.player?.classList.remove("squelch-yt-expanded-player");
      document.documentElement.classList.remove("squelch-yt-expanded");
      if (expand.madeTheater && theaterOn()) sizeButton()?.click();
      expand.player = null;
      expand.madeTheater = false;
      expand.wide = false;
    }
    relayout();
    setTimeout(relayout, 120);
  }
  if (config.expand) {
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !expand.on || document.fullscreenElement) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setExpand(false);
      sync();
    }, true);
  }

  /* Frame screenshot, saved through the browser's own download path */
  function titleText() {
    const heading = document.querySelector("h1.ytd-watch-metadata, ytd-watch-metadata h1, #title h1, h1.title");
    return (heading?.textContent ?? document.title.replace(/\s*-\s*YouTube\s*$/u, "")).trim();
  }
  async function screenshot() {
    const video = getVideo();
    if (!video || !video.videoWidth || !video.videoHeight) { showOsd("No video frame to save yet"); return; }
    try {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d").drawImage(video, 0, 0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("empty");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = screenshotName(titleText(), video.currentTime);
      link.style.display = "none";
      document.documentElement.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
    } catch {
      showOsd("Couldn't save this frame");
    }
  }

  /* Playback speed per channel */
  function applyChannelSpeed() {
    if (!config.channelSpeed) return;
    const video = getVideo();
    const channel = channelKey();
    const id = videoId();
    if (!video || !channel || !id) return;
    const key = `${id}|${channel}`;
    const wanted = speeds.get(channel) ?? (state.lastChannelSpeed ? config.defaultSpeed : null);
    if (wanted !== null && video.playbackRate !== wanted && state.speedKey !== key) {
      quiet(1800);
      video.playbackRate = wanted;
    }
    state.speedKey = key;
    state.lastChannelSpeed = speeds.has(channel);
    // YouTube's own default-speed code runs about a second after a video opens; the channel's speed wins after it.
    if (state.speedTimerKey !== key) {
      state.speedTimerKey = key;
      setTimeout(() => {
        if (`${videoId()}|${channelKey()}` !== key) return;
        const later = speeds.get(channel);
        const target = getVideo();
        if (later !== undefined && target && target.playbackRate !== later) { quiet(1800); target.playbackRate = later; }
      }, 1300);
    }
  }
  if (config.channelSpeed) {
    let saving = 0;
    document.addEventListener("ratechange", event => {
      const video = event.target;
      if (!(video instanceof HTMLVideoElement) || Date.now() < quietUntil || getPlayer()?.classList.contains("ad-showing")) return;
      const channel = channelKey();
      if (!channel) return;
      clearTimeout(saving);
      saving = setTimeout(() => {
        const rate = Math.round(video.playbackRate * 100) / 100;
        if (rate === (speeds.get(channel) ?? config.defaultSpeed)) return;
        speeds.delete(channel);
        speeds.set(channel, rate);
        state.lastChannelSpeed = true;
        ipcRenderer.send("fox:youtube:channel-speed", { channel, speed: rate });
      }, 400);
    }, true);
    // The site's speed keys and YouTube itself change the rate when a video starts; those aren't your choice.
    for (const type of ["play", "loadeddata", "loadstart"]) document.addEventListener(type, () => quiet(1500), true);
  }

  /* Keep everything in place while YouTube re-renders (throttled) */
  function sync() {
    const id = videoId();
    if (state.gainFor && state.gainFor !== id) resetBoost();
    if (expand.on && (expand.videoId !== id || !expand.player?.isConnected)) setExpand(false);
    if (cinema.on && (!id || !cinema.player?.isConnected)) setCinema(false);
    ensureButtons();
    ensureDislike();
    applyChannelSpeed();
  }
  let waiting = false;
  const throttled = () => {
    if (waiting) return;
    waiting = true;
    setTimeout(() => { waiting = false; try { sync(); } catch { /* keep going */ } }, 250);
  };
  new MutationObserver(throttled).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("yt-navigate-finish", () => { if (expand.on) setExpand(false); if (cinema.on && !videoId()) setCinema(false); quiet(2500); resetBoost(); throttled(); });
  document.addEventListener("loadeddata", throttled, true);
  sync();
}

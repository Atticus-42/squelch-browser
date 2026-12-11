// Film mode: the video fills the whole window, with the page, its ads and Squelch's toolbar hidden.
// This file holds the pure choices: which video in a frame is the film, and which frame of a tab
// holds it. The page side lives in preload-page-tools.cjs, the main-process side in
// features/film-mode.mjs.
//
// `pickFilmVideo` runs inside the page preload, which is sandboxed and cannot import files, so it is
// self-contained and `FILM_SOURCE` carries its text there (as video-button.mjs does).

// The film: a playing video at least 320x180 (the largest, if several play); otherwise the largest
// video at least 320x180 that is mostly on screen. `candidates` are { rect, playing, hidden }, plus
// anything else the caller wants back; null when nothing qualifies.
export function pickFilmVideo(candidates, viewport) {
  const big = item => Boolean(item?.rect) && !item.hidden && item.rect.width >= 320 && item.rect.height >= 180;
  const area = item => item.rect.width * item.rect.height;
  const onScreen = item => {
    const width = Math.min(viewport.width, item.rect.right) - Math.max(0, item.rect.left);
    const height = Math.min(viewport.height, item.rect.bottom) - Math.max(0, item.rect.top);
    return width > 0 && height > 0 && width * height >= 0.4 * area(item);
  };
  const largest = list => list.reduce((best, item) => (!best || area(item) > area(best) ? item : best), null);
  const sized = (candidates ?? []).filter(big);
  return largest(sized.filter(item => item.playing)) ?? largest(sized.filter(onScreen));
}

// The inline style a lifted element (the video, or an <iframe> holding it) wears while in film mode:
// it fills the viewport from the top layer, black around a letterboxed picture. Every declaration is
// !important so the page's own stylesheets can't pull it back into the layout.
export const FILM_STYLE = [
  "position: fixed", "inset: 0", "width: 100vw", "height: 100vh", "max-width: none", "max-height: none",
  "min-width: 0", "min-height: 0", "margin: 0", "padding: 0", "border: 0", "border-radius: 0",
  "box-sizing: border-box", "background: #000", "object-fit: contain", "transform: none", "translate: none",
  "scale: none", "rotate: none", "filter: none", "clip-path: none", "opacity: 1", "visibility: visible",
  "display: block", "z-index: 2147483647", "outline: none", "pointer-events: auto"
].map(rule => `${rule} !important;`).join(" ");

export const FILM_SOURCE = `${pickFilmVideo}
const FILM_STYLE = ${JSON.stringify(FILM_STYLE)};
return { pickFilmVideo, FILM_STYLE };`;

// Which frame of a tab gets film mode: each frame reports { key, available, playing, area } for its
// own best video. A frame with a playing video wins (the largest such); otherwise the largest video.
export function pickFilmFrame(reports) {
  const usable = (reports ?? []).filter(item => item?.available && Number(item.area) > 0);
  const largest = list => list.reduce((best, item) => (!best || item.area > best.area ? item : best), null);
  return (largest(usable.filter(item => item.playing)) ?? largest(usable))?.key ?? null;
}

// What a frame reports about its videos, cleaned: the main process trusts no page for more than this.
export function cleanFilmReport(input) {
  const area = Math.round(Number(input?.area));
  const available = Boolean(input?.available) && Number.isFinite(area) && area > 0;
  return { available, playing: available && Boolean(input?.playing), area: available ? Math.min(area, 1e9) : 0 };
}

// The "Download this video" button on a page's player: which videos qualify, where the button
// goes, and whether a video can be saved directly or needs the video downloader.
//
// The placement functions run inside the page preload, which is sandboxed and cannot import
// files. Each is therefore self-contained, and `GEOMETRY_SOURCE` carries their text to it.

export const MIN_VIDEO_WIDTH = 320;
export const MIN_VIDEO_HEIGHT = 180;

// The part of `rect` inside the viewport, or null when none of it shows.
export function visiblePart(rect, viewport) {
  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  const right = Math.min(viewport.width, rect.right);
  const bottom = Math.min(viewport.height, rect.bottom);
  return right > left && bottom > top ? { left, top, right, bottom, width: right - left, height: bottom - top } : null;
}

// A video qualifies when it is at least 320x180 and mostly on screen.
export function qualifiesForButton(rect, viewport, min = { width: 320, height: 180 }) {
  if (!rect || rect.width < min.width || rect.height < min.height) return false;
  const shown = visiblePart(rect, viewport);
  return Boolean(shown) && shown.width * shown.height >= 0.4 * rect.width * rect.height && shown.width >= min.width / 2 && shown.height >= min.height / 2;
}

// Top-right of the visible part of the player, inset by `margin` (and `extraTop` under a title bar).
export function buttonPlacement(rect, viewport, size = { width: 120, height: 34 }, margin = 12, extraTop = 0) {
  const shown = visiblePart(rect, viewport);
  if (!shown) return null;
  const left = Math.max(shown.left, shown.right - size.width - margin);
  const top = Math.min(Math.max(shown.top, shown.bottom - size.height - margin), shown.top + margin + extraTop);
  return { left: Math.round(left), top: Math.round(top) };
}

export const GEOMETRY_SOURCE = `${visiblePart}
${qualifiesForButton}
${buttonPlacement}
return { visiblePart, qualifiesForButton, buttonPlacement };`;

const DIRECT_EXTENSIONS = new Set([".mp4", ".webm", ".m4v", ".mov", ".ogv", ".mkv"]);

/**
 * How the button's click is handled. `direct`: a plain video file Squelch can save through the
 * download manager (only away from the video sites, where yt-dlp does better); otherwise `finder`:
 * the video downloader's quality picker for the page.
 */
export function planVideoDownload({ source, onVideoSite }) {
  let parsed;
  try { parsed = new URL(String(source)); } catch { return { mode: "finder" }; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { mode: "finder" };
  const extension = /\.[a-z0-9]{2,4}$/iu.exec(parsed.pathname)?.[0]?.toLowerCase() ?? "";
  return !onVideoSite && DIRECT_EXTENSIONS.has(extension) ? { mode: "direct", url: parsed.href } : { mode: "finder" };
}

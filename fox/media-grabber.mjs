import { categoryOf } from "./downloads.mjs";

// Sites whose video is DRM-protected or whose terms forbid downloading; the grabber ignores them.
const EXCLUDED_HOSTS = [
  "youtube.com", "youtu.be", "googlevideo.com", "ytimg.com", "youtube-nocookie.com",
  "netflix.com", "nflxvideo.net", "disneyplus.com", "dssott.com", "bamgrid.com", "primevideo.com",
  "aiv-cdn.net", "media-amazon.com", "hulu.com", "hulustream.com", "spotify.com", "scdn.co", "max.com",
  "hbomax.com", "tv.apple.com", "peacocktv.com", "paramountplus.com", "crunchyroll.com", "vrv.co"
];
const HLS_TYPES = new Set(["application/vnd.apple.mpegurl", "application/x-mpegurl", "audio/mpegurl", "audio/x-mpegurl"]);
const MIN_MEDIA_BYTES = 256 * 1024;

function hostExcluded(host) {
  return EXCLUDED_HOSTS.some(excluded => host === excluded || host.endsWith(`.${excluded}`));
}

export function isGrabbable(pageUrl) {
  try { return !hostExcluded(new URL(pageUrl).hostname); } catch { return false; }
}

function header(headers, name) {
  const key = Object.keys(headers ?? {}).find(item => item.toLowerCase() === name);
  const value = key ? headers[key] : null;
  return Array.isArray(value) ? value[0] : value ?? "";
}

// Decides whether a finished network response is a video/audio file or HLS stream worth offering.
export function classifyMedia({ url, pageUrl, resourceType, statusCode, responseHeaders }) {
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (!/^https?:$/u.test(parsed.protocol) || hostExcluded(parsed.hostname) || !isGrabbable(pageUrl)) return null;
  if (statusCode !== 200 && statusCode !== 206) return null;
  const mime = header(responseHeaders, "content-type").split(";")[0].trim().toLowerCase();
  const path = parsed.pathname.toLowerCase();
  if (HLS_TYPES.has(mime) || path.endsWith(".m3u8")) {
    // Variant playlists load after the master; keep the first (master) playlist per page.
    return { url: parsed.href, kind: "hls", mime: mime || "application/vnd.apple.mpegurl", size: -1 };
  }
  const isMedia = mime.startsWith("video/") || mime.startsWith("audio/") || resourceType === "media";
  if (!isMedia || path.endsWith(".m4s") || path.endsWith(".ts") && !mime.startsWith("video/mp4")) return null;
  const range = /\/(\d+)$/u.exec(header(responseHeaders, "content-range"));
  const size = range ? Number(range[1]) : Number(header(responseHeaders, "content-length")) || -1;
  if (size >= 0 && size < MIN_MEDIA_BYTES) return null;
  return { url: parsed.href, kind: "file", mime, size };
}

// Keeps what each tab has played, newest first, without duplicates or HLS variants.
export function createMediaLog({ limit = 30 } = {}) {
  const byTab = new Map();
  return {
    add(tabKey, media) {
      const list = byTab.get(tabKey) ?? [];
      const base = media.url.split("?")[0];
      if (list.some(item => item.url.split("?")[0] === base)) return false;
      if (media.kind === "hls" && list.some(item => item.kind === "hls")) return false;
      byTab.set(tabKey, [media, ...list].slice(0, limit));
      return true;
    },
    list: tabKey => byTab.get(tabKey) ?? [],
    clear: tabKey => byTab.delete(tabKey)
  };
}

// Runs in an isolated world: every link, image, and media source on the page, for batch downloads.
export const COLLECT_LINKS_SCRIPT = `(() => {
  const seen = new Set();
  const out = [];
  const push = (url, text, source) => {
    try {
      const absolute = new URL(url, location.href);
      if (!/^https?:$/.test(absolute.protocol)) return;
      absolute.hash = "";
      if (seen.has(absolute.href)) return;
      seen.add(absolute.href);
      out.push({ url: absolute.href, text: String(text || "").trim().replace(/\\s+/g, " ").slice(0, 160), source });
    } catch { /* bad URL */ }
  };
  for (const a of document.querySelectorAll("a[href]")) push(a.getAttribute("href"), a.innerText || a.title, "link");
  for (const img of document.images) {
    const best = img.currentSrc || img.src;
    if (best && img.naturalWidth >= 64) push(best, img.alt, "image");
  }
  for (const media of document.querySelectorAll("video[src], audio[src], video source[src], audio source[src]")) push(media.getAttribute("src"), "", "media");
  return out.slice(0, 3000);
})()`;

// Adds a download-friendly type to each collected link, for the batch picker's filters.
export function describeLinks(links) {
  return links.map(link => {
    let name = "";
    try { name = decodeURIComponent(new URL(link.url).pathname.split("/").filter(Boolean).at(-1) ?? ""); } catch { name = ""; }
    const hasExtension = /\.[a-z0-9]{2,5}$/iu.test(name);
    const category = hasExtension ? categoryOf(name) : link.source === "image" ? "Images" : "Pages";
    return { ...link, name: name || link.url, category };
  });
}

// File links worth offering from the clipboard (clipboard catch).
const CLIPBOARD_EXTENSIONS = /\.(zip|rar|7z|tar|gz|iso|exe|msi|dmg|apk|pdf|epub|mp4|mkv|webm|avi|mov|mp3|flac|m4a|wav|docx?|xlsx?|pptx?|csv|torrent)$/iu;
export function clipboardDownloadUrl(text) {
  const value = String(text ?? "").trim();
  if (!value || /\s/u.test(value) || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (!/^https?:$/u.test(url.protocol) || hostExcluded(url.hostname)) return null;
    return CLIPBOARD_EXTENSIONS.test(url.pathname) ? url.href : null;
  } catch {
    return null;
  }
}

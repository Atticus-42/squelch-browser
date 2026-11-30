// Reddit extras in the style of the Reddit Enhancement Suite: inline media ("expandos") and user tags.
//
// The expando functions run inside the page preload, which is sandboxed and cannot import files.
// Each is therefore self-contained, and `EXPANDO_SOURCE` carries their text to it.

// What a post's link opens as, inline: { kind: "image" | "video" | "embed" | "gallery", ... }, or null.
export function classifyExpando(input) {
  let url;
  try { url = new URL(String(input), "https://old.reddit.com/"); } catch { return null; }
  if (!/^https?:$/u.test(url.protocol)) return null;
  const host = url.hostname.toLowerCase().replace(/^(www|m)\./u, "");
  const path = url.pathname;
  const segments = path.split("/").filter(Boolean);
  const picture = /\.(jpe?g|png|gif|webp|avif|bmp)$/iu.test(path);
  const movie = /\.(mp4|webm|m4v|mov)$/iu.test(path);
  if (host === "i.redd.it" || host === "preview.redd.it") return segments.length ? { kind: "image", src: url.href } : null;
  if (host === "v.redd.it") {
    const id = /^[A-Za-z0-9]{6,20}$/u.test(segments[0] ?? "") ? segments[0] : "";
    return id ? { kind: "video", reddit: true, id, src: `https://v.redd.it/${id}/DASH_480.mp4`, audio: `https://v.redd.it/${id}/DASH_AUDIO_128.mp4` } : null;
  }
  if (host === "reddit.com" && segments[0] === "gallery" && /^[a-z0-9]{4,12}$/iu.test(segments[1] ?? "")) return { kind: "gallery", id: segments[1].toLowerCase() };
  if (host === "imgur.com" || host === "i.imgur.com") {
    const file = /^([A-Za-z0-9]{5,8})(?:\.(\w+))?$/u.exec(segments.length === 1 ? segments[0] : "");
    if (!file) return null;
    const extension = (file[2] ?? "").toLowerCase();
    if (extension === "gifv" || extension === "mp4") return { kind: "video", src: `https://i.imgur.com/${file[1]}.mp4` };
    if (!extension) return host === "i.imgur.com" || !["gallery", "upload", "random"].includes(file[1]) ? { kind: "image", src: `https://i.imgur.com/${file[1]}.jpg` } : null;
    return picture ? { kind: "image", src: `https://i.imgur.com/${file[1]}.${extension}` } : null;
  }
  const video = (() => {
    if (host === "youtu.be") return segments[0];
    if (host === "youtube.com" || host === "youtube-nocookie.com") {
      if (segments[0] === "watch") return url.searchParams.get("v");
      if (["shorts", "embed", "live"].includes(segments[0])) return segments[1];
    }
    return "";
  })();
  if (video) {
    if (!/^[\w-]{11}$/u.test(video)) return null;
    const time = url.searchParams.get("t") ?? url.searchParams.get("start") ?? "";
    const parts = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/u.exec(time);
    const start = parts && time ? Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0) : 0;
    return { kind: "embed", src: `https://www.youtube-nocookie.com/embed/${video}${start ? `?start=${start}` : ""}` };
  }
  if (picture) return { kind: "image", src: url.href };
  if (movie) return { kind: "video", src: url.href };
  return null;
}

// The picture addresses in a post's JSON (`/comments/<id>.json`) for a Reddit gallery.
export function galleryImages(json) {
  const post = json?.[0]?.data?.children?.[0]?.data ?? json?.data?.children?.[0]?.data ?? json;
  const meta = post?.media_metadata;
  const items = post?.gallery_data?.items;
  if (!meta || !Array.isArray(items)) return [];
  const types = { "image/jpg": "jpg", "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp" };
  const urls = [];
  for (const item of items) {
    const entry = meta[item?.media_id];
    if (!entry || entry.status === "failed") continue;
    const extension = types[entry.m];
    const direct = extension && /^[A-Za-z0-9]+$/u.test(String(item.media_id)) ? `https://i.redd.it/${item.media_id}.${extension}` : "";
    const url = direct || String(entry.s?.u ?? entry.s?.gif ?? "");
    if (/^https:\/\//u.test(url)) urls.push(url);
    if (urls.length >= 30) break;
  }
  return urls;
}

// The video and the sound for a v.redd.it post, from its JSON. Reddit keeps the sound in a separate file.
export function redditVideoSources(json) {
  const post = json?.[0]?.data?.children?.[0]?.data ?? json?.data?.children?.[0]?.data ?? json;
  const video = post?.secure_media?.reddit_video ?? post?.media?.reddit_video ?? post?.crosspost_parent_list?.[0]?.secure_media?.reddit_video;
  const fallback = String(video?.fallback_url ?? "");
  if (!/^https:\/\/v\.redd\.it\//u.test(fallback)) return null;
  const base = fallback.replace(/[^/]*$/u, "");
  return {
    video: fallback,
    audio: video?.has_audio === false || video?.is_gif ? [] : [`${base}DASH_AUDIO_128.mp4`, `${base}DASH_audio.mp4`, `${base}DASH_AUDIO_64.mp4`]
  };
}

export const EXPANDO_SOURCE = `${classifyExpando}
${galleryImages}
${redditVideoSources}
return { classifyExpando, galleryImages, redditVideoSources };`;

/* User tags: a short coloured label next to a username, kept on this computer. */

export const TAG_COLORS = Object.freeze(["#e5484d", "#f08a24", "#e5b800", "#30a46c", "#12a594", "#3e63dd", "#8e4ec6", "#6f6e77"]);
export const MAX_TAGS = 2000;
export const MAX_TAG_LENGTH = 24;

// "u/Alice", "/user/alice" and "alice" are all the same person: "alice".
export function userKey(name) {
  return String(name ?? "").trim().toLowerCase().replace(/^\/?u(ser)?\//u, "").replace(/[^a-z0-9_-]/gu, "").slice(0, 40);
}

export function cleanTag(tag) {
  const text = String(tag?.text ?? "").replace(/\s+/gu, " ").trim().slice(0, MAX_TAG_LENGTH);
  return text ? { text, color: TAG_COLORS.includes(tag?.color) ? tag.color : TAG_COLORS[5] } : null;
}

export function cleanUserTags(input) {
  const tags = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return tags;
  for (const [name, tag] of Object.entries(input)) {
    const key = userKey(name);
    const clean = cleanTag(tag);
    if (key && clean && key === name && Object.keys(tags).length < MAX_TAGS) tags[key] = clean;
  }
  return tags;
}

// A new tag map with the tag for `user` set; empty text removes it. Returns the same map when nothing can change.
export function setUserTag(tags, user, text, color) {
  const key = userKey(user);
  const current = cleanUserTags(tags);
  if (!key) return current;
  const clean = cleanTag({ text, color });
  if (!clean) {
    delete current[key];
    return current;
  }
  if (!current[key] && Object.keys(current).length >= MAX_TAGS) return current;
  current[key] = clean;
  return current;
}

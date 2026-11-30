// YouTube enhancements that need the main process: the dislike lookup (formatting and parsing),
// the per-channel playback speed map, and the settings the page script (preload-youtube.cjs) gets.

export const DISLIKE_API = "https://returnyoutubedislikeapi.com/votes";
export const MAX_CHANNEL_SPEEDS = 500;
export const MIN_SPEED = 0.25;
export const MAX_SPEED = 16;

// The settings (all booleans, in Settings > YouTube) and their defaults.
export const YOUTUBE_TOOL_PREFS = Object.freeze({
  youtubeDislikes: true, youtubeVolume: true, youtubeCinema: true, youtubeLoop: true,
  youtubeChannelSpeed: true, youtubeHideEndCards: false, youtubeScreenshot: true, youtubeExpand: true
});

export const dislikeUrl = (videoId, base = DISLIKE_API) => `${base}${base.includes("?") ? "&" : "?"}videoId=${encodeURIComponent(videoId)}`;

export const validVideoId = value => typeof value === "string" && /^[\w-]{11}$/u.test(value);

// Counts the way YouTube writes them: 999, 1.2K, 12K, 123K, 1.2M, 1.2B (cut off, not rounded up).
export function formatCount(value) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number) || number < 0) return "";
  if (number < 1000) return String(number);
  const units = [[1e9, "B"], [1e6, "M"], [1e3, "K"]];
  const [size, suffix] = units.find(([limit]) => number >= limit);
  const scaled = Math.floor((number / size) * 10) / 10;
  // From 10K up YouTube drops the decimal: 12K, not 12.3K.
  return `${scaled >= 10 ? Math.floor(scaled) : scaled}${suffix}`;
}

// The answer of returnyoutubedislikeapi.com/votes: { likes, dislikes, ... }. Null when unusable.
export function parseDislikeResponse(data) {
  if (!data || typeof data !== "object") return null;
  const dislikes = Number(data.dislikes);
  if (data.dislikes === null || data.dislikes === undefined || !Number.isFinite(dislikes) || dislikes < 0) return null;
  const likes = Number(data.likes);
  return { dislikes: Math.floor(dislikes), likes: Number.isFinite(likes) && likes >= 0 ? Math.floor(likes) : null, text: formatCount(dislikes) };
}

/* ---------- Playback speed per channel ---------- */

export function cleanSpeed(value) {
  const speed = Math.round(Number(value) * 100) / 100;
  return Number.isFinite(speed) && speed >= MIN_SPEED && speed <= MAX_SPEED ? speed : null;
}

// Channel keys are what the page shows in the owner link: "@handle", "channel/UC...", "c/name".
export const validChannel = value => typeof value === "string" && value.length > 0 && value.length <= 100
  && !/[\s\u0000-\u001f]/u.test(value) && !/^\d+$/u.test(value);

// Keeps only usable entries, newest last, and never more than `cap` of them.
export function cleanChannelSpeeds(map, cap = MAX_CHANNEL_SPEEDS) {
  const entries = Object.entries(map && typeof map === "object" && !Array.isArray(map) ? map : {})
    .filter(([channel, speed]) => validChannel(channel) && cleanSpeed(speed) !== null)
    .map(([channel, speed]) => [channel, cleanSpeed(speed)]);
  return Object.fromEntries(entries.slice(-Math.max(0, cap)));
}

// A new map with this channel's speed set (and counted as the most recent). Bad input changes nothing.
export function setChannelSpeed(map, channel, speed, cap = MAX_CHANNEL_SPEEDS) {
  const clean = cleanChannelSpeeds(map, cap);
  const value = cleanSpeed(speed);
  if (!validChannel(channel) || value === null) return clean;
  delete clean[channel];
  return cleanChannelSpeeds({ ...clean, [channel]: value }, cap);
}

/* ---------- What the page gets ---------- */

export function youtubeToolsConfig({ prefs = {}, channelSpeeds = {}, defaultSpeed = 1 } = {}) {
  const on = name => (typeof prefs[name] === "boolean" ? prefs[name] : YOUTUBE_TOOL_PREFS[name]);
  return {
    dislikes: on("youtubeDislikes"),
    volume: on("youtubeVolume"),
    cinema: on("youtubeCinema"),
    loop: on("youtubeLoop"),
    channelSpeed: on("youtubeChannelSpeed"),
    hideEndCards: on("youtubeHideEndCards"),
    screenshot: on("youtubeScreenshot"),
    expand: on("youtubeExpand"),
    channelSpeeds: cleanChannelSpeeds(channelSpeeds),
    defaultSpeed: cleanSpeed(defaultSpeed) ?? 1
  };
}

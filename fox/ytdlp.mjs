// Download video and audio from (almost) any site with yt-dlp, the open-source downloader behind
// most "download anything" tools (YouTube, X, Instagram, TikTok, Reddit, Vimeo, Twitch… about
// 1,800 sites). FFmpeg joins the best video and audio and makes MP3s. Both come from their
// official GitHub releases and are checked against the published SHA-256 sums.
// DRM-protected services (Netflix, Disney+, Spotify…) are refused: their protection isn't broken.

export const TOOLS = Object.freeze({
  ytdlp: {
    url: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe",
    sums: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS",
    file: "yt-dlp.exe",
    approxMb: 18
  },
  ffmpeg: {
    url: "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip",
    sums: "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/checksums.sha256",
    file: "ffmpeg-master-latest-win64-gpl-shared.zip",
    approxMb: 87
  }
});

export const DRM_HOSTS = Object.freeze([
  "netflix.com", "nflxvideo.net", "disneyplus.com", "dssott.com", "bamgrid.com", "primevideo.com", "aiv-cdn.net",
  "hulu.com", "hulustream.com", "spotify.com", "scdn.co", "max.com", "hbomax.com", "tv.apple.com", "music.apple.com",
  "peacocktv.com", "paramountplus.com", "crunchyroll.com", "tidal.com", "deezer.com"
]);

// Sites where Squelch shows the download button without waiting for a video to play.
const VIDEO_SITES = Object.freeze([
  "youtube.com", "youtu.be", "x.com", "twitter.com", "instagram.com", "tiktok.com", "facebook.com", "fb.watch",
  "reddit.com", "vimeo.com", "dailymotion.com", "twitch.tv", "soundcloud.com", "bilibili.com", "rumble.com",
  "bandcamp.com", "streamable.com", "threads.net", "pinterest.com", "linkedin.com", "9gag.com", "imgur.com"
]);

const hostOf = url => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.hostname.toLowerCase() : "";
  } catch {
    return "";
  }
};
const onHost = (host, list) => Boolean(host) && list.some(item => host === item || host.endsWith(`.${item}`));

export const isDrmSite = url => onHost(hostOf(url), DRM_HOSTS);
export const isVideoSite = url => onHost(hostOf(url), VIDEO_SITES);
export const canTryDownload = url => Boolean(hostOf(url)) && !isDrmSite(url);

// "66674953…  yt-dlp.exe" lines -> the hash for one file.
export function checksumFor(sums, fileName) {
  for (const line of String(sums ?? "").split(/\r?\n/u)) {
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/iu.exec(line.trim());
    if (match && match[2].trim() === fileName) return match[1].toLowerCase();
  }
  return null;
}

// The choices shown for a video, from yt-dlp's JSON: best, each available height, and MP3.
export function formatChoices(info) {
  const formats = Array.isArray(info?.formats) ? info.formats : [];
  const size = format => Number(format?.filesize ?? format?.filesize_approx) || 0;
  const audio = formats.filter(format => format.vcodec === "none" && format.acodec && format.acodec !== "none");
  const bestAudio = audio.reduce((best, format) => (size(format) > size(best) ? format : best), null);
  const heights = [...new Set(formats.filter(format => format.vcodec && format.vcodec !== "none" && Number(format.height) > 0).map(format => Number(format.height)))]
    .sort((a, b) => b - a);
  const standard = [2160, 1440, 1080, 720, 480, 360];
  const offered = standard.filter(height => heights.some(available => available >= height * 0.9));
  const sizeAt = height => {
    const video = formats.filter(format => format.vcodec !== "none" && Number(format.height) > 0 && Number(format.height) <= height * 1.1)
      .reduce((best, format) => (Number(format.height) > Number(best?.height ?? 0) || (Number(format.height) === Number(best?.height) && size(format) > size(best)) ? format : best), null);
    const total = size(video) + (video?.acodec && video.acodec !== "none" ? 0 : size(bestAudio));
    return total || null;
  };
  const choices = [];
  // Some sites (plain HTML5 video) don't say what's inside; unknown counts as "may be video/audio".
  const videoLike = formats.some(format => format.vcodec !== "none");
  if (heights.length || videoLike || !formats.length) {
    choices.push({ id: "best", label: heights.length ? `Best quality (${qualityName(heights[0])})` : "Best quality", size: heights.length ? sizeAt(heights[0]) : null });
    for (const height of offered.filter(height => height < (heights[0] ?? 0) * 0.9)) choices.push({ id: `h${height}`, label: qualityName(height), size: sizeAt(height) });
  }
  if (audio.length || formats.some(format => format.acodec !== "none") || !formats.length) {
    choices.push({ id: "mp3", label: "Audio only (MP3)", size: size(bestAudio) || null });
  }
  return choices;
}

function qualityName(height) {
  if (height >= 2000) return "4K";
  if (height >= 1400) return "1440p";
  return `${[1080, 720, 480, 360, 240, 144].find(standard => height >= standard * 0.9) ?? height}p`;
}

export function summarizeInfo(info) {
  return {
    title: String(info?.title ?? "Video").slice(0, 200),
    site: String(info?.extractor_key ?? info?.extractor ?? "").slice(0, 60),
    duration: Number(info?.duration) || null,
    thumbnail: typeof info?.thumbnail === "string" && /^https:\/\//u.test(info.thumbnail) ? info.thumbnail : "",
    isPlaylist: info?._type === "playlist",
    choices: formatChoices(info)
  };
}

const PROGRESS = "FOXP";

// yt-dlp's command line for one choice.
// jsRuntime: Squelch's own executable, run as Node (ELECTRON_RUN_AS_NODE), which yt-dlp needs to read
// YouTube's player; without it only a few low qualities show up.
const runtimeArgs = jsRuntime => (jsRuntime ? ["--js-runtimes", `node:${jsRuntime}`] : []);

export function downloadArgs({ url, choice, folder, ffmpegDir, cookiesFile = null, jsRuntime = null }) {
  const height = /^h(\d{3,4})$/u.exec(choice)?.[1];
  const format = choice === "mp3"
    ? ["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0"]
    : ["-f", height ? `bv*[height<=${height}]+ba/b[height<=${height}]/b` : "bv*+ba/b", "-S", "res,fps,vcodec:h264,acodec:m4a", "--merge-output-format", "mp4"];
  return [
    ...format,
    "--no-playlist", "--newline", "--progress", "--no-colors", "--no-mtime", "--windows-filenames", "--no-part",
    "--progress-template", `download:${PROGRESS} %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s`,
    "--print", "after_move:FOXFILE %(filepath)s",
    "-o", `${folder}\\%(title).150B [%(id)s].%(ext)s`,
    ...(ffmpegDir ? ["--ffmpeg-location", ffmpegDir] : []),
    ...(cookiesFile ? ["--cookies", cookiesFile] : []),
    ...runtimeArgs(jsRuntime),
    "--", url
  ];
}

export function inspectArgs({ url, cookiesFile = null, jsRuntime = null }) {
  return ["-J", "--no-playlist", "--no-warnings", "--no-colors", ...(cookiesFile ? ["--cookies", cookiesFile] : []), ...runtimeArgs(jsRuntime), "--", url];
}

const number = value => (value === "NA" || value === "None" || value === undefined ? null : Number(value));

// One line of output -> progress, the finished file, or nothing.
export function parseLine(line) {
  const text = String(line ?? "").trim();
  if (text.startsWith(`${PROGRESS} `)) {
    const [, downloaded, total, estimate, speed, eta] = text.split(/\s+/u);
    return { type: "progress", received: number(downloaded) ?? 0, total: number(total) ?? number(estimate) ?? -1, speed: number(speed) ?? 0, eta: number(eta) };
  }
  if (text.startsWith("FOXFILE ")) return { type: "file", path: text.slice(8).trim() };
  if (text.startsWith("[Merger]") || text.startsWith("[ExtractAudio]")) return { type: "stage", stage: text.startsWith("[Merger]") ? "Joining video and audio…" : "Making the MP3…" };
  return null;
}

// yt-dlp's error lines, shortened for a toast.
export function friendlyError(stderr) {
  const line = String(stderr ?? "").split(/\r?\n/u).reverse().find(item => item.startsWith("ERROR:")) ?? "";
  if (/drm/iu.test(line)) return "This video is DRM-protected, so it can't be downloaded.";
  if (/sign in|log ?in|cookies|private/iu.test(line)) return "The site wants you signed in. Sign in on this page in Squelch, then try again.";
  if (/unsupported url/iu.test(line)) return "No downloadable video was found on this page.";
  return line.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/u, "").slice(0, 200) || "The download didn't work.";
}

// Cookies for the site, in the Netscape format yt-dlp reads (so signed-in videos work).
export function netscapeCookies(cookies) {
  const lines = ["# Netscape HTTP Cookie File", "# Written by Squelch for one yt-dlp run; deleted afterwards."];
  for (const cookie of cookies ?? []) {
    if (!cookie?.name || typeof cookie.domain !== "string") continue;
    const domain = cookie.domain;
    const expiry = Math.floor(Number(cookie.expirationDate) || 0);
    lines.push([domain, domain.startsWith(".") ? "TRUE" : "FALSE", cookie.path || "/", cookie.secure ? "TRUE" : "FALSE", expiry, cookie.name, cookie.value ?? ""]
      .map(value => String(value).replace(/[\t\r\n]/gu, " ")).join("\t"));
  }
  return `${lines.join("\n")}\n`;
}

// Captions only (for fact-checking what a video says): English, and the video's own language.
export function transcriptArgs({ url, folder, cookiesFile = null, jsRuntime = null }) {
  return [
    "--skip-download", "--no-simulate", "--write-subs", "--write-auto-subs",
    "--sub-langs", "en,en-orig,en-US,en-GB,.*-orig", "--sub-format", "json3/vtt/best",
    "--no-playlist", "--no-warnings", "--no-colors",
    "--print", "FOXINFO %(.{id,title,uploader,channel,duration,language})j",
    "-o", `${folder}\\%(id)s.%(ext)s`,
    ...(cookiesFile ? ["--cookies", cookiesFile] : []),
    ...runtimeArgs(jsRuntime),
    "--", url
  ];
}

const clock = ms => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
};

// YouTube's json3 captions or WebVTT -> [{ start (ms), text }], with rolling auto-caption repeats removed.
export function parseCaptions(text) {
  const source = String(text ?? "");
  const cues = [];
  if (source.trimStart().startsWith("{")) {
    let data;
    try {
      data = JSON.parse(source);
    } catch {
      return [];
    }
    for (const event of data.events ?? []) {
      const line = (event.segs ?? []).map(seg => seg.utf8 ?? "").join("").replace(/\s+/gu, " ").trim();
      if (line) cues.push({ start: Number(event.tStartMs) || 0, text: line });
    }
  } else {
    for (const block of source.replace(/\r/gu, "").split(/\n\n+/u)) {
      const lines = block.split("\n");
      const timing = lines.findIndex(line => line.includes("-->"));
      if (timing < 0) continue;
      const match = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})/u.exec(lines[timing]);
      if (!match) continue;
      const start = ((Number(match[1] ?? 0) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[4]);
      const line = lines.slice(timing + 1).join(" ").replace(/<[^>]+>/gu, "").replace(/&amp;/gu, "&").replace(/&gt;/gu, ">").replace(/&lt;/gu, "<").replace(/\s+/gu, " ").trim();
      if (line) cues.push({ start, text: line });
    }
  }
  // Auto-captions repeat the previous line as they scroll; keep only what's new.
  const out = [];
  for (const cue of cues) {
    const previous = out.at(-1);
    if (previous && (previous.text === cue.text || previous.text.endsWith(cue.text))) continue;
    if (previous && cue.text.startsWith(previous.text)) {
      const rest = cue.text.slice(previous.text.length).trim();
      if (rest) out.push({ start: cue.start, text: rest });
      continue;
    }
    out.push(cue);
  }
  return out;
}

// Cues -> "[m:ss] text" paragraphs of about 20 seconds, trimmed to a size Claude reads well.
export function transcriptText(cues, maxChars = 60_000) {
  const paragraphs = [];
  let current = null;
  for (const cue of cues) {
    if (!current || cue.start - current.start >= 20_000) {
      current = { start: cue.start, words: [] };
      paragraphs.push(current);
    }
    current.words.push(cue.text);
  }
  let text = paragraphs.map(paragraph => `[${clock(paragraph.start)}] ${paragraph.words.join(" ")}`).join("\n");
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}\n[transcript cut here: the video is longer]`;
  return text;
}

// Which caption file to use: English first, else the video's own language.
export function pickCaptionFile(names, language = "") {
  const captions = names.filter(name => /\.(json3|vtt)$/iu.test(name));
  const langOf = name => name.split(".").slice(-2, -1)[0] ?? "";
  const rank = name => {
    const lang = langOf(name).toLowerCase();
    if (lang === "en" || lang === "en-us" || lang === "en-gb") return 0;
    if (lang === "en-orig") return 1;
    if (language && lang.startsWith(language.toLowerCase())) return 2;
    if (lang.endsWith("-orig")) return 3;
    return 4;
  };
  return captions.sort((a, b) => rank(a) - rank(b) || (a.endsWith(".json3") ? -1 : 1))[0] ?? null;
}

// A page that is one video (a YouTube watch/short/live page, or a page on another video site other
// than its home page), where fact check reads what's said.
export function isVideoPageUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.hostname === "youtu.be") return parsed.pathname.length > 1;
  if (/(^|\.)youtube\.com$/u.test(parsed.hostname)) return /^\/(watch|shorts\/|live\/)/u.test(parsed.pathname);
  return isVideoSite(url) && parsed.pathname.length > 1;
}

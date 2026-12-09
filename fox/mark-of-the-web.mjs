// Windows' "Mark of the Web": an NTFS stream named Zone.Identifier beside a downloaded file that says it
// came from the Internet. SmartScreen, Explorer's "unblock" warning and Office's Protected View read it.
// Chromium writes it for downloads it saves itself; files Squelch writes (its own download engine, stream
// grabber, yt-dlp, converted images) must get it too, or they would open as if made on this PC.
import { stat, writeFile } from "node:fs/promises";

// Internet zone (URLZONE_INTERNET), what Chrome writes for every web download.
const INTERNET_ZONE = 3;

// The address as Chrome records it: web addresses only, without user names, passwords, the query or the
// fragment (they can hold tokens). Anything else is left out.
export function zoneUrl(value) {
  if (typeof value !== "string" || !value) return "";
  let url;
  try { url = new URL(value); } catch { return ""; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.href;
}

// The stream's text. A private window's download still says "from the Internet", but not from where.
export function zoneIdentifier({ url = "", referrer = "", isPrivate = false } = {}) {
  const lines = ["[ZoneTransfer]", `ZoneId=${INTERNET_ZONE}`];
  if (!isPrivate) {
    const referrerUrl = zoneUrl(referrer);
    const hostUrl = zoneUrl(url);
    if (referrerUrl) lines.push(`ReferrerUrl=${referrerUrl}`);
    if (hostUrl) lines.push(`HostUrl=${hostUrl}`);
  }
  return `${lines.join("\r\n")}\r\n`;
}

// Marks a finished file. Never fails the download: drives without NTFS streams (FAT32 USB sticks,
// network shares) just don't get the mark, and that is only logged.
export async function markFromWeb(path, details = {}, { platform = process.platform, write = writeFile, exists = stat, log = console.warn } = {}) {
  if (platform !== "win32" || typeof path !== "string" || !path) return false;
  try {
    // Writing a stream of a missing file would create an empty file under that name.
    await exists(path);
    await write(`${path}:Zone.Identifier`, zoneIdentifier(details), { encoding: "utf8" });
    return true;
  } catch (error) {
    log?.(`Squelch could not mark ${path} as downloaded from the web: ${error?.message ?? error}`);
    return false;
  }
}

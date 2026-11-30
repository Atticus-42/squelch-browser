// The menu Windows shows when Squelch's taskbar button is right-clicked: Most visited and Recently
// closed sites (each can be switched off in Settings), then the New window and New private window
// tasks. Pages from private windows are never passed in, so they can never be listed.
import { taskbarTasks } from "./open-args.mjs";

export const JUMP_LIST_ITEMS = 5;

const isWeb = url => typeof url === "string" && /^https?:\/\//iu.test(url);
const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./u, ""); } catch { return url; } };

// A site entry launches Squelch with the address, which the running copy opens in a new tab.
// Addresses Squelch keeps are already percent-encoded, so a quote can only appear as %22.
function siteItem(exe, { url, title }, icon) {
  const name = (typeof title === "string" && title.trim()) || hostOf(url);
  return {
    type: "task", program: exe, args: `"${url.replace(/"/gu, "%22")}"`, iconPath: icon || exe, iconIndex: 0,
    title: name.length > 60 ? `${name.slice(0, 59)}…` : name, description: url.slice(0, 260)
  };
}

function siteItems(exe, list, removedArgs, limit, siteIcon) {
  const seen = new Set();
  const items = [];
  for (const entry of Array.isArray(list) ? list : []) {
    if (items.length >= limit) break;
    if (!isWeb(entry?.url) || seen.has(entry.url)) continue;
    const item = siteItem(exe, entry, siteIcon?.(entry.url));
    // Windows drops the whole category if it holds an entry the user removed from the menu.
    if (removedArgs.has(item.args)) continue;
    seen.add(entry.url);
    items.push(item);
  }
  return items;
}

// siteIcon(url) and taskIcons[switch] give icon files; without them the entries use Squelch's own icon.
export function buildJumpList({ exe, frequent = [], closed = [], showFrequent = true, showClosed = true, removed = [], limit = JUMP_LIST_ITEMS, siteIcon = null, taskIcons = {} }) {
  const removedArgs = new Set((Array.isArray(removed) ? removed : []).map(item => item?.args).filter(Boolean));
  const categories = [];
  const add = (name, list) => {
    const items = siteItems(exe, list, removedArgs, limit, siteIcon);
    if (items.length) categories.push({ type: "custom", name, items });
  };
  if (showFrequent) add("Most visited", frequent);
  if (showClosed) add("Recently closed", closed);
  categories.push({
    type: "tasks",
    items: taskbarTasks(exe).map(task => ({ type: "task", program: task.program, args: task.arguments, iconPath: taskIcons[task.arguments] ?? task.iconPath, iconIndex: taskIcons[task.arguments] ? 0 : task.iconIndex, title: task.title, description: task.description }))
  });
  return categories;
}

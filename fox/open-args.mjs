// Which web addresses and files to open from a command line (a link or file handed to Squelch by
// Windows, or by a second launch forwarding its arguments to the running copy).
import { existsSync } from "node:fs";
import { extname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FILE_ASSOCIATIONS } from "./default-browser-registry.mjs";
import { normalizeNavigationUrl } from "./url-policy.mjs";

export const MAX_OPEN_ITEMS = 20;

// Returns [{ kind: "web" | "file", url }]. argv[0] is the program. Switches (--flag, --flag=value, -x,
// /?) are skipped, except that Chrome's `--single-argument <value>` takes the next argument. Anything
// else must be an http(s) address or the path of an existing file with an extension Squelch registers.
export function openTargetsFromArgv(argv, { cwd = process.cwd(), exists = existsSync } = {}) {
  const targets = [];
  const seen = new Set();
  const list = Array.isArray(argv) ? argv.filter(item => typeof item === "string") : [];
  for (let index = 1; index < list.length && targets.length < MAX_OPEN_ITEMS; index++) {
    let arg = list[index].trim();
    if (arg === "--single-argument") arg = (list[++index] ?? "").trim();
    else if (arg.startsWith("-") || arg === "/?") continue;
    const target = arg ? targetFor(arg, cwd, exists) : null;
    if (target && !seen.has(target.url)) {
      seen.add(target.url);
      targets.push(target);
    }
  }
  return targets;
}

function targetFor(arg, cwd, exists) {
  if (/^https?:\/\//iu.test(arg)) {
    const url = normalizeNavigationUrl(arg);
    return url ? { kind: "web", url: url.href } : null;
  }
  // Other schemes (file:, javascript:, ms-settings:, ...) are never opened; "C:\" is a drive, not a scheme.
  if (/^[a-z]{2,}[a-z0-9+.-]*:/iu.test(arg)) return null;
  if (!FILE_ASSOCIATIONS.includes(extname(arg).toLowerCase())) return null;
  const path = isAbsolute(arg) ? arg : resolve(cwd, arg);
  return exists(path) ? { kind: "file", url: pathToFileURL(path).href } : null;
}

// Which kind of window a launch asks for. Squelch's own taskbar menu passes --new-window or --private;
// Chrome's --incognito and Edge's --inprivate are accepted too.
const PRIVATE_SWITCHES = new Set(["--private", "--incognito", "--inprivate"]);
const switchesOf = argv => (Array.isArray(argv) ? argv.slice(1) : []).filter(item => typeof item === "string").map(item => item.trim().toLowerCase());
export const wantsPrivateWindow = argv => switchesOf(argv).some(item => PRIVATE_SWITCHES.has(item));
// `--quit` asks the running Squelch to close through its normal quit path (the installer sends it
// instead of killing the process, so sessions and sync finish saving first).
export const wantsQuit = argv => switchesOf(argv).includes("--quit");
export const wantsNewWindow = argv => switchesOf(argv).includes("--new-window");
// Which of Squelch's own windows a launch asks for: "downloads", "history", or null.
export const wantsPage = argv => (switchesOf(argv).includes("--downloads") ? "downloads" : switchesOf(argv).includes("--history") ? "history" : null);

// The tasks in the menu Windows shows when Squelch's taskbar button is right-clicked.
export function taskbarTasks(exe) {
  const task = (args, title, description) => ({ program: exe, arguments: args, iconPath: exe, iconIndex: 0, title, description });
  return [
    task("--new-window", "New window", "Open a new Squelch window"),
    task("--private", "New private window", "Open a private window that keeps no history or cookies"),
    task("--downloads", "Downloads", "Show your downloads"),
    task("--history", "History", "Show the sites you visited")
  ];
}

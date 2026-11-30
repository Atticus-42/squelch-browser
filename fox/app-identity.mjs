// Squelch's Windows app ID. The taskbar matches a pinned shortcut to the running browser, and finds
// the right-click menu (jump list) Squelch saved, by this ID. A shortcut without it only works while
// Squelch is running, so the menu is empty when it is closed. Squelch therefore sets the ID for
// itself and writes it into its own Start menu, Desktop and pinned taskbar shortcuts.
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const APP_USER_MODEL_ID = "Squelch.Browser";

export function shortcutCandidates(env = process.env, list = dir => readdirSync(dir)) {
  const appData = env.APPDATA ?? "";
  const profile = env.USERPROFILE ?? "";
  const paths = [];
  const lnks = dir => { try { return list(dir).filter(name => name.toLowerCase().endsWith(".lnk")).map(name => join(dir, name)); } catch { return []; } };
  if (appData) {
    paths.push(...lnks(join(appData, "Microsoft", "Internet Explorer", "Quick Launch", "User Pinned", "TaskBar")));
    paths.push(...lnks(join(appData, "Microsoft", "Windows", "Start Menu", "Programs")));
  }
  if (profile) paths.push(...lnks(join(profile, "Desktop")));
  return paths;
}

const samePath = (a, b) => typeof a === "string" && typeof b === "string" && resolve(a).toLowerCase() === resolve(b).toLowerCase();

// Writes the ID into each shortcut that opens this copy of Squelch and lacks it. Returns the paths changed.
export function stampShortcuts({ shell, exe, paths, id = APP_USER_MODEL_ID }) {
  const changed = [];
  for (const path of paths) {
    try {
      const link = shell.readShortcutLink(path);
      if (!samePath(link.target, exe) || link.appUserModelId === id) continue;
      if (shell.writeShortcutLink(path, "update", { appUserModelId: id })) changed.push(path);
    } catch { /* not a shortcut Squelch can read or write */ }
  }
  return changed;
}

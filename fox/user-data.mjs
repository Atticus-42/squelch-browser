import { join } from "node:path";

export const LEGACY_PROFILE_NAME = "Fox Browser";

// The browser used to be named "Fox Browser", so existing profiles live in %APPDATA%\Fox Browser.
// Electron derives the default profile folder from the app name, and creates that folder early in
// startup, so "does the new folder exist yet?" can't tell a fresh install from an upgrade. The rule
// is simply: when the old folder holds a real profile, keep using it, left where it is.
// Returns the path to use, or null to leave Electron's choice alone (no old profile, or a profile
// somebody set explicitly, such as a test or development run).
export function chooseUserDataPath({ currentUserData, appData, appName, legacyName = LEGACY_PROFILE_NAME, exists }) {
  const defaultPath = join(appData, appName);
  if (String(currentUserData).toLowerCase() !== defaultPath.toLowerCase()) return null;
  const legacyPath = join(appData, legacyName);
  const hasProfile = ["Local State", "settings.json"].some(name => exists(join(legacyPath, name)));
  return hasProfile ? legacyPath : null;
}

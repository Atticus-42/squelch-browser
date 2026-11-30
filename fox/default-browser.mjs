// Default-browser support on Windows: the repair that registers Squelch for the current user, and
// reading which browser Windows currently uses for web links. Windows only lets the person pick the
// default in its own Settings page, so Squelch never changes that choice itself.
import { execFile } from "node:child_process";
import { PROG_ID, registryEntries } from "./default-browser-registry.mjs";

const ASSOCIATION_KEY = "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https";
export const DEFAULTS_URI = "ms-settings:defaultapps?registeredAppUser=Squelch%20Browser";
export const DEFAULTS_FALLBACK_URI = "ms-settings:defaultapps";
export const DEV_NOTE = "Squelch is running from its source folder, so it isn't registered with Windows. Install Squelch to choose it as your default browser.";

// run(file, args) -> Promise<{ code, stdout, stderr }>; tests pass a fake.
export function runProgram(file, args) {
  return new Promise(resolve => {
    execFile(file, args, { windowsHide: true, timeout: 10_000 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

// The `reg.exe` arguments that write one registry entry (a null `name` writes the default value).
export function regAddArgs({ key, name, value }) {
  return ["add", `HKCU\\${key}`, ...(name === null ? ["/ve"] : ["/v", name]), "/t", "REG_SZ", "/d", value, "/f"];
}

// Writes Squelch's browser registration. Only an installed copy registers: from source, the program
// path would point at the development runtime.
export async function registerBrowser({ exe, isPackaged, run = runProgram }) {
  if (!isPackaged) return { ok: true, registered: false, note: DEV_NOTE };
  for (const entry of registryEntries(exe)) {
    const result = await run("reg.exe", regAddArgs(entry));
    if (result.code !== 0) return { ok: false, registered: false, error: "Squelch couldn't register itself with Windows." };
  }
  return { ok: true, registered: true };
}

// Pulls the ProgId out of `reg query ... /v ProgId` output; null when there is none.
export function parseProgId(output) {
  const match = /^\s*ProgId\s+REG_SZ\s+(.+?)\s*$/mu.exec(String(output ?? ""));
  return match ? match[1] : null;
}

// The browser Windows uses for https links: the newer UserChoiceLatest key when present, else UserChoice.
export async function defaultBrowserStatus({ run = runProgram } = {}) {
  for (const key of [`${ASSOCIATION_KEY}\\UserChoiceLatest\\ProgId`, `${ASSOCIATION_KEY}\\UserChoice`]) {
    const result = await run("reg.exe", ["query", key, "/v", "ProgId"]);
    const progId = result.code === 0 ? parseProgId(result.stdout) : null;
    if (progId) return { isDefault: progId.toLowerCase() === PROG_ID.toLowerCase(), progId };
  }
  return { isDefault: false, progId: null };
}

// Opens Windows' Default apps page, on Squelch's entry when that link works.
export async function openDefaultApps(openExternal) {
  for (const uri of [DEFAULTS_URI, DEFAULTS_FALLBACK_URI]) {
    try {
      await openExternal(uri);
      return true;
    } catch {
      // Try the plain page next.
    }
  }
  return false;
}

export async function makeDefault({ exe, isPackaged, run, openExternal }) {
  const registration = await registerBrowser({ exe, isPackaged, run });
  if (!registration.ok || !registration.registered) return registration;
  const opened = await openDefaultApps(openExternal);
  return opened ? registration : { ...registration, ok: false, error: "Squelch is registered, but Windows' Default apps page didn't open. Open Settings > Apps > Default apps yourself." };
}

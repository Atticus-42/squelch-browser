import test from "node:test";
import assert from "node:assert/strict";
import { APP_USER_MODEL_ID, shortcutCandidates, stampShortcuts } from "../app-identity.mjs";

const EXE = String.raw`C:\Programs\Squelch Browser\Squelch Browser.exe`;

test("looks for shortcuts on the taskbar, in the Start menu and on the Desktop", () => {
const env = { APPDATA: String.raw`C:\Profiles\sam\AppData\Roaming`, USERPROFILE: String.raw`C:\Profiles\sam` };
  const list = dir => (dir.endsWith("TaskBar") ? ["Squelch Browser.lnk", "desktop.ini"] : dir.endsWith("Programs") ? ["Squelch Browser.lnk"] : []);
  const paths = shortcutCandidates(env, list).map(path => path.replaceAll("\\", "/"));
  assert.deepEqual(paths, [
"C:/Profiles/sam/AppData/Roaming/Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar/Squelch Browser.lnk",
"C:/Profiles/sam/AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Squelch Browser.lnk"
  ]);
});

test("stamps the app ID only on shortcuts that open this Squelch and lack it", () => {
  const links = {
    a: { target: EXE },
    b: { target: EXE.toLowerCase(), appUserModelId: APP_USER_MODEL_ID },
    c: { target: String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe` },
    d: { target: EXE, appUserModelId: "electron.app.Squelch Browser" }
  };
  const writes = [];
  const shell = {
    readShortcutLink: path => { if (!links[path]) throw new Error("no shortcut"); return links[path]; },
    writeShortcutLink: (path, operation, options) => { writes.push([path, operation, options.appUserModelId]); return true; }
  };
  const changed = stampShortcuts({ shell, exe: EXE, paths: ["a", "b", "c", "d", "missing"] });
  assert.deepEqual(changed, ["a", "d"]);
  assert.deepEqual(writes, [["a", "update", APP_USER_MODEL_ID], ["d", "update", APP_USER_MODEL_ID]]);
});

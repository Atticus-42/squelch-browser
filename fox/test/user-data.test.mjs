import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

import { chooseUserDataPath } from "../user-data.mjs";

const appData = join("C:", "Users", "me", "AppData", "Roaming");
const fresh = join(appData, "Squelch Browser");
const legacy = join(appData, "Fox Browser");
// A folder "holds a profile" when its Local State file is present.
const profile = folder => join(folder, "Local State");
const pick = (present, currentUserData = fresh) =>
  chooseUserDataPath({ currentUserData, appData, appName: "Squelch Browser", exists: path => present.includes(path) });

test("keeps using the old profile folder when only it exists", () => {
  assert.equal(pick([legacy, profile(legacy)]), legacy);
});

test("an old profile with only settings.json still counts", () => {
  assert.equal(pick([legacy, join(legacy, "settings.json")]), legacy);
});

test("an empty old folder is not a profile", () => {
  assert.equal(pick([legacy]), null);
});

test("uses the new folder for a fresh install", () => {
  assert.equal(pick([]), null);
});

test("keeps the old profile even after Electron has already created the new folder", () => {
  // Electron makes the default folder during startup, before this check runs.
  assert.equal(pick([fresh, profile(fresh), legacy, profile(legacy)]), legacy);
  assert.equal(pick([fresh, profile(fresh)]), null);
});

test("leaves a profile folder that was set explicitly alone", () => {
  assert.equal(pick([legacy, profile(legacy)], join("C:", "Temp", "fox-e2e-profile")), null);
});

test("compares the default path without regard to letter case", () => {
  assert.equal(pick([legacy, profile(legacy)], fresh.toUpperCase()), legacy);
});

test("main.mjs names the app before anything reads the profile folder", async () => {
  // Electron fixes userData the first time it is read; read before app.setName, the packaged app
  // used the package's internal name instead of "Squelch Browser" and opened an empty profile.
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../main.mjs", import.meta.url), "utf8");
  const named = source.indexOf("app.setName(APP_NAME)");
  assert.ok(named > 0, "app.setName(APP_NAME) is missing");
  for (const read of ['getPath("userData")', "chooseUserDataPath("]) {
    const first = source.indexOf(read);
    assert.ok(first === -1 || named < first, `${read} is read before the app is named`);
  }
});

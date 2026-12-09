import test from "node:test";
import assert from "node:assert/strict";

import { availableElectronVersions, compareVersions, electronAdvice, engineCheckAllowed, stableVersions } from "../electron-updates.mjs";

test("finds the newest security patch of the same major, and whether the major is still supported", () => {
  const available = ["43.7.5", "44.4.4", "44.4.5", "44.4.6", "44.5.0-beta.1", "45.0.0-alpha.12", "45.0.0"];
  assert.deepEqual(electronAdvice("44.4.5", available), { current: "44.4.5", patch: "44.4.6", newestMajor: 45, newest: "45.0.0", supported: true });
  assert.equal(electronAdvice("44.4.6", available).patch, null, "already on the newest patch");
  const old = electronAdvice("42.1.0", [...available, "46.0.0"]);
  assert.equal(old.supported, false, "three majors behind gets no more fixes");
  assert.equal(compareVersions("44.10.0", "44.9.9") > 0, true);
  assert.deepEqual(stableVersions(["v44.1.0+wvcus", "v44.0.0-alpha.9+wvcus", "v43.5.0+wvcus"]), ["43.5.0", "44.1.0"]);
});

test("reads versions from npm, or castLabs' Widevine releases", async () => {
  const npm = await availableElectronVersions({ fetchImpl: async () => ({ json: async () => ({ versions: { "44.4.5": {}, "44.4.6": {} } }) }) });
  assert.deepEqual(npm, ["44.4.5", "44.4.6"]);
  const castlabs = await availableElectronVersions({ drm: true, fetchImpl: async () => ({ json: async () => [
    { tag_name: "v44.1.0+wvcus", prerelease: false }, { tag_name: "v45.0.0-alpha.3+wvcus", prerelease: true }
  ] }) });
  assert.deepEqual(castlabs, ["v44.1.0+wvcus"]);
});

test("the Electron version check never runs without a build, and not on a schedule while updates are off", () => {
  assert.equal(engineCheckAllowed({ hasBuild: false, mode: "auto" }), false, "public edition / run from source");
  assert.equal(engineCheckAllowed({ hasBuild: false, mode: "auto", manual: true }), false);
  assert.equal(engineCheckAllowed({ hasBuild: true, mode: "off" }), false, "scheduled check respects Off");
  assert.equal(engineCheckAllowed({ hasBuild: true, mode: "off", manual: true }), true, "Check now is the person's own request");
  assert.equal(engineCheckAllowed({ hasBuild: true, mode: "ask" }), true);
  assert.equal(engineCheckAllowed({ hasBuild: true, mode: "auto" }), true);
});

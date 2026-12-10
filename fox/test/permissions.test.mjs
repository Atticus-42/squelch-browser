import test from "node:test";
import assert from "node:assert/strict";
import { classifyRequest, createPermissionManager } from "../permissions.mjs";

test("unremembered Allow is reused only for granted keys in the same tab and never saved", async () => {
  const saves = [];
  const manager = createPermissionManager({ saveDecisions: value => saves.push(value) });
  const camera = { contentsId: 1, url: "https://meet.example/room", permission: "media", details: { mediaTypes: ["video"] } };
  const first = manager.request(camera);
  manager.answer(manager.pending()[0].id, true, false);
  assert.equal(await first, true);
  const repeat = manager.request(camera);
  assert.equal(manager.pending().length, 0, "a visit grant does not prompt again");
  assert.equal(await repeat, true);
  assert.equal(manager.check(camera.url, "media", { mediaType: "video" }), false);
  const otherTab = manager.request({ ...camera, contentsId: 2 });
  const microphone = manager.request({ ...camera, details: { mediaTypes: ["audio"] } });
  assert.equal(manager.pending().length, 2);
  manager.cancelFor(2);
  manager.cancelFor(1);
  assert.deepEqual(await Promise.all([otherTab, microphone]), [false, false]);
  assert.deepEqual(manager.decisions(), {});
  assert.deepEqual(saves, []);
});

test("a notification request with no click behind it is refused quietly, unless the site is already allowed", async () => {
  const manager = createPermissionManager({ decisions: { "https://friend.example": { notifications: "allow" } } });
  const spam = { contentsId: 1, url: "https://stream.example/watch", permission: "notifications", details: {}, gesture: false };
  assert.equal(await manager.request(spam), false);
  assert.equal(manager.pending().length, 0, "no prompt is shown");
  assert.deepEqual(manager.decisions()["https://stream.example"], undefined, "and nothing is remembered");
  assert.equal(await manager.request({ ...spam, url: "https://friend.example/" }), true, "an allowed site still gets its notifications");
  // Only notifications need the click: other prompts behave as before.
  manager.request({ ...spam, permission: "geolocation" });
  assert.equal(manager.pending().length, 1);
  manager.cancelFor(1);
  // With a click (or when the caller can't tell), the user is asked.
  const asked = manager.request({ ...spam, gesture: true });
  assert.equal(manager.pending()[0]?.keys[0], "notifications");
  manager.cancelFor(1);
  assert.equal(await asked, false);
  manager.request({ ...spam, gesture: undefined });
  assert.equal(manager.pending().length, 1);
});

test("classifies requests into allow, ask, and deny", () => {
  assert.deepEqual(classifyRequest("fullscreen"), { action: "allow", keys: [] });
  assert.deepEqual(classifyRequest("media", { mediaTypes: ["video", "audio"] }), { action: "ask", keys: ["camera", "microphone"] });
  assert.deepEqual(classifyRequest("media", { mediaTypes: ["audio"] }), { action: "ask", keys: ["microphone"] });
  assert.deepEqual(classifyRequest("geolocation"), { action: "ask", keys: ["location"] });
  assert.deepEqual(classifyRequest("openExternal"), { action: "deny", keys: [] });
  assert.deepEqual(classifyRequest("hid"), { action: "deny", keys: [] });
  assert.deepEqual(classifyRequest("unknown"), { action: "deny", keys: [] });
});

test("visit grants survive same-origin navigation but expire on cross-origin navigation and close", async () => {
  const manager = createPermissionManager({});
  const where = { contentsId: 3, url: "https://maps.example/", permission: "geolocation", details: {} };
  const grant = async () => {
    const request = manager.request(where);
    assert.equal(manager.pending().length, 1, "a new visit must ask");
    manager.answer(manager.pending()[0].id, true, false);
    assert.equal(await request, true);
  };
  await grant();
  manager.navigateFor(3, "https://maps.example/next");
  const sameOrigin = manager.request({ ...where, url: "https://maps.example/next" });
  assert.equal(manager.pending().length, 0);
  assert.equal(await sameOrigin, true);
  manager.navigateFor(3, "https://other.example/");
  manager.navigateFor(3, where.url);
  await grant();
  manager.cancelFor(3); // webContents destroyed / tab closed
  await grant();
  manager.navigateFor(3, "file:///c:/local.html");
  await grant();
});

test("navigation cancels unanswered prompts even within the same origin", async () => {
  const manager = createPermissionManager({});
  const request = manager.request({ contentsId: 1, url: "https://meet.example/", permission: "media" });
  const id = manager.pending()[0].id;
  manager.navigateFor(1, "https://meet.example/next");
  assert.equal(await request, false);
  assert.equal(manager.answer(id, true, false), false);
  assert.deepEqual(manager.pending(), []);
});

test("embedded-origin visit grants follow the tab's top-level visit", async () => {
  const manager = createPermissionManager({});
  const embedded = { contentsId: 1, url: "https://host.example/", permission: "media", details: { requestingUrl: "https://meet.example/frame", mediaTypes: ["video"] } };
  const first = manager.request(embedded);
  manager.answer(manager.pending()[0].id, true, false);
  assert.equal(await first, true);
  manager.navigateFor(1, "https://host.example/next");
  const repeat = manager.request({ ...embedded, url: "https://host.example/next" });
  assert.equal(manager.pending().length, 0, "same-origin top-level navigation keeps embedded grants");
  assert.equal(await repeat, true);
  manager.navigateFor(1, "https://meet.example/");
  const topLevel = manager.request({ ...embedded, url: "https://meet.example/" });
  assert.equal(manager.pending().length, 1, "navigating to the embedded origin starts a new visit");
  manager.cancelFor(1);
  assert.equal(await topLevel, false);
});

test("asks once, remembers the answer per site, and never asks for non-web pages", async () => {
  const saves = [];
  const prompts = [];
  const manager = createPermissionManager({ saveDecisions: value => saves.push(value), onChange: list => prompts.push(list) });
  const camera = { contentsId: 1, url: "https://meet.example/room", permission: "media", details: { mediaTypes: ["video"] } };

  const first = manager.request(camera);
  const duplicate = manager.request(camera);
  assert.equal(manager.pending().length, 1, "duplicate requests share one prompt");
  assert.deepEqual(manager.pending()[0].keys, ["camera"]);
  manager.answer(manager.pending()[0].id, true);
  assert.deepEqual(await Promise.all([first, duplicate]), [true, true]);
  assert.deepEqual(saves.at(-1), { "https://meet.example": { camera: "allow" } });

  assert.equal(await manager.request(camera), true, "an allowed site is not asked again");
  assert.equal(manager.check("https://meet.example", "media", { mediaType: "video" }), true);
  assert.equal(manager.check("https://meet.example", "media", { mediaType: "audio" }), false);
  assert.equal(await manager.request({ contentsId: 2, url: "file:///c:/x.html", permission: "geolocation", details: {} }), false);
});

test("block is remembered, one-time answers are not, and navigation cancels prompts", async () => {
  const manager = createPermissionManager({});
  const where = { contentsId: 3, url: "https://maps.example/", permission: "geolocation", details: {} };

  const once = manager.request(where);
  manager.answer(manager.pending()[0].id, false, false);
  assert.equal(await once, false);
  const again = manager.request(where);
  assert.equal(manager.pending().length, 1, "a one-time answer asks again next time");
  manager.cancelFor(3);
  assert.equal(await again, false);

  const blocked = manager.request(where);
  manager.answer(manager.pending()[0].id, false, true);
  assert.equal(await blocked, false);
  assert.equal(await manager.request(where), false);
  assert.equal(manager.pending().length, 0, "a blocked site is not asked again");
  assert.equal(manager.forget("https://maps.example", "location"), true);
  assert.deepEqual(manager.decisions(), {});
});

test("merges permission decisions from a backup without overriding this PC's", () => {
  const saves = [];
  const manager = createPermissionManager({ decisions: { "https://meet.example": { camera: "block" } }, saveDecisions: value => saves.push(value) });
  manager.merge({ "https://meet.example": { camera: "allow", microphone: "allow" }, "https://maps.example": { geolocation: "allow" }, "javascript:x": { camera: "allow" } });
  assert.deepEqual(manager.decisions(), {
    "https://meet.example": { camera: "block", microphone: "allow" },
    "https://maps.example": { geolocation: "allow" }
  });
  assert.equal(saves.length, 1);
});

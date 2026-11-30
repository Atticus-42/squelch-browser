import test from "node:test";
import assert from "node:assert/strict";
import { createPermissionManager } from "../permissions.mjs";

test("Focus quiets stored notification grants and pending prompts without changing decisions", async () => {
  let quiet = false;
  const manager = createPermissionManager({ decisions: { "https://example.com": { notifications: "allow", location: "allow" } }, quietNotifications: () => quiet });
  assert.equal(manager.check("https://example.com", "notifications"), true);
  const pending = manager.request({ contentsId: 1, url: "https://other.com", permission: "notifications" });
  quiet = true;
  manager.quietChanged();
  assert.equal(await pending, false);
  assert.equal(manager.check("https://example.com", "notifications"), false);
  assert.equal(await manager.request({ contentsId: 1, url: "https://example.com", permission: "notifications" }), false);
  assert.equal(manager.check("https://example.com", "geolocation"), true);
  assert.equal(manager.decisions()["https://example.com"].notifications, "allow");
  quiet = false;
  assert.equal(manager.check("https://example.com", "notifications"), true);
});

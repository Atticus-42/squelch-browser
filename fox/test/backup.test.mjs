import test from "node:test";
import assert from "node:assert/strict";

import { createBackup, inspectBackup, pickSettings, readBackup, summarizeBackup } from "../backup.mjs";

test("backs up only known Squelch settings", () => {
  const picked = pickSettings({
ui: { verticalTabs: true }, bookmarks: [{ url: "https://a.example/" }], stray: "ignored", certExceptions: [{ host: "x" }]
  });
  assert.deepEqual(Object.keys(picked).sort(), ["bookmarks", "ui"]);
});

test("encrypts a backup that only the password opens", async () => {
  const parts = {
    settings: { bookmarks: [{ url: "https://a.example/", title: "A" }], workspaces: [{ id: "default", name: "Personal" }] },
    passwords: [{ origin: "https://a.example", username: "sam", password: "hunter22" }],
    history: [{ url: "https://a.example/", title: "A", visits: 2, lastVisit: 5 }],
    tabs: [{ url: "https://b.example/", title: "B" }],
    stray: "ignored"
  };
  const file = await createBackup({ parts, password: "correct horse", now: () => 1234 });
  assert.equal(file.includes("hunter22"), false, "nothing readable in the file");
  assert.equal(inspectBackup(file).createdAt, 1234);
  const opened = await readBackup(file, "correct horse");
  assert.deepEqual(Object.keys(opened.parts).sort(), ["history", "passwords", "settings", "tabs"]);
  assert.equal(opened.parts.passwords[0].password, "hunter22");
  assert.deepEqual(summarizeBackup(opened.parts), { settings: { bookmarks: 1, workspaces: 1, savedGroups: 0 }, passwords: 1, history: 1, tabs: 1 });
  await assert.rejects(readBackup(file, "wrong password"), /Wrong password/);
  const tampered = JSON.parse(file.toString());
  tampered.data = Buffer.from("x".repeat(40)).toString("base64");
  await assert.rejects(readBackup(Buffer.from(JSON.stringify(tampered)), "correct horse"), /damaged/);
  assert.throws(() => inspectBackup(Buffer.from("{}")), /isn't a Squelch backup/);
  await assert.rejects(createBackup({ parts, password: "short" }), /at least 8/);
});

test("a backup carries the default page zoom", () => {
  assert.deepEqual(pickSettings({ defaultZoom: 0.8, stray: 1 }), { defaultZoom: 0.8 });
});

import test from "node:test";
import assert from "node:assert/strict";

import { createStartupFailureHandler } from "../startup-failure.mjs";

function harness({ response = 1, dialogFails = false } = {}) {
  const calls = [];
  const handler = createStartupFailureHandler({
    dialog: { showMessageBox: async options => { calls.push(["dialog", options]); if (dialogFails) throw new Error("no display"); return { response }; } },
    shell: { openPath: async path => { calls.push(["open", path]); return ""; } },
    app: { exit: code => calls.push(["exit", code]) },
    profileDir: "C:\profile",
    log: () => {}
  });
  return { calls, handler };
}

test("a startup failure shows a plain message with the error text, then exits to release the lock", async () => {
  const { calls, handler } = harness();
  await handler(new Error("settings exploded"));
  const [kind, options] = calls[0];
  assert.equal(kind, "dialog");
  assert.equal(options.type, "error");
  assert.deepEqual(options.buttons, ["Open profile folder", "Quit"]);
  assert.match(options.detail, /settings exploded/u);
  assert.deepEqual(calls.slice(1), [["exit", 1]]);
});

test("Open profile folder opens the profile, and Squelch still exits afterwards", async () => {
  const { calls, handler } = harness({ response: 0 });
  await handler(new Error("boom"));
  assert.deepEqual(calls.slice(1), [["open", "C:\profile"], ["exit", 1]]);
});

test("even if the dialog cannot be shown, or the error is not an Error, the process exits", async () => {
  const failing = harness({ dialogFails: true });
  await failing.handler("a plain string");
  assert.deepEqual(failing.calls.at(-1), ["exit", 1]);
  const odd = harness();
  await odd.handler(undefined);
  assert.deepEqual(odd.calls.at(-1), ["exit", 1]);
});

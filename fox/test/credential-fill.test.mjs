import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { buildCredentialFillScript } from "../credential-fill.mjs";

test("explicit fill populates visible same-form fields without submitting", () => {
  const dom = new JSDOM('<form><input autocomplete="username"><input type="password"><button>Sign in</button></form>', {
    url: "https://account.example/", runScripts: "outside-only"
  });
  const { document } = dom.window;
  for (const input of document.querySelectorAll("input")) {
    input.getBoundingClientRect = () => ({ width: 140, height: 24 });
  }
  let submitted = false;
  document.querySelector("form").addEventListener("submit", event => { event.preventDefault(); submitted = true; });
  const result = dom.window.eval(buildCredentialFillScript({ username: "alex", password: "secret" }));

  assert.equal(result.filled, true);
  assert.equal(result.usernameFilled, true);
  assert.equal(document.querySelector('[autocomplete="username"]').value, "alex");
  assert.equal(document.querySelector('input[type="password"]').value, "secret");
  assert.equal(submitted, false);
  dom.window.close();
});

test("explicit fill refuses hidden password inputs", () => {
  const dom = new JSDOM('<input type="password" style="display:none">', { url: "https://account.example/", runScripts: "outside-only" });
  const result = dom.window.eval(buildCredentialFillScript({ username: "alex", password: "secret" }));
  assert.equal(result.filled, false);
  assert.equal(result.reason, "no_password_field");
  dom.window.close();
});

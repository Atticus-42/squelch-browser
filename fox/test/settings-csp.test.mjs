import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const here = new URL("../ui/", import.meta.url);

// Settings is the one window that can reveal saved passwords, so a stray injected <script> or <style>
// must not run there: a strict Content-Security-Policy with no inline code or style.
test("settings has a strict Content-Security-Policy and no inline styles or scripts", async () => {
  const html = await readFile(new URL("settings.html", here), "utf8");
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/u.exec(html)?.[1] ?? "";
  assert.match(csp, /default-src 'none'/u);
  assert.match(csp, /script-src 'self'(?:;|$)/u);
  assert.match(csp, /style-src 'self'(?:;|$)/u);
  assert.match(csp, /form-action 'none'/u);
  assert.match(csp, /base-uri 'none'/u);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/u);
  assert.doesNotMatch(html, /<style[\s>]/u, "move styles into settings.css");
  assert.doesNotMatch(html, /\sstyle="/u, "inline style attributes are blocked by the policy");
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/u, "inline scripts are blocked by the policy");
  assert.doesNotMatch(html, /\son[a-z]+="/u, "inline event handlers are blocked by the policy");
  assert.match(html, /<link rel="stylesheet" href="settings\.css">/u);
});

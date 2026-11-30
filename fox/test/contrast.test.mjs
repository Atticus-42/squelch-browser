import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ACCENTS } from "../appearance.mjs";

function luminance(hex) {
  const values = hex.slice(1).match(/../gu).map(value => parseInt(value, 16) / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  return values[0] * .2126 + values[1] * .7152 + values[2] * .0722;
}
function contrast(first, second) {
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}
const tokens = css => Object.fromEntries([...css.matchAll(/--(fox-[a-z-]+):\s*(#[\da-f]{6})/giu)].map(([, name, value]) => [name, value]));

test("theme text tokens meet normal-text contrast on all shared surfaces", async () => {
  const theme = await readFile(new URL("../ui/theme.css", import.meta.url), "utf8");
  const app = await readFile(new URL("../ui/app.css", import.meta.url), "utf8");
  const dark = tokens(theme.slice(0, theme.indexOf("@media")));
  const light = { ...dark, ...tokens(theme.slice(theme.indexOf("@media"), theme.indexOf("/* Shared keyboard"))) };
  const privateTheme = { ...dark, ...tokens(/body\.private\s*\{([^}]+)/u.exec(app)[1]) };
  for (const [name, values] of Object.entries({ dark, light, private: privateTheme })) {
    for (const text of ["fox-text", "fox-muted", "fox-faint"]) {
      for (const background of ["fox-bg", "fox-chrome", "fox-panel", "fox-surface", "fox-surface-hover", "fox-input"]) {
        assert.ok(contrast(values[text], values[background]) >= 4.5, `${name} ${text} on ${background}`);
      }
    }
  }
});

test("every offered accent has readable text on its button background", () => {
  for (const [name, accent] of Object.entries(ACCENTS)) {
    for (const mode of ["dark", "light"]) {
      const ratio = contrast(accent[mode][0], accent[mode][3]);
      assert.ok(ratio >= 4.5, `${name} ${mode}: ${ratio.toFixed(2)}`);
    }
  }
});

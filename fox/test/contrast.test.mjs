import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ACCENTS, accentCss, captionColors, pageBackground, windowBackground } from "../appearance.mjs";

function luminance(hex) {
  const values = hex.slice(1).match(/../gu).map(value => parseInt(value, 16) / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  return values[0] * .2126 + values[1] * .7152 + values[2] * .0722;
}
function contrast(first, second) {
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}
const tokens = css => Object.fromEntries([...css.matchAll(/--(fox-[a-z-]+):\s*(#[\da-f]{6})/giu)].map(([, name, value]) => [name, value]));

const SURFACES = ["fox-bg", "fox-chrome", "fox-panel", "fox-surface", "fox-surface-hover", "fox-input"];
const theme = (await readFile(new URL("../ui/theme.css", import.meta.url), "utf8")).replaceAll("\r\n", "\n");
const app = await readFile(new URL("../ui/app.css", import.meta.url), "utf8");
const dark = tokens(theme.slice(0, theme.indexOf("@media")));
const light = { ...dark, ...tokens(theme.slice(theme.indexOf("@media"), theme.indexOf("/* Shared keyboard"))) };
const themes = { dark, light, private: { ...dark, ...tokens(/body\.private\s*\{([^}]+)/u.exec(app)[1]) } };

// Every theme with every accent. A private window keeps its own violet whatever the accent is.
const looks = [["private", themes.private]];
for (const mode of ["dark", "light"]) {
  for (const [id, accent] of Object.entries(ACCENTS)) {
    const [fill, text, hover, on] = accent[mode];
    looks.push([`${mode} ${id}`, { ...themes[mode], "fox-orange": fill, "fox-orange-light": text, "fox-rust": hover, "fox-on-accent": on }]);
  }
}
function atLeast(minimum, name, look, first, second) {
  const ratio = contrast(look[first], look[second]);
  assert.ok(ratio >= minimum, `${name}: ${first} on ${second} is ${ratio.toFixed(2)}, needs ${minimum}`);
}

test("text is at least 4.5:1 on every shared surface", () => {
  for (const [name, look] of Object.entries(themes)) {
    for (const text of ["fox-text", "fox-muted", "fox-faint", "fox-danger", "fox-ok", "fox-warn"]) {
      for (const surface of SURFACES) atLeast(4.5, name, look, text, surface);
    }
  }
});

test("the edges of fields and buttons are at least 3:1 on every shared surface", () => {
  for (const [name, look] of Object.entries(themes)) {
    for (const surface of SURFACES) atLeast(3, name, look, "fox-control-line", surface);
  }
});

test("all 8 accents work in both modes: text, focus ring, button text and the button's outline", () => {
  assert.equal(Object.keys(ACCENTS).length, 8);
  for (const [name, look] of looks) {
    // The focus ring and other thin lines: the fill itself in the dark, the text shade in the light.
    const line = name.startsWith("light") ? "fox-orange-light" : "fox-orange";
    for (const surface of SURFACES) {
      atLeast(4.5, name, look, "fox-orange-light", surface);
      atLeast(3, name, look, line, surface);
      // A filled button stands out by its ink edge in the light and by its own colour in the dark.
      atLeast(3, name, look, name.startsWith("light") ? "fox-accent-edge" : "fox-orange", surface);
    }
    atLeast(4.5, name, look, "fox-on-accent", "fox-orange");
    atLeast(4.5, name, look, "fox-on-accent", "fox-rust");
    if (name.startsWith("light")) atLeast(3, name, look, "fox-orange", "fox-accent-edge");
  }
});

test("theme.css and the default accent agree", () => {
  for (const [mode, look] of [["dark", dark], ["light", light]]) {
    assert.deepEqual(["fox-orange", "fox-orange-light", "fox-rust", "fox-on-accent"].map(name => look[name]), ACCENTS.fox[mode]);
  }
  assert.match(theme.slice(0, theme.indexOf("@media")), /--fox-accent-line: var\(--fox-orange\);/u);
  assert.match(theme.slice(theme.indexOf("@media")), /--fox-accent-line: var\(--fox-orange-light\);/u);
});

test("the native window colours match the pages drawn over them", () => {
  for (const [isDark, look] of [[true, dark], [false, light]]) {
    assert.equal(windowBackground({ dark: isDark }), look["fox-chrome"]);
    assert.equal(captionColors({ dark: isDark }).color, look["fox-chrome"]);
    assert.ok(contrast(captionColors({ dark: isDark }).symbolColor, look["fox-chrome"]) >= 4.5);
    assert.equal(pageBackground(isDark), look["fox-bg"]);
  }
});

test("a chosen accent or a private window never paints over high contrast colours", () => {
  for (const id of Object.keys(ACCENTS)) {
    if (id === "fox") { assert.equal(accentCss(id), ""); continue; }
    for (const rule of accentCss(id).split("@media").slice(1)) assert.match(rule, /^ \(forced-colors: none\)/u, id);
  }
  const named = block => [...block.matchAll(/--(fox-[a-z-]+):/gu)].map(match => match[1]);
  const colours = Object.keys(dark).filter(name => name !== "fox-accent-line");
  const forced = theme.slice(theme.indexOf("@media (forced-colors: active)"));
  const forcedPrivate = /@media \(forced-colors: active\) \{\s*body\.private \{([^}]+)/u.exec(app)[1];
  for (const name of colours) {
    assert.ok(named(forced).includes(name), `theme.css: ${name}`);
    assert.ok(named(forcedPrivate).includes(name), `private: ${name}`);
  }
});

test("Squelch's own styles name no colours outside the theme, and no glows or gradients", async () => {
  // reader.css has reading themes of its own and toast.css draws the colours it is sent.
  for (const page of ["archive", "bookmarks", "boosts", "coding-tools", "downloads", "error", "focus-settings", "history", "newtab", "settings", "shield-popover", "shield", "welcome"]) {
    const css = await readFile(new URL(`../ui/${page}.css`, import.meta.url), "utf8");
    assert.doesNotMatch(css, /:[^;{}]*(?:#[\da-f]{3,8}\b|rgba?\(|(?:linear|radial)-gradient)/iu, page);
  }
});

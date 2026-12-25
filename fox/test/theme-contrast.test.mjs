import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const uiDir = new URL("../ui/", import.meta.url);

function parseCustomProps(block) {
  const vars = new Map();
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/giu)) {
    vars.set(match[1], match[2].trim());
  }
  return vars;
}

function resolveColor(name, ...maps) {
  let value = null;
  for (const map of maps) {
    if (map.has(name)) {
      value = map.get(name);
      break;
    }
  }
  assert.ok(value, `Expected CSS variable ${name} to be defined`);
  const ref = value.match(/^var\((--[a-z0-9-]+)\)$/iu);
  if (ref) return resolveColor(ref[1], ...maps);
  return value;
}

function relativeLuminance(hex) {
  const clean = hex.replace(/^#/u, "");
  assert.match(clean, /^[0-9a-f]{6}$/iu, `Expected 6-digit hex color, got ${hex}`);
  const channels = [0, 2, 4].map(i => {
    const c = parseInt(clean.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const [light, dark] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (light + 0.05) / (dark + 0.05);
}

test("light-mode accent line color meets WCAG 3:1 non-text contrast against #cfddd6 and white", async () => {
  const themeCss = await readFile(new URL("theme.css", uiDir), "utf8");
  const darkMatch = themeCss.match(/:root\s*\{([^}]+)\}/u);
  const lightMatch = themeCss.match(/@media\s*\(prefers-color-scheme:\s*light\)\s*\{\s*:root\s*\{([^}]+)\}/u);
  assert.ok(darkMatch, "Dark :root block should exist in theme.css");
  assert.ok(lightMatch, "Light-mode :root block should exist in theme.css");

  const darkVars = parseCustomProps(darkMatch[1]);
  const lightVars = parseCustomProps(lightMatch[1]);

  // Dark mode accent line remains unchanged (#fed504).
  assert.equal(resolveColor("--fox-accent-line", darkVars).toLowerCase(), "#fed504");

  // Light mode accent line reaches >= 3:1 against --fox-surface (#cfddd6) and --fox-input (#ffffff).
  const lightLine = resolveColor("--fox-accent-line", lightVars, darkVars);
  const lightSurface = resolveColor("--fox-surface", lightVars, darkVars);
  const lightInput = resolveColor("--fox-input", lightVars, darkVars);
  assert.equal(lightSurface.toLowerCase(), "#cfddd6");
  assert.ok(contrastRatio(lightLine, lightSurface) >= 3, `Expected >= 3:1 contrast for ${lightLine} on ${lightSurface}`);
  assert.ok(contrastRatio(lightLine, lightInput) >= 3, `Expected >= 3:1 contrast for ${lightLine} on ${lightInput}`);
});

test("focus rings in app.css use --fox-accent-line instead of --fox-orange", async () => {
  const appCss = await readFile(new URL("app.css", uiDir), "utf8");
  assert.match(appCss, /button:focus-visible[^{]*\{[^}]*--fox-accent-line/u);
  assert.match(appCss, /#peek-header button:focus-visible\s*\{[^}]*--fox-accent-line/u);
  assert.match(appCss, /#address-form:focus-within\s*\{[^}]*border-color:\s*var\(--fox-accent-line\)/u);
  assert.match(appCss, /#find-input:focus\s*\{[^}]*border-color:\s*var\(--fox-accent-line\)/u);
});

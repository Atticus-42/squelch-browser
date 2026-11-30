// Appearance choices: theme, accent color, density, and when the bookmarks bar shows.
export const THEMES = Object.freeze(["system", "dark", "light"]);
export const DENSITIES = Object.freeze(["compact", "comfortable"]);
export const BOOKMARKS_BAR_MODES = Object.freeze(["always", "newtab", "never"]);

// Each accent has a dark-theme and a light-theme version (the light ones are deeper, for contrast on white).
export const ACCENTS = Object.freeze({
  // The default: the logo yellow. Text on it is near-black; the light-theme "text" shade is a deep gold.
  fox: { name: "Squelch yellow", dark: ["#fed504", "#ffe45c", "#d4b100", "#14110a"], light: ["#f2c500", "#7a6200", "#dcb400", "#14110a"] },
  orange: { name: "Orange", dark: ["#f07a2b", "#ff9a4d", "#c4531a", "#1a0d05"], light: ["#e0661a", "#b9500e", "#b5480f", "#1a0d05"] },
  amber: { name: "Amber", dark: ["#f5a524", "#ffc15e", "#c98410", "#1d1203"], light: ["#c77c02", "#955b00", "#8a5300", "#1a0d05"] },
  rose: { name: "Rose", dark: ["#f25c7a", "#ff8aa0", "#c43d5a", "#1f0a10"], light: ["#d6335a", "#ad1e3d", "#9c1d38", "#ffffff"] },
  violet: { name: "Violet", dark: ["#9b7bff", "#bba4ff", "#7a57e6", "#110a24"], light: ["#7a4fe0", "#5b33c0", "#5230b0", "#ffffff"] },
  blue: { name: "Blue", dark: ["#4c9bff", "#7db6ff", "#2f78d6", "#06111f"], light: ["#1f6fd6", "#1656ad", "#134c99", "#ffffff"] },
  teal: { name: "Teal", dark: ["#2cc5b4", "#63dccf", "#1c9a8c", "#041a17"], light: ["#0d8074", "#0a6e63", "#095f56", "#ffffff"] },
  green: { name: "Green", dark: ["#4cc35a", "#7fd98a", "#34963f", "#06180a"], light: ["#2a8135", "#226b2c", "#1d5c26", "#ffffff"] }
});

export function appearanceOf(settings) {
  const saved = settings?.appearance ?? {};
  const legacyBar = settings?.ui?.showBookmarksBar === false ? "never" : "newtab";
  return {
    theme: THEMES.includes(saved.theme) ? saved.theme : "system",
    accent: Object.hasOwn(ACCENTS, saved.accent) ? saved.accent : "fox",
    density: DENSITIES.includes(saved.density) ? saved.density : "compact",
    bookmarksBar: BOOKMARKS_BAR_MODES.includes(saved.bookmarksBar) ? saved.bookmarksBar : legacyBar
  };
}

export function validAppearance(name, value) {
  if (name === "theme") return THEMES.includes(value);
  if (name === "accent") return Object.hasOwn(ACCENTS, value);
  if (name === "density") return DENSITIES.includes(value);
  if (name === "bookmarksBar") return BOOKMARKS_BAR_MODES.includes(value);
  return false;
}

// CSS that recolors Squelch's own pages for the chosen accent (the default needs none).
export function accentCss(id) {
  const accent = ACCENTS[id];
  if (!accent || id === "fox") return "";
  const vars = ([main, text, deep, on]) => `--fox-orange: ${main}; --fox-orange-light: ${text}; --fox-rust: ${deep}; --fox-on-accent: ${on};`;
  // html:root outranks theme.css's :root, since injected styles lose ties to the page's own.
  return `html:root { ${vars(accent.dark)} } @media (prefers-color-scheme: light) { html:root { ${vars(accent.light)} } }`;
}

// The window color behind Squelch's views, matching the tab strip, so the rounded page frame blends in.
// Colors for Windows' minimize/maximize/close buttons, drawn over the tab strip.
export function captionColors({ dark, isPrivate = false }) {
  if (isPrivate) return { color: "#0f0a17", symbolColor: "#cbbfe0" };
  return dark ? { color: "#110d0b", symbolColor: "#bfae9f" } : { color: "#e4ddd7", symbolColor: "#5e4a3c" };
}

export function windowBackground({ dark, isPrivate = false }) {
  if (isPrivate) return "#0f0a17";
  return dark ? "#110d0b" : "#e4ddd7";
}

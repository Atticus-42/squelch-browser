// Appearance choices: theme, accent color, density, and when the bookmarks bar shows.
export const THEMES = Object.freeze(["system", "dark", "light"]);
export const DENSITIES = Object.freeze(["compact", "comfortable"]);
export const BOOKMARKS_BAR_MODES = Object.freeze(["always", "newtab", "never"]);

// Each accent has a dark-theme and a light-theme version: [fill, text or icon, fill while hovered, text on the fill].
// The fill stays 3:1 against petrol paper; in the light an ink edge (--fox-accent-edge) does that job. The
// text shade stays 4.5:1 on every Squelch surface. fox/test/contrast.test.mjs measures them all.
export const ACCENTS = Object.freeze({
  // The default: the logo yellow. In the light its "text" shade is deep petrol, since no yellow can be read on paper.
  fox: { name: "Squelch yellow", dark: ["#fed504", "#ffe45c", "#ffe45c", "#071011"], light: ["#fed504", "#0d4a50", "#e8c100", "#071011"] },
  orange: { name: "Orange", dark: ["#f07a2b", "#ffa866", "#ff9a4d", "#071011"], light: ["#f07a2b", "#743000", "#e0661a", "#071011"] },
  amber: { name: "Amber", dark: ["#f5a524", "#ffc15e", "#ffc15e", "#071011"], light: ["#f5a524", "#5e3e00", "#e09410", "#071011"] },
  rose: { name: "Rose", dark: ["#f7718b", "#ffa0b2", "#ff8aa0", "#071011"], light: ["#c92a50", "#8a1530", "#ad1e3d", "#ffffff"] },
  violet: { name: "Violet", dark: ["#a78bff", "#c6b4ff", "#bba4ff", "#071011"], light: ["#7a4fe0", "#4a2a9e", "#5b33c0", "#ffffff"] },
  blue: { name: "Blue", dark: ["#5aa3ff", "#94c4ff", "#7db6ff", "#071011"], light: ["#1f6fd6", "#124688", "#1656ad", "#ffffff"] },
  teal: { name: "Teal", dark: ["#2cc5b4", "#63dccf", "#63dccf", "#071011"], light: ["#0d8074", "#074d46", "#0a6e63", "#ffffff"] },
  green: { name: "Green", dark: ["#4cc35a", "#7fd98a", "#7fd98a", "#071011"], light: ["#2a8135", "#174e20", "#226b2c", "#ffffff"] }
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
  // Not in high contrast, where theme.css hands these over to the colours chosen in Windows.
  return `@media (forced-colors: none) { html:root { ${vars(accent.dark)} } } @media (forced-colors: none) and (prefers-color-scheme: light) { html:root { ${vars(accent.light)} } }`;
}

// Colors for Windows' minimize/maximize/close buttons, drawn over the tab strip.
export function captionColors({ dark, isPrivate = false }) {
  if (isPrivate) return { color: "#0f0a17", symbolColor: "#cbbfe0" };
  return dark ? { color: "#0a1819", symbolColor: "#b4c8c2" } : { color: "#b9ccc4", symbolColor: "#2f4a48" };
}

// --fox-scrim in each look (theme.css, app.css): red, green, blue and how much of it covers the window.
const SCRIMS = { dark: [5, 13, 14, .62], light: [30, 56, 54, .45], private: [6, 3, 12, .62] };

// Windows draws those buttons above the command bar's scrim, so while the bar is open they take the colors
// the scrim gives everything around them.
export function dimmedCaptionColors({ dark, isPrivate = false }) {
  const [red, green, blue, cover] = SCRIMS[isPrivate ? "private" : dark ? "dark" : "light"];
  const under = hex => `#${[red, green, blue].map((channel, index) => {
    const own = Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16);
    return Math.round(channel * cover + own * (1 - cover)).toString(16).padStart(2, "0");
  }).join("")}`;
  const { color, symbolColor } = captionColors({ dark, isPrivate });
  return { color: under(color), symbolColor: under(symbolColor) };
}

// The window color behind Squelch's views, matching the tab strip (--fox-chrome), so the rounded page
// frame blends in.
export function windowBackground({ dark, isPrivate = false }) {
  return captionColors({ dark, isPrivate }).color;
}

// What Squelch's own pages (Settings, History and so on) show before their styles load: --fox-bg.
export function pageBackground(dark) {
  return dark ? "#112729" : "#dde8e2";
}

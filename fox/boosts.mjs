import { siteOf } from "./content-blocker.mjs";

export const MAX_BOOST_CSS = 10000;
export const MAX_ZAPS = 100;
export const DEFAULT_BOOST = Object.freeze({ enabled: true, font: "default", size: 100, colors: "default", css: "", zaps: [] });
const FONTS = Object.freeze({
  sans: 'system-ui, "Segoe UI", sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'Consolas, "Cascadia Code", monospace',
  readable: 'Verdana, "Segoe UI", Arial, sans-serif'
});
const COLORS = Object.freeze({ dark: ["#202124", "#e8eaed", "#a8c7fa"], sepia: ["#f4ecd8", "#392e21", "#704312"], contrast: ["#000000", "#ffffff", "#ffff00"] });

export function boostSite(url) {
  try { const value = new URL(url); return /^https?:$/u.test(value.protocol) ? siteOf(value.hostname) : ""; } catch { return ""; }
}

// Only the selector grammar produced by selectorFor is accepted from pages or imported settings.
export function validZap(value) {
  if (typeof value !== "string" || !value || value.length > 2048) return false;
  const ident = String.raw`(?:[a-zA-Z0-9_-]|\\[0-9a-fA-F]{1,6} )+`;
  return new RegExp(`^(?:(?:${ident})?(?:[#.]${ident})*|${ident})(?::nth-of-type\\([1-9][0-9]*\\))?(?: > (?:(?:${ident})?(?:[#.]${ident})*|${ident})(?::nth-of-type\\([1-9][0-9]*\\))?)*$`, "u").test(value)
    && !/^(html|body)$/iu.test(value);
}

export function cleanBoost(input) {
  const value = input && typeof input === "object" ? input : {};
  return {
    enabled: value.enabled !== false,
    font: Object.hasOwn(FONTS, value.font) ? value.font : "default",
    size: Number.isFinite(value.size) ? Math.min(130, Math.max(90, Math.round(value.size))) : 100,
    colors: Object.hasOwn(COLORS, value.colors) ? value.colors : "default",
    css: typeof value.css === "string" ? value.css.slice(0, MAX_BOOST_CSS).replace(/\0/gu, "") : "",
    zaps: [...new Set((Array.isArray(value.zaps) ? value.zaps : []).filter(validZap))].slice(0, MAX_ZAPS)
  };
}

export function cleanBoosts(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  return Object.fromEntries(Object.entries(input).filter(([site]) => site && boostSite(`https://${site}/`) === site)
    .slice(0, 500).map(([site, value]) => [site, cleanBoost(value)]));
}

export function buildBoostCss(input) {
  const boost = cleanBoost(input);
  if (!boost.enabled) return "";
  const rules = [];
  if (boost.font !== "default") rules.push(`:root, body, body :where(p, a, span, div, li, h1, h2, h3, h4, h5, h6, input, textarea, select, button) { font-family: ${FONTS[boost.font]} !important; }`);
  if (boost.font === "readable") rules.push("body { line-height: 1.7 !important; letter-spacing: .02em !important; }");
  if (boost.size !== 100) rules.push(`:root { font-size: ${boost.size}% !important; } body { font-size: inherit !important; }`);
  if (boost.colors !== "default") {
    const [bg, fg, link] = COLORS[boost.colors];
    rules.push(`:root { color-scheme: ${boost.colors === "sepia" ? "light" : "dark"} !important; } html, body, body :where(div, section, article, aside, header, footer, nav, main, p, li, table, tr, td, th, input, textarea, select, button) { background-color: ${bg} !important; color: ${fg} !important; border-color: ${fg} !important; } body :where(a, a *) { color: ${link} !important; }`);
  }
  // insertCSS receives text directly; HTML, including closing style tags, is never parsed.
  // Resource-loading CSS is excluded so a customization cannot contact another service.
  const decoded = boost.css.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\\([0-9a-f]{1,6})\s?|\\([^\n\r])/giu, (_all, hex, char) => hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : char);
  if (!/@import\b|url\s*\(|(?:image|image-set)\s*\(/iu.test(decoded)) rules.push(boost.css);
  // Separate sheets in the runtime keep unfinished custom CSS from swallowing zap rules.
  return rules.filter(Boolean).join("\n");
}

export function buildZapCss(input) {
  const boost = cleanBoost(input);
  return boost.enabled ? boost.zaps.map(selector => `${selector} { display: none !important; }`).join("\n") : "";
}

// Self-contained so the same tested logic can run in the page's isolated world.
export function selectorFor(element) {
  if (!element || element.nodeType !== 1 || ["HTML", "BODY"].includes(element.tagName)) return "";
  const doc = element.ownerDocument;
  const escape = text => [...text].map((char, index) => /[a-zA-Z0-9_-]/u.test(char)
    && !(/[0-9]/u.test(char) && (index === 0 || (index === 1 && text[0] === "-")))
    && !(char === "-" && text.length === 1) ? char : `\\${char.codePointAt(0).toString(16)} `).join("");
  const stable = text => text.length < 80 && !/^(?:css-|sc-|jsx-|react-|ember\d)|[a-f0-9]{8,}|[a-zA-Z]{3,}[0-9][a-zA-Z0-9]{5,}|[_-][a-zA-Z0-9]{8,}$/u.test(text);
  const unique = selector => { try { const hits = doc.querySelectorAll(selector); return hits.length === 1 && hits[0] === element; } catch { return false; } };
  let path = "";
  for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
    const tag = node.localName.toLowerCase();
    let part = tag;
    if (node.id && stable(node.id)) {
      const id = `#${escape(node.id)}`;
      if (doc.querySelectorAll(id).length === 1) {
        path = path ? `${id} > ${path}` : id;
        if (unique(path)) return path;
      }
    }
    const classes = [...node.classList].filter(stable).slice(0, 3);
    if (classes.length) {
      part += classes.map(name => `.${escape(name)}`).join("");
      const candidate = path ? `${part} > ${path}` : part;
      if (unique(candidate)) return candidate;
    }
    const peers = node.parentElement ? [...node.parentElement.children].filter(sibling => sibling.localName === node.localName) : [node];
    if (peers.length > 1) part += `:nth-of-type(${peers.indexOf(node) + 1})`;
    path = path ? `${part} > ${path}` : part;
    if (unique(path)) return path;
  }
  return "";
}

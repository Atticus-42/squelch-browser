const ALLOWED_TAGS = new Set([
  "P", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "DL", "DT", "DD", "BLOCKQUOTE", "PRE", "CODE", "EM",
  "STRONG", "B", "I", "U", "S", "MARK", "SMALL", "SUB", "SUP", "A", "IMG", "FIGURE", "FIGCAPTION", "PICTURE", "BR",
  "HR", "SPAN", "DIV", "SECTION", "ARTICLE", "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TH", "TD", "CAPTION", "ABBR",
  "CITE", "Q", "TIME", "DEL", "INS", "KBD", "SAMP", "VAR"
]);
// Removed together with everything inside them.
const DROP_WITH_CONTENT = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "FORM", "INPUT", "BUTTON", "SELECT",
  "TEXTAREA", "SVG", "MATH", "TEMPLATE", "NOSCRIPT", "LINK", "META", "BASE", "FRAME", "FRAMESET", "AUDIO", "VIDEO", "SOURCE", "CANVAS"]);
const ALLOWED_ATTRIBUTES = new Set(["href", "src", "alt", "title", "colspan", "rowspan", "datetime", "cite"]);

function safeUrl(value, { image = false } = {}) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
    if (image && url.protocol === "data:" && /^data:image\/(png|jpe?g|gif|webp|avif);/iu.test(value)) return value;
  } catch {
    // Relative or malformed: dropped.
  }
  return null;
}

function clean(node) {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === 3) continue;
    if (child.nodeType !== 1) {
      child.remove();
      continue;
    }
    const tag = child.tagName.toUpperCase();
    if (DROP_WITH_CONTENT.has(tag)) {
      child.remove();
      continue;
    }
    clean(child);
    if (!ALLOWED_TAGS.has(tag)) {
      child.replaceWith(...child.childNodes);
      continue;
    }
    for (const attribute of [...child.attributes]) {
      const name = attribute.name.toLowerCase();
      if (!ALLOWED_ATTRIBUTES.has(name)) {
        child.removeAttribute(attribute.name);
      } else if (name === "href" || name === "src" || name === "cite") {
        const url = safeUrl(attribute.value, { image: tag === "IMG" && name === "src" });
        if (url) child.setAttribute(attribute.name, url);
        else child.removeAttribute(attribute.name);
      }
    }
    if (tag === "IMG" && !child.getAttribute("src")) child.remove();
    if (tag === "A") child.setAttribute("rel", "noreferrer");
  }
}

// Parses untrusted article HTML and returns a <body> holding only safe content.
export function sanitizeArticleHtml(html, DOMParserImpl = globalThis.DOMParser) {
  const doc = new DOMParserImpl().parseFromString(`<!doctype html><body>${String(html ?? "")}</body>`, "text/html");
  clean(doc.body);
  return doc.body;
}

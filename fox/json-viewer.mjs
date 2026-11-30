// The JSON viewer's pure parts. The page preload cannot import files, so each function that it
// needs is self-contained and `JSON_VIEWER_SOURCE` carries their text to it.

export const MAX_JSON_BYTES = 8 * 1024 * 1024;

export function isJsonContentType(type) {
  return /^(application|text)\/([\w.-]+\+)?json\b/iu.test(String(type ?? "").trim());
}

// Parses a response body. A byte-order mark and surrounding whitespace are fine; huge bodies are left alone.
export function parseJsonText(text, maxBytes = 8 * 1024 * 1024) {
  let source = String(text ?? "");
  if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
  if (source.length > maxBytes) return { ok: false, tooLarge: true, error: "This response is too large to show as a tree." };
  if (!source.trim()) return { ok: false, error: "The response is empty." };
  try {
    return { ok: true, value: JSON.parse(source) };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? "Not valid JSON").slice(0, 300) };
  }
}

// "3 keys", "1 item" for objects and arrays; "" for plain values.
export function jsonSummary(value) {
  if (Array.isArray(value)) return `${value.length} ${value.length === 1 ? "item" : "items"}`;
  if (value && typeof value === "object") {
    const count = Object.keys(value).length;
    return `${count} ${count === 1 ? "key" : "keys"}`;
  }
  return "";
}

// The path to a value, like $.users[0]["first name"].
export function jsonPath(parts) {
  return parts.reduce((path, part) => (typeof part === "number" ? `${path}[${part}]` : /^[A-Za-z_$][\w$]*$/u.test(part) ? `${path}.${part}` : `${path}[${JSON.stringify(part)}]`), "$");
}

export const formatJson = (value, indent = 2) => JSON.stringify(value, null, indent);

export const JSON_VIEWER_SOURCE = `${parseJsonText}
${jsonSummary}
${jsonPath}
return { parseJsonText, jsonSummary, jsonPath };`;

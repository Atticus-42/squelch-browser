// Pop-up rules from Adblock Plus / uBlock Origin filter lists: the ones that carry the $popup option.
// They decide whether a page may open a new tab or window and are never applied to subresources
// (the network blocker in content-blocker.mjs skips every rule with a $popup option).

const MAX_PATTERN = 300;
const MAX_URL = 2048;
// Options a pop-up rule may carry besides "popup". Anything else (script, image, redirect, csp, ...)
// means the rule is about something else, and the whole rule is skipped.
const THIRD_PARTY = new Set(["third-party", "3p"]);
const FIRST_PARTY = new Set(["~third-party", "~3p", "first-party", "1p"]);
const IGNORED = new Set(["important", "match-case"]);
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/u;

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ""; }
}

function underDomain(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

// An Adblock Plus pattern as a regular expression: "||" anchors at a host label, "|" at the start or
// end, "*" is anything, and "^" is a separator (anything but a letter, digit, or _ - . %).
function compilePattern(pattern) {
  let rest = pattern;
  let start = "";
  if (rest.startsWith("||")) { start = "^[a-z][a-z0-9+.-]*:\\/\\/(?:[^/?#]*\\.)?"; rest = rest.slice(2); }
  else if (rest.startsWith("|")) { start = "^"; rest = rest.slice(1); }
  let end = "";
  if (rest.endsWith("|")) { end = "$"; rest = rest.slice(0, -1); }
  if (rest.length > MAX_PATTERN || /[\s]/u.test(rest)) return null;
  const body = rest.replace(/[.+?${}()|[\]\\/]/gu, "\\$&").replace(/\*+/gu, ".*").replace(/\^/gu, "(?:[^a-zA-Z0-9_.%-]|$)");
  try {
    return new RegExp(`${start}${body}${end}`, "iu");
  } catch {
    return null;
  }
}

// One filter line, or null when it is not a usable pop-up rule.
export function parsePopupRule(raw) {
  const line = String(raw ?? "").trim();
  if (!line || line.startsWith("!") || line.startsWith("[") || line.includes("##") || line.includes("#@#") || line.includes("#?#")) return null;
  const exception = line.startsWith("@@");
  const rule = exception ? line.slice(2) : line;
  const split = rule.lastIndexOf("$");
  if (split < 0) return null;
  const pattern = rule.slice(0, split);
  const optionText = rule.slice(split + 1).toLowerCase();
  if (!/^[a-z0-9~_,=.|*:-]+$/u.test(optionText) || !optionText.split(",").includes("popup")) return null;
  // Regular-expression rules ("/.../") are not supported.
  if (pattern.startsWith("/") && pattern.endsWith("/") && pattern.length > 1) return null;
  let thirdParty = null;
  const include = [];
  const exclude = [];
  for (const option of optionText.split(",")) {
    if (option === "popup" || IGNORED.has(option)) continue;
    if (THIRD_PARTY.has(option)) thirdParty = true;
    else if (FIRST_PARTY.has(option)) thirdParty = false;
    else if (option.startsWith("domain=")) {
      for (const entry of option.slice(7).split("|")) {
        const negated = entry.startsWith("~");
        const domain = negated ? entry.slice(1) : entry;
        if (!DOMAIN.test(domain)) return null;
        (negated ? exclude : include).push(domain);
      }
    } else return null;
  }
  // A rule with no pattern means "any pop-up", which is only sensible on named pages.
  if ((!pattern || pattern === "*") && !include.length) return null;
  const re = !pattern || pattern === "*" ? null : compilePattern(pattern);
  if (pattern && pattern !== "*" && !re) return null;
  return { exception, re, thirdParty, include, exclude };
}

// `siteOf` gives a host's registrable domain (for the third-party option).
export function createPopupMatcher({ blocks = [], allows = [] } = {}, { siteOf = host => host } = {}) {
  const applies = (rule, url, targetHost, openerUrl, openerHost) => {
    if (rule.re && !rule.re.test(url)) return false;
    if (rule.thirdParty !== null && openerHost) {
      const third = siteOf(targetHost) !== siteOf(openerHost);
      if (third !== rule.thirdParty) return false;
    }
    if (rule.include.length || rule.exclude.length) {
      if (!openerHost) return false;
      if (rule.include.length && !rule.include.some(domain => underDomain(openerHost, domain))) return false;
      if (rule.exclude.some(domain => underDomain(openerHost, domain))) return false;
    }
    return true;
  };
  return {
    size: blocks.length,
    exceptionSize: allows.length,
    // "block", "allow" (an @@ exception wins), or null when no rule speaks for this pop-up.
    evaluate(url, openerUrl = "") {
      const target = String(url ?? "");
      if (!target || target.length > MAX_URL) return null;
      const targetHost = hostOf(target);
      if (!targetHost) return null;
      const openerHost = hostOf(openerUrl);
      if (allows.some(rule => applies(rule, target, targetHost, openerUrl, openerHost))) return "allow";
      return blocks.some(rule => applies(rule, target, targetHost, openerUrl, openerHost)) ? "block" : null;
    }
  };
}

// The strongest verdict from several matchers: any exception allows, otherwise any block blocks.
export function evaluatePopupRules(matchers, url, openerUrl) {
  let verdict = null;
  for (const matcher of matchers) {
    const result = matcher?.evaluate(url, openerUrl);
    if (result === "allow") return "allow";
    if (result === "block") verdict = "block";
  }
  return verdict;
}

// Reads the text of filter lists before the blocking engine sees it: leaves out the parts meant for other
// browsers, finds the files a list is split into, and keeps only the rules the engine reads correctly.

// What the !#if lines of uBlock Origin's lists may ask about. Squelch is a desktop Chromium browser that
// can't rewrite pages on their way in. A condition with any other name leaves its part out.
const CONDITIONS = new Map(Object.entries({
  true: true, false: false, env_chromium: true, env_firefox: false, env_safari: false, env_edge: false, env_mobile: false, env_mv3: false,
  ext_ublock: true, ext_ubol: false, ext_abp: false, ext_devbuild: false, adguard: false, cap_html_filtering: false, cap_user_stylesheet: true
}));

// true, false, or null when the condition can't be read.
function readCondition(text) {
  let unknown = false;
  const value = text.split("||").map(side => side.split("&&").map(part => {
    const [, not, name] = /^\s*(!?)\s*(\w+)\s*$/u.exec(part) ?? [];
    if (!CONDITIONS.has(name)) unknown = true;
    return CONDITIONS.get(name) !== Boolean(not);
  }).every(Boolean)).some(Boolean);
  return unknown ? null : value;
}

// The list without its !#if lines and without the parts they switch off.
export function applyConditions(text) {
  const kept = [];
  const open = []; // one entry per !#if around the current line: { outside, value, on }
  let on = true;
  for (const line of String(text).split("\n")) {
    const directive = /^!#(if|else|endif)\b(.*)$/u.exec(line.trim());
    if (!directive) {
      if (on) kept.push(line);
    } else if (directive[1] === "if") {
      const value = readCondition(directive[2]);
      open.push({ outside: on, value });
      on = on && value === true;
    } else if (open.length) {
      const { outside, value } = open.at(-1);
      if (directive[1] === "else") on = outside && value === false;
      else {
        open.pop();
        on = outside;
      }
    }
  }
  return kept.join("\n");
}

const INCLUDE = /^!#include\s+(\S+)\s*$/u;
const PLAIN_FILE = /^[a-z0-9][a-z0-9_-]*\.txt$/iu;

// Names of the files a list pulls in. Only plain names count: files next to the list, never another address.
export function includedFiles(text) {
  const names = applyConditions(text).split("\n").map(line => INCLUDE.exec(line.trim())?.[1]).filter(name => PLAIN_FILE.test(name ?? ""));
  return [...new Set(names)];
}

// The list with each included file's text in its place. parts: file name -> text; a missing one adds nothing.
export function expandIncludes(text, parts) {
  return text.split("\n").map(line => {
    const name = INCLUDE.exec(line.trim())?.[1];
    return name === undefined ? line : parts.get(name) ?? "";
  }).join("\n");
}

const HIDING_RULE = /#@?[$%?]{0,2}#/u;
// Options that decide whether a request is blocked and that the engine reads the way the lists mean them.
// Everything else drops the rule: some do another job (redirect, csp, removeparam, replace), some the engine
// takes for something else ("to" for the asking site), and with some it reads the whole line as a pattern.
const OPTIONS = new Set([
  "script", "image", "stylesheet", "css", "xmlhttprequest", "xhr", "subdocument", "frame", "ping", "beacon", "media", "font", "other", "websocket",
  "object", "object-subrequest", "document", "doc", "all", "third-party", "3p", "first-party", "1p", "domain", "from", "denyallow", "important",
  "match-case", "badfilter", "generichide", "ghide", "specifichide", "shide", "elemhide", "ehide"
]);
// Options that narrow a rule further. On an exception they are widened, because losing the exception could
// block something a site needs; a blocking rule with one is dropped.
const WIDENED = new Map([["method", null], ["strict1p", "1p"], ["strict3p", null]]);
// Options with a list of sites. No other option the engine gets has a value.
const SITE_OPTIONS = new Set(["domain", "from", "denyallow"]);
const PLAIN_SITE = /^~?[\p{L}\p{N}_.*-]+$/u;

// Where a rule's options start: the first "$" with an option after it, so a "$" inside an option's own
// value or at the end of a /pattern/ isn't taken for it.
const OPTIONS_START = /\$(?=~?[a-z][\w-]*(?:=|,|$))/iu;

export function ruleOptions(rule) {
  const at = rule.search(OPTIONS_START);
  return at < 0 ? { pattern: rule, options: [] } : { pattern: rule.slice(0, at), options: rule.slice(at + 1).split(",") };
}

// Is this an option the engine reads correctly, value included? It can't take patterns among the sites:
// with a "$" in one, it reads the whole rule as a single pattern.
function readable(option) {
  const name = optionName(option);
  if (!OPTIONS.has(name)) return false;
  if (!SITE_OPTIONS.has(name)) return !option.includes("=");
  return option.includes("=") && option.slice(option.indexOf("=") + 1).split("|").every(site => PLAIN_SITE.test(site));
}

// The same option for an exception, without what would keep the engine from reading it: a string, null for
// an option that can go, or undefined when the exception can't be kept. Of its sites it keeps the ones named
// plainly: without any it would let an ad host through everywhere.
function widened(option) {
  const name = optionName(option);
  if (WIDENED.has(name)) return WIDENED.get(name);
  if (readable(option)) return option;
  if (!SITE_OPTIONS.has(name) || name === "denyallow") return undefined;
  const plain = option.slice(option.indexOf("=") + 1).split("|").filter(site => PLAIN_SITE.test(site));
  return plain.some(site => !site.startsWith("~")) ? `${name}=${plain.join("|")}` : undefined;
}

const optionName = option => option.split("=")[0].replace(/^~/u, "").toLowerCase();

// The network rule on this line as the engine should get it, or null when it must not get it.
export function networkRule(line) {
  const rule = String(line).trim();
  if (!rule || rule.startsWith("!") || rule.startsWith("[") || HIDING_RULE.test(rule)) return null;
  const { pattern, options } = ruleOptions(rule);
  if (options.every(readable)) return rule;
  if (!rule.startsWith("@@")) return null;
  const wider = options.map(widened);
  if (wider.includes(undefined)) return null;
  const kept = [...new Set(wider.filter(Boolean))];
  return kept.length ? `${pattern}$${kept.join(",")}` : pattern;
}

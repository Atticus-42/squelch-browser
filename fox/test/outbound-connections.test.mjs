import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { OUTBOUND_CONNECTIONS, outboundHosts } from "../outbound-connections.mjs";

const foxDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set(["test", "e2e", "vendor", "assets", "node_modules"]);

function sourceFiles(dir) {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return SKIP_DIRS.has(name) ? [] : sourceFiles(path);
    return /\.(mjs|cjs)$/u.test(name) ? [path] : [];
  });
}

// Code that talks to the network: fetch(...), net.fetch(...), net.request(...), or a fetch passed in as
// fetchImpl / fetchImage (the modules take it as a parameter so tests can fake it).
const NETWORK_CALL = /\b(?:fetch|fetchImpl|fetchImage|net\.request|net\.fetch)\s*\(/u;
const withoutComments = text => text.replace(/\/\*[\s\S]*?\*\//gu, "").split(/\r?\n/u).filter(line => !/^\s*\/\//u.test(line)).join("\n");
// Hosts that are spelled out in a file that also fetches, but are not requests Squelch makes:
// the base a relative address is resolved against, the XML namespace, and a page opened in a tab
// (the Chrome Web Store start page) which is browsing, not a request Squelch makes itself.
const NOT_REQUESTS = new Set(["www.youtube.com", "old.reddit.com", "www.w3.org", "chromewebstore.google.com"]);

test("every hard-coded https host in a file that makes network calls is in the outbound list", () => {
  const known = outboundHosts();
  const missing = [];
  // Files that call the network, plus the ones the list points at (a module can hold the addresses
  // while another one, like the video downloader, does the fetching).
  const listed = new Set(OUTBOUND_CONNECTIONS.flatMap(item => item.files.map(file => join(foxDir, file))));
  for (const file of sourceFiles(foxDir)) {
    const text = withoutComments(readFileSync(file, "utf8"));
    if (!NETWORK_CALL.test(text) && !listed.has(file)) continue;
    for (const [, host] of text.matchAll(/https:\/\/([a-z0-9][a-z0-9.-]*\.[a-z]{2,})/giu)) {
      if (!known.has(host.toLowerCase()) && !NOT_REQUESTS.has(host.toLowerCase())) missing.push(`${relative(foxDir, file).replaceAll("\\", "/")}: ${host}`);
    }
  }
  assert.deepEqual(missing, [], "Add these hosts to fox/outbound-connections.mjs (with the setting that turns each off)");
});

test("every listed host is still in the source files it points at", () => {
  for (const item of OUTBOUND_CONNECTIONS) {
    const text = item.files.map(file => readFileSync(join(foxDir, file), "utf8")).join("\n");
    for (const host of item.hosts) assert.ok(text.includes(`https://${host}`), `${item.id}: ${host} is no longer in ${item.files.join(", ")}`);
  }
});

test("each entry says why, when and how to turn it off, and ids are unique", () => {
  const ids = OUTBOUND_CONNECTIONS.map(item => item.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const item of OUTBOUND_CONNECTIONS) {
    for (const field of ["purpose", "when", "off"]) assert.ok(typeof item[field] === "string" && item[field].length > 10, `${item.id}.${field}`);
    assert.ok(Array.isArray(item.hosts) && Array.isArray(item.files) && item.files.length > 0, item.id);
    assert.equal(typeof item.defaultOn, "boolean", item.id);
    assert.ok(["both", "private", "public"].includes(item.editions), item.id);
  }
});

test("the settings named as off switches exist in the app's preferences", () => {
  const main = readFileSync(join(foxDir, "main.mjs"), "utf8");
  const youtube = readFileSync(join(foxDir, "youtube-tools.mjs"), "utf8");
  for (const key of ["sponsorBlock", "searchSuggestions", "waybackOffer", "jumpListFrequent", "jumpListClosed", "contentBlocking", "cookieBanners", "overlayBlocker", "popupBlocker"]) {
    assert.ok(new RegExp(String.raw`\b${key}: (?:true|false)`, "u").test(main), key);
  }
  assert.match(youtube, /youtubeDislikes: true/u);
});

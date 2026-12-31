import assert from "node:assert/strict";
import test from "node:test";

import { applyConditions, includedFiles, networkRule } from "../ad-rules-text.mjs";

const lines = text => text.split("\n").filter(Boolean);

test("keeps the parts of a list meant for a desktop Chromium browser and drops the others", () => {
  const text = ["a", "!#if env_firefox", "firefox", "!#endif", "!#if env_chromium", "chromium", "!#endif", "!#if !env_mobile", "desktop", "!#endif", "!#if env_mobile", "mobile", "!#else", "not-mobile", "!#endif", "z"].join("\n");
  assert.deepEqual(lines(applyConditions(text)), ["a", "chromium", "desktop", "not-mobile", "z"]);
});

test("a part inside a dropped part stays dropped", () => {
  const text = ["!#if env_firefox", "!#if env_chromium", "x", "!#else", "y", "!#endif", "z", "!#endif", "end"].join("\n");
  assert.deepEqual(lines(applyConditions(text)), ["end"]);
});

test("reads conditions joined with && and ||, and drops a part whose condition it doesn't know", () => {
  const part = condition => lines(applyConditions(`!#if ${condition}\nx\n!#endif`)).length === 1;
  assert.equal(part("env_chromium && !env_mobile"), true);
  assert.equal(part("env_firefox || env_chromium"), true);
  assert.equal(part("env_firefox && env_chromium"), false);
  assert.equal(part("env_firefox || env_chromium && env_mobile"), false);
  assert.equal(part("something_new"), false);
  assert.equal(part("!something_new"), false);
  assert.equal(part("(env_chromium)"), false, "brackets aren't read, so the part is left out");
});

test("copes with Windows line endings and a missing end", () => {
  assert.deepEqual(lines(applyConditions("a\r\n!#if env_firefox\r\nb\r\n!#endif\r\nc\r\n")).map(line => line.trim()), ["a", "c"]);
  assert.deepEqual(lines(applyConditions("a\n!#if env_firefox\nb")), ["a"]);
  assert.deepEqual(lines(applyConditions("a\n!#endif\nb")), ["a", "b"]);
});

test("finds the files a list includes, only plain names next to it, only in the parts that apply", () => {
  const text = "!#include filters-2026.txt\n!#include ../other.txt\n!#include https://bad.example/x.txt\n!#include a/b.txt\n!#include filters-2026.txt\n!#if env_mobile\n!#include filters-mobile.txt\n!#endif\n!#include ubo-link-shorteners.txt\r\n";
  assert.deepEqual(includedFiles(text), ["filters-2026.txt", "ubo-link-shorteners.txt"]);
});

test("passes on rules the engine reads correctly, unchanged", () => {
  for (const rule of ["||ads.example^", "@@||cdn.example^$script,domain=a.com|~b.a.com", "/banner/ads.js?", "||x.example^$third-party,~image", "/^https:\\/\\/[a-z]{8}\\.com\\/$/$script,3p,match-case", "/ad[0-9]+$/", "||x.example^$badfilter", "@@||site.example^$document", "@@||site.example^$ghide", "*$image,denyallow=a.com,domain=b.com", "||x.example^$important"]) {
    assert.equal(networkRule(rule), rule, rule);
  }
});

test("drops rules with options the engine misreads or that do something other than block", () => {
  for (const rule of [
    "/^https:\\/\\/[0-9a-z]{6,12}\\.(?:com|de|in)(?:\\/[a-z]{2,10}){1,3}(?:\\?id=\\d+)?$/$script,xhr,3p,match-case,from=~edu|~gov,to=com|de|in,ipaddress=/^64\\.120\\.116\\.15[34]$/",
    "/x{20}$/$script,3p,header=X-Request-ID:/^[0-9a-f]{32}$/",
    "||x.example^$to=com", "||x.example^$redirect=noopjs", "||x.example^$script,redirect-rule=noopjs", "||x.example^$csp=script-src 'none'",
    "||x.example^$removeparam=utm", "||x.example^$replace=/a/b/", "||x.example^$popup", "@@||x.example^$cname", "||x.example^$inline-script",
    "||x.example^$brand-new-option", "||x.example^$script,brand_new=1", "||x.example^$rewrite=abp-resource:blank-js", "||x.example^$urlskip=?u", "||x.example^$method=post", "||x.example/a$b", "/x$/$newer=/a$/"
  ]) assert.equal(networkRule(rule), null, rule);
});

test("an exception that only applies to some requests of a kind is widened rather than lost", () => {
  assert.equal(networkRule("@@||x.example/a.js$xhr,1p,strict1p,method=get"), "@@||x.example/a.js$xhr,1p");
  // Two hosts of one site are "strict third party" to each other, but not "third party".
  assert.equal(networkRule("@@||x.example/api$xhr,strict3p"), "@@||x.example/api$xhr");
  assert.equal(networkRule("@@||x.example/api$method=get"), "@@||x.example/api");
});

test("reads the values of options too: a pattern among the sites is something the engine can't take", () => {
  for (const rule of ["/^https:\\/\\/[a-z]{6}\\.com\\/$/$script,from=/com|de|in$/", "||x.example^$domain=a.com|/b\\d+\\.com/", "||x.example^$domain=~/b$/", "||x.example^$domain=", "||x.example^$domain", "||x.example^$script=a$/"]) assert.equal(networkRule(rule), null, rule);
  for (const rule of ["||x.example^$domain=a.com|~b.a.com|c.*|xn--bcher-kva.example|bücher.example", "||x.example^$3p,denyallow=a.com|b.com,from=c.com"]) assert.equal(networkRule(rule), rule, rule);
  assert.equal(networkRule("@@||x.example^$script,domain=a.com|/b\\d+\\.com/"), "@@||x.example^$script,domain=a.com", "an exception keeps the sites it names plainly");
  assert.equal(networkRule("@@||x.example^$script,domain=/b\\d+\\.com/"), null, "and is never widened to every site");
});

test("comments, headings and hiding rules are not network rules", () => {
  for (const line of ["", "! note", "[Adblock Plus 2.0]", "example.com##.ad", "##.ad", "example.com#@#.ad", "example.com#?#.ad:has(x)", "example.com##+js(set, a, 1)", "example.com#$#body{}", "example.com##^script"]) assert.equal(networkRule(line), null, line);
});

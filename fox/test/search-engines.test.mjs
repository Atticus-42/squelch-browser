import test from "node:test";
import assert from "node:assert/strict";

import { cleanKeywords, isSearchPage, keywordSearch, resolveInput, searchPrefs } from "../search-engines.mjs";

test("uses the chosen search engine and falls back to DuckDuckGo", () => {
  const google = searchPrefs({ search: { engine: "google" } });
  assert.equal(resolveInput("red fox", google).href, "https://www.google.com/search?q=red%20fox");
  assert.equal(resolveInput("example.com", google).href, "https://example.com/");
  assert.equal(searchPrefs({ search: { engine: "nope" } }).engine.id, "duckduckgo");
});

test("keyword searches: 'yt fox' and '@yt fox' search YouTube; unknown words search normally", () => {
  const prefs = searchPrefs({});
  assert.equal(resolveInput("yt red fox", prefs).href, "https://www.youtube.com/results?search_query=red%20fox");
  assert.equal(resolveInput("@w Red Fox", prefs).href, "https://en.wikipedia.org/wiki/Special:Search?search=Red%20Fox");
  assert.equal(resolveInput("yt", prefs).href, "https://duckduckgo.com/?q=yt", "a keyword alone is just a search");
  assert.equal(resolveInput("fox den", prefs).href, "https://duckduckgo.com/?q=fox%20den");
  assert.equal(keywordSearch("gh electron", prefs.keywords).name, "GitHub");
  assert.equal(isSearchPage("https://www.youtube.com/results?search_query=x", prefs), true);
  assert.equal(isSearchPage("https://www.youtube.com/watch?v=x", prefs), false);
});

test("keeps only valid custom keywords", () => {
  assert.deepEqual(cleanKeywords([
    { keyword: "@IMDB", name: "IMDb", url: "https://www.imdb.com/find?q=%s" },
    { keyword: "imdb", name: "Duplicate", url: "https://x.example/?q=%s" },
    { keyword: "bad", name: "No slot", url: "https://x.example/" },
    { keyword: "js", name: "Script", url: "javascript:alert('%s')" },
    { keyword: "two words", name: "Spaces", url: "https://x.example/?q=%s" }
  ]), [{ keyword: "imdb", name: "IMDb", url: "https://www.imdb.com/find?q=%s" }]);
});

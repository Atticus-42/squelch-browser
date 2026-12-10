import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// The YouTube ad remover runs in the page's own world, so it lives inside the sandboxed preload
// (which can't import files) between two markers. Each test runs it in a fresh context with its own
// JSON, Response and XMLHttpRequest, the way it runs in a page.
const source = readFileSync(new URL("../preload-page-tools.cjs", import.meta.url), "utf8");
const block = source.slice(source.indexOf("/* youtube-ads:start */"), source.indexOf("/* youtube-ads:end */"));
assert.ok(block.includes("function blockYouTubeAds"), "the ad remover is in the preload");

function page() {
  const context = vm.createContext({});
  vm.runInContext(`
    var window = globalThis;
    class Response {
      constructor(body) { this.body = body; }
      json() { return Promise.resolve(JSON.parse(this.body)); }
      text() { return Promise.resolve(this.body); }
    }
    class XMLHttpRequest { constructor(body) { this.body = body; this.reads = 0; } }
    for (const name of ["responseText", "response"]) {
      Object.defineProperty(XMLHttpRequest.prototype, name, { configurable: true, get() { this.reads++; return this.body; } });
    }
    ${block}
    blockYouTubeAds();
  `, context);
  return {
    run: code => vm.runInContext(code, context),
    // Values cross back as JSON so assert's deep equality isn't confused by the other context's prototypes.
    json: code => JSON.parse(vm.runInContext(`JSON.stringify(${code})`, context))
  };
}

const PLAYER = { videoDetails: { videoId: "abcdefghijk", title: "A film" }, streamingData: { formats: [1] }, adPlacements: [{ ad: 1 }], playerAds: [{ ad: 2 }], adSlots: [{ ad: 3 }], adBreakHeartbeatParams: "x" };
const VIDEO = { richItemRenderer: { content: { videoRenderer: { videoId: "abcdefghijk" } } } };
const BROWSE = {
  contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { content: { richGridRenderer: {
    masthead: { adSlotRenderer: { slotId: "m" } },
    contents: [VIDEO, { richItemRenderer: { content: { adSlotRenderer: { slotId: "1" } } } }, { richSectionRenderer: { content: { statementBannerRenderer: {} } } }, VIDEO]
  } } } }] } }
};
const NEXT = {
  contents: { twoColumnWatchNextResults: { secondaryResults: { secondaryResults: { results: [{ compactPromotedVideoRenderer: {} }, { compactVideoRenderer: { videoId: "x" } }, { adSlotRenderer: {} }] } } } },
  engagementPanels: [{ engagementPanelSectionListRenderer: { content: { adsEngagementPanelContentRenderer: {} } } }, { engagementPanelSectionListRenderer: { content: { structuredDescriptionContentRenderer: {} } } }]
};
const SEARCH = { onResponseReceivedCommands: [{ appendContinuationItemsAction: { continuationItems: [{ itemSectionRenderer: { contents: [{ searchPyvRenderer: {} }, { videoRenderer: { videoId: "y" } }, { promotedSparklesTextSearchRenderer: {} }] } }] } }] };

test("JSON.parse removes the ad schedule from player data but keeps the video", () => {
  const { json } = page();
  const data = json(`JSON.parse(${JSON.stringify(JSON.stringify(PLAYER))})`);
  assert.deepEqual(Object.keys(data).sort(), ["streamingData", "videoDetails"]);
  assert.equal(data.videoDetails.title, "A film");
});

test("player data nested under playerResponse, and the old array answers, are cleaned too", () => {
  const { json } = page();
  const nested = json(`JSON.parse(${JSON.stringify(JSON.stringify({ playerResponse: PLAYER, other: 1 }))})`);
  assert.deepEqual(Object.keys(nested.playerResponse).sort(), ["streamingData", "videoDetails"]);
  assert.equal(nested.other, 1);
  const list = json(`JSON.parse(${JSON.stringify(JSON.stringify([{ page: "watch" }, { playerResponse: PLAYER, response: BROWSE }]))})`);
  assert.deepEqual(Object.keys(list[1].playerResponse).sort(), ["streamingData", "videoDetails"]);
  assert.equal(list[1].response.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer.contents.length, 2);
});

test("home feed: ad tiles, banner sections and the masthead ad go, videos stay in order", () => {
  const { json } = page();
  const data = json(`JSON.parse(${JSON.stringify(JSON.stringify(BROWSE))})`);
  const grid = data.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer;
  assert.equal(grid.masthead, undefined);
  assert.deepEqual(grid.contents, [VIDEO, VIDEO]);
});

test("watch page: promoted sidebar entries and the ads panel go, the description panel stays", () => {
  const { json } = page();
  const data = json(`JSON.parse(${JSON.stringify(JSON.stringify(NEXT))})`);
  assert.deepEqual(data.contents.twoColumnWatchNextResults.secondaryResults.secondaryResults.results, [{ compactVideoRenderer: { videoId: "x" } }]);
  assert.equal(data.engagementPanels.length, 1);
  assert.ok(data.engagementPanels[0].engagementPanelSectionListRenderer.content.structuredDescriptionContentRenderer);
});

test("search results through fetch().text() lose sponsored results", async () => {
  const { run } = page();
  const text = await run(`new Response(${JSON.stringify(JSON.stringify(SEARCH))}).text()`);
  const items = JSON.parse(text).onResponseReceivedCommands[0].appendContinuationItemsAction.continuationItems[0].itemSectionRenderer.contents;
  assert.deepEqual(items, [{ videoRenderer: { videoId: "y" } }]);
});

test("fetch().json() and XMLHttpRequest answers are cleaned", async () => {
  const { run } = page();
  const keys = await run(`new Response(${JSON.stringify(JSON.stringify(PLAYER))}).json().then(data => Object.keys(data).sort().join())`);
  assert.equal(keys, "streamingData,videoDetails");
  const xhr = JSON.parse(run(`new XMLHttpRequest(${JSON.stringify(JSON.stringify(PLAYER))}).responseText`));
  assert.equal(xhr.adPlacements, undefined);
  assert.equal(xhr.videoDetails.videoId, "abcdefghijk");
});

test("reading a request's answer again gives the same cleaned text", () => {
  const { run } = page();
  const same = run(`(() => { const x = new XMLHttpRequest(${JSON.stringify(JSON.stringify(PLAYER))}); return x.responseText === x.responseText && x.responseText === x.responseText; })()`);
  assert.equal(same, true);
});

test("answers without ads are passed through untouched", async () => {
  const { run } = page();
  const raw = JSON.stringify({ contents: [{ videoRenderer: { title: "adSlots in a title is just text" } }], n: 1.50 });
  assert.equal(await run(`new Response(${JSON.stringify(raw)}).text()`), raw);
  assert.equal(run(`new XMLHttpRequest(${JSON.stringify("not json")}).responseText`), "not json");
  assert.equal(run(`JSON.parse("5")`), 5);
  assert.equal(run(`JSON.parse("null")`), null);
});

test("the page's first player data is cleaned as the page assigns it", () => {
  const { run, json } = page();
  run(`window.ytInitialPlayerResponse = ${JSON.stringify(PLAYER)}`);
  assert.deepEqual(json("Object.keys(window.ytInitialPlayerResponse).sort()"), ["streamingData", "videoDetails"]);
});

test("the replaced functions still look native", () => {
  const { run } = page();
  assert.match(run("JSON.parse.toString()"), /\[native code\]/u);
  assert.match(run("Function.prototype.toString.toString()"), /\[native code\]/u);
});

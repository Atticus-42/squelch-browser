import test from "node:test";
import assert from "node:assert/strict";

import { citedSources, parseResult, requestBody, runFactCheck, systemPrompt, userMessage, validModel } from "../factcheck.mjs";

const answer = `Here's what I found.\n\`\`\`json\n${JSON.stringify({
  overall: { verdict: "Mostly Reliable", summary: "Largely backed by official data." },
  claims: [
    { claim: "Unemployment fell to 3.9%", verdict: "accurate", explanation: "Matches the BLS release.", sources: [{ title: "BLS", url: "https://www.bls.gov/news.release/empsit.nr0.htm" }, { title: "bad", url: "javascript:alert(1)" }] },
    { claim: "The mayor said X", verdict: "made up verdict", explanation: "No record found." }
  ],
  notes: ["Headline overstates the change."]
})}\n\`\`\``;

test("reads the verdicts, normalises them, and keeps only web links", () => {
  const result = parseResult(answer);
  assert.equal(result.overall.verdict, "mostly reliable");
  assert.equal(result.claims.length, 2);
  assert.equal(result.claims[0].verdict, "accurate");
  assert.deepEqual(result.claims[0].sources, [{ title: "BLS", url: "https://www.bls.gov/news.release/empsit.nr0.htm" }]);
  assert.equal(result.claims[1].verdict, "unverified", "unknown verdicts become unverified");
  assert.deepEqual(result.notes, ["Headline overstates the change."]);
  assert.equal(parseResult("no json here"), null);
  assert.equal(parseResult("```json\n{broken\n```"), null);
});

test("asks for the latest Claude model with web search, and only known models", () => {
  const body = requestBody({ model: "gpt-9", system: "s", messages: [] });
  assert.equal(body.model, "claude-opus-5-5");
  assert.equal(body.tools[0].type, "web_search_20260318");
  assert.equal(validModel("claude-sonnet-5"), "claude-sonnet-5");
  assert.match(systemPrompt("2026-09-28"), /Today's date is 2026-09-28/u);
  assert.match(userMessage({ kind: "claim", text: "The moon is cheese", url: "https://x.example" }), /Check this claim \(from https:\/\/x\.example\)/u);
  assert.ok(userMessage({ kind: "article", title: "T", text: "x".repeat(50_000) }).length < 41_000, "long articles are trimmed");
});

test("collects cited pages", () => {
  const sources = citedSources([{ type: "text", text: "a", citations: [{ url: "https://a.example/", title: "A" }, { url: "https://a.example/", title: "A again" }] }, { type: "text", text: "b" }]);
  assert.deepEqual(sources, [{ title: "A", url: "https://a.example/" }]);
});

test("continues paused turns, counts searches, and explains API errors", async () => {
  const calls = [];
  const replies = [
    { ok: true, status: 200, json: async () => ({ stop_reason: "pause_turn", content: [{ type: "server_tool_use", id: "s1" }], usage: { server_tool_use: { web_search_requests: 2 } } }) },
    { ok: true, status: 200, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: answer, citations: [{ url: "https://bls.gov", title: "BLS" }] }], usage: { server_tool_use: { web_search_requests: 1 } } }) }
  ];
  const fetchImpl = async (url, options) => {
    calls.push({ url, headers: options.headers, body: JSON.parse(options.body) });
    return replies.shift();
  };
  const stages = [];
  const out = await runFactCheck({ apiKey: "sk-test", model: "claude-opus-5-5", article: { kind: "article", title: "T", text: "Body" }, today: "2026-09-28", fetchImpl, onStage: stage => stages.push(stage) });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers["x-api-key"], "sk-test");
  assert.equal(calls[1].body.messages.at(-1).role, "assistant", "the paused turn goes back unchanged");
  assert.equal(out.searches, 3);
  assert.equal(out.result.claims.length, 2);
  assert.ok(stages.some(stage => /3 web searches/u.test(stage)));
  await assert.rejects(runFactCheck({ apiKey: "", article: { text: "x" }, today: "d" }), /API key/u);
  await assert.rejects(runFactCheck({ apiKey: "bad", article: { text: "x" }, today: "d", fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }) }), /didn't accept the API key/u);
});

test("videos: the transcript goes out as a video, and claims keep their timestamps", async () => {
  const { parseResult, userMessage } = await import("../factcheck.mjs");
  const message = userMessage({ kind: "video", title: "Moon talk", site: "Space Channel", url: "https://youtu.be/x", text: "[0:05] The moon is 384,000 km away" });
  assert.match(message, /^Fact-check what's said in this video\./u);
  assert.match(message, /Channel: Space Channel/u);
  assert.match(message, /\[0:05\] The moon/u);
  const result = parseResult("```json\n" + JSON.stringify({ overall: { verdict: "reliable", summary: "s" }, claims: [
    { claim: "Moon distance", at: "0:05", verdict: "accurate", explanation: "e" },
    { claim: "Bad stamp", at: "soon", verdict: "false", explanation: "e" },
    { claim: "Long video", at: "1:02:03", verdict: "accurate", explanation: "e" }
  ] }) + "\n```");
  assert.deepEqual(result.claims.map(claim => claim.at), ["0:05", "", "1:02:03"]);
});

test("live video checks: the transcript splits into parts, checked from where you are", async () => {
  const { transcriptParts, nextPart, secondsOf, clockOf, userMessage, parseResult } = await import("../factcheck.mjs");
  const text = ["[0:01] intro", "[1:10] claim one", "[4:05] claim two", "[6:30] more", "[8:20] claim three", "[1:02:03] late"].join("\n");
  const parts = transcriptParts(text, 240);
  assert.deepEqual(parts.map(part => [part.start, part.end]), [[1, 245], [245, 500], [500, 3723], [3723, 3743]]);
  assert.match(parts[0].text, /\[1:10\] claim one/u);
  assert.equal(nextPart(parts, new Set(), 0).index, 0);
  assert.equal(nextPart(parts, new Set([0]), 100).index, 1, "the next part, when it's close");
  assert.equal(nextPart(parts, new Set([0]), 10), null, "not too far ahead");
  assert.equal(nextPart(parts, new Set([0, 1]), 300), null, "the part playing now is done");
  assert.equal(nextPart(parts, new Set(), 3730).index, 3, "after a seek, the part at the new position");
  assert.equal(secondsOf("1:02:03"), 3723);
  assert.equal(clockOf(3723), "1:02:03");
  assert.equal(clockOf(65), "1:05");
  const message = userMessage({ kind: "video-part", title: "Debate", site: "News", url: "u", text: "[4:05] x", from: "4:05", to: "8:20", earlier: ["A", "B"] });
  assert.match(message, /this part of a video \(4:05 to 8:20\)/u);
  assert.match(message, /Already checked earlier in the video:\n- A\n- B/u);
  const result = parseResult("```json\n" + JSON.stringify({ claims: [{ claim: "c", quote: "exact words here", verdict: "false", explanation: "e" }] }) + "\n```");
  assert.equal(result.claims[0].quote, "exact words here");
});

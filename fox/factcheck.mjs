// Fact check: Claude reads the article (or a selected claim), picks the claims that matter, checks
// each against the web with Anthropic's web search tool, and returns verdicts with sources.
// Runs only when you ask, with your own Anthropic API key.

export const FACTCHECK_MODELS = Object.freeze([
  { id: "claude-opus-5-5", name: "Claude Opus 5.5 (most careful)" },
  { id: "claude-sonnet-5", name: "Claude Sonnet 5 (faster, cheaper)" },
  { id: "claude-haiku-4-5-20251001", name: "Claude Haiku 4.5 (fastest)" }
]);
export const DEFAULT_MODEL = "claude-opus-5-5";
export const VERDICTS = Object.freeze(["accurate", "mostly accurate", "missing context", "misleading", "false", "unverified"]);
export const OVERALL = Object.freeze(["reliable", "mostly reliable", "mixed", "unreliable", "can't tell"]);
const MAX_ARTICLE_CHARS = 40_000;
const MAX_TRANSCRIPT_CHARS = 62_000;
const MAX_CONTINUATIONS = 6;
const API_URL = "https://api.anthropic.com/v1/messages";

export const validModel = model => (FACTCHECK_MODELS.some(item => item.id === model) ? model : DEFAULT_MODEL);

export function systemPrompt(today) {
  return [
    "You are a careful, even-handed fact-checker working inside a web browser. Today's date is " + today + ".",
    "You receive a news article, a video's transcript (or one part of it, while the reader watches), or a single claim the reader selected.",
    "For an article: find the 3 to 6 most important checkable factual claims (numbers, events, quotes, attributions, causal claims). Skip opinions, predictions and value judgements, but note if opinion is presented as fact. Also check whether the headline is supported by the body. For each claim give \"quote\": the article's exact words where the claim is made (copied character for character, 5 to 25 words), so the reader can find it on the page.",
    "For a single claim: check just that claim.",
    "For a video transcript (automatic captions can mishear words, so judge what the speaker clearly meant): check the 3 to 6 most important factual claims the speakers make, and give each claim's timestamp from the transcript as \"at\" (m:ss or h:mm:ss). Treat the title as the video's headline.",
    "For one part of a video: check only the checkable factual claims made in that part (0 to 4 of them; an empty list is fine when nothing checkable is said), each with its \"at\" timestamp. Skip claims already listed as checked earlier.",
    "Verify each claim with the web search tool. Prefer primary sources (official data, documents, the people quoted), reputable independent outlets and established fact-checkers; look for sources that don't simply repeat the article. Mind dates: a claim can be outdated rather than false.",
    "Verdicts: \"accurate\", \"mostly accurate\" (right in substance, minor errors), \"missing context\" (true but leaves out something that changes the picture), \"misleading\", \"false\", or \"unverified\" (you couldn't find good evidence either way — say so rather than guessing).",
    "Overall: \"reliable\", \"mostly reliable\", \"mixed\", \"unreliable\" or \"can't tell\".",
    "Write plainly for a general reader. Be fair to the author: don't call something false without clear evidence.",
    "Finish your answer with only this JSON in a ```json fenced block (no text after it):",
    "{\"overall\":{\"verdict\":\"...\",\"summary\":\"two or three sentences\"},\"claims\":[{\"claim\":\"the claim in a short sentence\",\"at\":\"m:ss, videos only\",\"quote\":\"exact words, articles only\",\"verdict\":\"...\",\"explanation\":\"one to three sentences\",\"sources\":[{\"title\":\"...\",\"url\":\"https://...\"}]}],\"notes\":[\"optional: missing context, headline vs body, loaded language\"]}"
  ].join("\n");
}

export function userMessage({ kind, title, site, url, text, from = "", to = "", earlier = [] }) {
  const body = String(text ?? "").replace(/\s+\n/gu, "\n").slice(0, kind === "video" ? MAX_TRANSCRIPT_CHARS : MAX_ARTICLE_CHARS);
  if (kind === "video-part") {
    return [`Fact-check what's said in this part of a video (${from} to ${to}); the reader is watching it now.`, `Title: ${title || "(none)"}`, `Channel: ${site || "(unknown)"}`, `Address: ${url || "(unknown)"}`,
      ...(earlier.length ? ["", "Already checked earlier in the video:", ...earlier.slice(-12).map(claim => `- ${claim}`)] : []), "", "Transcript of this part (from captions, with timestamps):", body].join("\n");
  }
  if (kind === "claim") return `Check this claim${url ? ` (from ${url})` : ""}:\n\n"${body}"`;
  if (kind === "video") return [`Fact-check what's said in this video.`, `Title: ${title || "(none)"}`, `Channel: ${site || "(unknown)"}`, `Address: ${url || "(unknown)"}`, "", "Transcript (from captions, with timestamps):", body].join("\n");
  return [`Fact-check this article.`, `Title: ${title || "(none)"}`, `Site: ${site || "(unknown)"}`, `Address: ${url || "(unknown)"}`, "", body].join("\n");
}

export function requestBody({ model, system, messages }) {
  return {
    model: validModel(model),
    max_tokens: 8000,
    system,
    messages,
    tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 12 }]
  };
}

// The last ```json block of the answer, checked and cleaned; sources only as http(s) links.
export function parseResult(text) {
  const blocks = [...String(text ?? "").matchAll(/```json\s*([\s\S]*?)```/giu)];
  const raw = blocks.at(-1)?.[1] ?? /\{[\s\S]*"claims"[\s\S]*\}\s*$/u.exec(String(text ?? ""))?.[0];
  if (!raw) return null;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const clean = value => String(value ?? "").replace(/\s+/gu, " ").trim();
  const link = source => {
    try {
      const url = new URL(source?.url);
      return url.protocol === "https:" || url.protocol === "http:" ? { title: clean(source.title).slice(0, 200) || url.hostname, url: url.href } : null;
    } catch {
      return null;
    }
  };
  const verdict = value => (VERDICTS.includes(clean(value).toLowerCase()) ? clean(value).toLowerCase() : "unverified");
  const claims = (Array.isArray(data.claims) ? data.claims : []).slice(0, 10).map(item => ({
    claim: clean(item?.claim).slice(0, 400),
    at: /^\d{1,2}(:\d{2}){1,2}$/u.test(clean(item?.at)) ? clean(item.at) : "",
    quote: clean(item?.quote).slice(0, 300),
    verdict: verdict(item?.verdict),
    explanation: clean(item?.explanation).slice(0, 1200),
    sources: (Array.isArray(item?.sources) ? item.sources : []).map(link).filter(Boolean).slice(0, 6)
  })).filter(item => item.claim);
  const overall = OVERALL.includes(clean(data.overall?.verdict).toLowerCase()) ? clean(data.overall.verdict).toLowerCase() : "can't tell";
  return {
    overall: { verdict: overall, summary: clean(data.overall?.summary).slice(0, 1200) },
    claims,
    notes: (Array.isArray(data.notes) ? data.notes : []).map(clean).filter(Boolean).slice(0, 6).map(note => note.slice(0, 400))
  };
}

// Every web page Claude cited, for the "Sources consulted" list.
export function citedSources(content) {
  const seen = new Map();
  for (const block of content ?? []) {
    for (const citation of block?.citations ?? []) {
      if (citation?.url && !seen.has(citation.url)) seen.set(citation.url, { title: String(citation.title ?? citation.url).slice(0, 200), url: citation.url });
    }
  }
  return [...seen.values()].filter(source => /^https?:\/\//u.test(source.url)).slice(0, 30);
}

// Calls the API, continuing while it pauses a long search turn. onStage gets progress text.
export async function runFactCheck({ apiKey, model, article, today, fetchImpl = fetch, onStage = () => {}, apiUrl = API_URL }) {
  if (!apiKey) throw new Error("Add your Anthropic API key in Settings > Fact check first.");
  const system = systemPrompt(today);
  const messages = [{ role: "user", content: userMessage(article) }];
  const content = [];
  let searches = 0;
  onStage(article.kind === "claim" ? "Checking the claim…" : "Reading the article and picking the claims to check…");
  for (let round = 0; round <= MAX_CONTINUATIONS; round++) {
    const response = await fetchImpl(apiUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify(requestBody({ model, system, messages }))
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = data?.error?.message ?? `The API answered ${response.status}.`;
      if (response.status === 401) throw new Error("Anthropic didn't accept the API key. Check it in Settings > Fact check.");
      if (response.status === 429) throw new Error("Too many requests right now. Try again in a minute.");
      throw new Error(message);
    }
    content.push(...(data.content ?? []));
    searches += data.usage?.server_tool_use?.web_search_requests ?? 0;
    onStage(`Checking sources… ${searches} web search${searches === 1 ? "" : "es"} so far`);
    if (data.stop_reason !== "pause_turn") break;
    // A long search turn was paused: send it back as-is to let Claude continue.
    messages.push({ role: "assistant", content: data.content });
  }
  const text = content.filter(block => block?.type === "text").map(block => block.text).join("");
  const result = parseResult(text);
  return { result, text: result ? "" : text.slice(0, 20_000), sources: citedSources(content), searches };
}

// "m:ss" or "h:mm:ss" -> seconds.
export const secondsOf = at => String(at ?? "").split(":").reduce((total, part) => total * 60 + Number(part), 0);
export const clockOf = seconds => {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
};

// A "[m:ss] …" transcript -> parts of about `span` seconds, checked one by one while you watch.
export function transcriptParts(text, span = 240) {
  const lines = String(text ?? "").split("\n").map(line => {
    const match = /^\[(\d{1,2}(?::\d{2}){1,2})\]\s*(.*)$/u.exec(line.trim());
    return match ? { start: secondsOf(match[1]), line: line.trim() } : null;
  }).filter(Boolean);
  const parts = [];
  for (const item of lines) {
    const last = parts.at(-1);
    if (!last || item.start - last.start >= span) parts.push({ start: item.start, end: item.start, lines: [item.line] });
    else {
      last.lines.push(item.line);
      last.end = item.start;
    }
  }
  return parts.map((part, index) => ({
    index, start: part.start, end: parts[index + 1]?.start ?? part.end + 20, text: part.lines.join("\n")
  }));
}

// Which part to check next: the one playing now, then the next ones up to `ahead` seconds ahead.
export function nextPart(parts, done, currentTime, ahead = 150) {
  const playing = parts.find(part => currentTime >= part.start && currentTime < part.end) ?? parts.find(part => part.start >= currentTime);
  if (!playing) return null;
  return parts.find(part => part.index >= playing.index && !done.has(part.index) && part.start <= currentTime + ahead) ?? null;
}

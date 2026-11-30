// Fox's fact-check page: shows progress, then the verdicts with their sources.
const $ = selector => document.querySelector(selector);
const token = location.hash.slice(1);
const api = window.foxFactCheck;
const MODEL_NAMES = { "claude-opus-5-5": "Claude Opus 5.5", "claude-sonnet-5": "Claude Sonnet 5", "claude-haiku-4-5-20251001": "Claude Haiku 4.5" };
let timer = null;

const verdictClass = verdict => `badge v-${String(verdict).replace(/'/gu, "").replace(/\s+/gu, "-")}`;

function link(source) {
  const anchor = document.createElement("a");
  anchor.href = source.url;
  anchor.target = "_blank";
  anchor.rel = "noreferrer";
  anchor.textContent = source.title || source.url;
  return anchor;
}

function list(items, render) {
  return items.map(item => {
    const row = document.createElement("li");
    row.append(render(item));
    return row;
  });
}

function show(entry) {
  const article = entry.article ?? {};
  const claimMode = article.kind === "claim";
  $("#title").textContent = claimMode ? `“${article.claim.slice(0, 240)}${article.claim.length > 240 ? "…" : ""}”` : article.title || "This page";
  document.title = `Fact check: ${claimMode ? "selected claim" : article.title || "page"}`;
  const sourceLink = $("#source-link");
  sourceLink.href = article.url || "#";
  sourceLink.textContent = claimMode ? `From ${article.title || article.url}` : article.site || article.url || "";
  $("#kicker").textContent = article.kind === "video" ? "Fact check · video" : "Fact check";

  $("#progress").hidden = entry.status !== "running";
  $("#error").hidden = entry.status !== "error" && entry.status !== "missing";
  $("#result").hidden = entry.status !== "done";
  if (entry.status === "running") {
    $("#stage").textContent = entry.stage || "Checking…";
    const seconds = entry.startedAt ? Math.round((Date.now() - entry.startedAt) / 1000) : 0;
    $("#elapsed").textContent = `${seconds}s — a careful check usually takes 30–90 seconds${article.kind === "video" ? " (checking what's said, from the captions)" : ""}`;
    return;
  }
  if (entry.status === "missing") {
    $("#error-text").textContent = "This fact check is no longer available. Run it again from the page.";
    $("#retry").hidden = true;
    return;
  }
  if (entry.status === "error") {
    $("#error-text").textContent = entry.error;
    return;
  }
  const result = entry.result;
  if (!result) {
    // Claude answered but not in the expected shape: show its words as they are.
    $("#overall").hidden = true;
    $("#raw").hidden = false;
    $("#raw").textContent = entry.text || "No answer came back.";
  } else {
    const badge = $("#overall-badge");
    badge.className = verdictClass(result.overall.verdict);
    badge.textContent = result.overall.verdict;
    $("#overall-summary").textContent = result.overall.summary;
    $("#claims").replaceChildren(...result.claims.map(claim => {
      const row = document.createElement("li");
      const head = document.createElement("div");
      head.className = "claim-head";
      const chip = Object.assign(document.createElement("span"), { className: verdictClass(claim.verdict), textContent: claim.verdict });
      const text = Object.assign(document.createElement("span"), { className: "claim-text", textContent: claim.claim });
      head.append(chip, text);
      if (claim.at) {
        // Videos: jump to the moment the claim is made.
        const at = Object.assign(document.createElement("button"), { type: "button", className: "at", textContent: `▶ ${claim.at}`, title: "Play the video from here" });
        at.addEventListener("click", () => { void api?.seek(token, claim.at); });
        head.append(at);
      }
      const explanation = Object.assign(document.createElement("p"), { className: "explanation", textContent: claim.explanation });
      row.append(head, explanation);
      if (claim.sources.length) {
        const sources = Object.assign(document.createElement("ul"), { className: "sources" });
        sources.append(...list(claim.sources, link));
        row.append(sources);
      }
      return row;
    }));
    $("#notes-box").hidden = !result.notes.length;
    $("#notes").replaceChildren(...list(result.notes, note => document.createTextNode(note)));
  }
  $("#consulted-box").hidden = !entry.sources?.length;
  $("#consulted-count").textContent = String(entry.sources?.length ?? 0);
  $("#consulted").replaceChildren(...list(entry.sources ?? [], link));
  const when = entry.finishedAt ? new Date(entry.finishedAt).toLocaleString() : "";
  $("#footer").textContent = `Checked by ${MODEL_NAMES[entry.model] ?? "Claude"} with ${entry.searches ?? 0} web search${entry.searches === 1 ? "" : "es"}${when ? ` on ${when}` : ""}. AI can make mistakes — open the sources and judge for yourself.`;
}

async function poll() {
  clearTimeout(timer);
  const entry = await api?.get(token);
  if (!entry) return;
  show(entry);
  if (entry.status === "running") timer = setTimeout(poll, 1000);
}

async function again() {
  if (await api?.retry(token)) void poll();
}

$("#retry").addEventListener("click", again);
$("#recheck").addEventListener("click", again);
$("#open-settings").addEventListener("click", () => { void api?.settings(); });
void poll();

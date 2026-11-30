// Settings > Developer: "Let coding tools control Squelch", its port and copy-paste setup, and the
// experimental extension APIs. Changes apply after a restart.
const api = window.foxSettings;
const $ = selector => document.querySelector(selector);
const codingTools = $("#developer-coding-tools");
const bridges = $("#developer-extension-bridges");
const port = $("#developer-port");
const statusLine = $("#developer-status");
const restart = $("#developer-restart");

function statusText(state) {
  const { running, needsRestart } = state;
  if (needsRestart) return "Restart Squelch to apply.";
  if (!running.codingTools) return "Off. Nothing can connect.";
  if (running.status === "failed") return running.error;
  if (running.status === "starting") return `Starting on port ${running.port}…`;
  return `On: coding tools can connect at ${state.url}`;
}

function render(state) {
  if (!state?.settings) return;
  codingTools.checked = state.settings.codingTools;
  bridges.checked = state.settings.extensionBridges;
  if (document.activeElement !== port) port.value = String(state.settings.port);
  $("#developer-url").textContent = state.url;
  statusLine.textContent = statusText(state);
  statusLine.classList.toggle("warning", state.running.status === "failed");
  restart.hidden = !state.needsRestart;
  if (state.running.status === "starting") setTimeout(load, 1000);
  $("#developer-snippets").replaceChildren(...state.snippets.map(snippet => {
    const box = Object.assign(document.createElement("div"), { className: "snippet" });
    const title = Object.assign(document.createElement("h3"), { textContent: snippet.title });
    const code = Object.assign(document.createElement("pre"), { textContent: snippet.text });
    code.dataset.snippet = snippet.id;
    const copy = Object.assign(document.createElement("button"), { type: "button", textContent: "Copy" });
    copy.setAttribute("aria-label", `Copy: ${snippet.title}`);
    copy.addEventListener("click", async () => {
      const result = await api.copyText?.(snippet.text);
      copy.textContent = result?.ok ? "Copied" : "Couldn't copy";
      setTimeout(() => { copy.textContent = "Copy"; }, 1600);
    });
    box.append(title, code, copy);
    return box;
  }));
}

async function change(changes) {
  const result = await api.setDeveloper?.(changes);
  if (result?.ok) render(result);
  else if (result?.error) {
    statusLine.textContent = result.error;
    statusLine.classList.add("warning");
  }
}

codingTools.addEventListener("change", () => void change({ codingTools: codingTools.checked }));
bridges.addEventListener("change", () => void change({ extensionBridges: bridges.checked }));
port.addEventListener("change", () => void change({ port: Number(port.value) }));
restart.addEventListener("click", () => api.restart?.());
function load() {
  void api.developer?.().then(result => { if (result?.ok) render(result); });
}
load();

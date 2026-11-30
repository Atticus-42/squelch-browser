const api = window.foxWelcome;
const $ = selector => document.querySelector(selector);
const panels = [...document.querySelectorAll("[data-step]")];
let step = 0;
let busy = false;

function showStep(index) {
  step = index;
  panels.forEach((panel, i) => { panel.hidden = i !== step; });
  [...$("#steps").children].forEach((item, i) => {
    if (i === step) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
  });
  $("#progress").value = step;
  $("#step-label").textContent = step === 4 ? "Setup complete" : `Step ${step + 1} of 4`;
  $("#back").disabled = step === 0;
  $("#next").hidden = $("#skip-step").hidden = step === 4;
  $("#status").textContent = "";
  panels[step].querySelector("h2").focus();
}

async function perform(action) {
  if (busy) return false;
  busy = true;
  const enabled = [...document.querySelectorAll("button:not(:disabled), select:not(:disabled), input:not(:disabled)")];
  enabled.forEach(control => { control.disabled = true; });
  document.querySelector("main").setAttribute("aria-busy", "true");
  try {
    const result = await action();
    if (!result?.ok) throw new Error(result?.error || "That change could not be saved. Try again.");
    $("#status").textContent = "";
    return result;
  } catch (error) {
    $("#status").textContent = error.message;
    return false;
  } finally {
    enabled.forEach(control => { control.disabled = false; });
    busy = false;
    document.querySelector("main").removeAttribute("aria-busy");
    $("#back").disabled = step === 0;
  }
}

function preview(choices) {
  void perform(() => api.apply(choices));
}

$("#themes").addEventListener("change", event => preview({ theme: event.target.value }));
$("#accent").addEventListener("change", event => preview({ accent: event.target.value }));
$("#back").addEventListener("click", () => { if (!busy) showStep(Math.max(0, step - 1)); });
$("#skip-step").addEventListener("click", () => { if (!busy) showStep(Math.min(4, step + 1)); });
$("#next").addEventListener("click", async () => {
  if (busy) return;
  const choices = step === 0 ? { theme: document.querySelector('[name="theme"]:checked')?.value, accent: $("#accent").value }
    : step === 2 ? { privacy: document.querySelector('[name="privacy"]:checked')?.value } : step === 3 ? { engine: $("#engine").value } : null;
  if (choices?.privacy === undefined && step === 2) { $("#status").textContent = "Choose a protection level, or skip this step to keep your settings."; return; }
  if (choices && !await perform(() => api.apply(choices))) return;
  showStep(Math.min(4, step + 1));
});
for (const id of ["#start", "#skip-tour"]) $(id).addEventListener("click", () => { if (!busy) void perform(() => api.finish()); });

function sourceChanged() {
  const firefox = $("#source").value === "firefox";
  $("#import-options").hidden = firefox;
  $("#source-help").textContent = firefox
    ? "In Firefox, open Bookmarks → Manage bookmarks → Import and Backup → Export Bookmarks to HTML. Then choose that file here."
    : "Close the source browser before importing if its history is in use.";
}
$("#source").addEventListener("change", sourceChanged);
$("#import").addEventListener("click", async () => {
  if (busy) return;
  const key = $("#source").value;
  const bookmarks = $("#import-bookmarks").checked;
  const history = $("#import-history").checked;
  const preferences = $("#import-preferences").checked;
  if (key !== "firefox" && !bookmarks && !history && !preferences) { $("#import-status").textContent = "Choose bookmarks, history or preferences to import."; return; }
  const result = await perform(() => api.import({ key, bookmarks, history, preferences }));
  if (result && !result.cancelled) $("#import-status").textContent = `Imported ${result.bookmarks ?? 0} bookmarks and ${result.history ?? 0} history entries${result.preferences?.length ? `, plus ${result.preferences.join(", ")}` : ""}.${result.skipped ? ` ${result.skipped} bookmarks already present.` : ""}`;
});

function option(value, text) { return Object.assign(document.createElement("option"), { value, textContent: text }); }

async function initialize() {
  const state = await perform(() => api.state());
  if (!state) return;
  const theme = document.querySelector(`[name="theme"][value="${state.appearance.theme}"]`);
  if (theme) theme.checked = true;
  $("#accent").replaceChildren(...state.accents.map(({ id, name }) => option(id, name)));
  $("#accent").value = state.appearance.accent;
  $("#engine").replaceChildren(...state.engines.map(({ id, name }) => option(id, name)));
  $("#engine").value = state.engine;
  const privacy = document.querySelector(`[name="privacy"][value="${state.privacy}"]`);
  if (privacy) privacy.checked = true;
  $("#source").replaceChildren(...state.sources.map(({ key, label }) => option(key, label)), option("firefox", "Firefox — bookmarks file"));
  if (!state.sources.length) $("#import-status").textContent = "No Chrome or Edge profiles found. You can still import a Firefox bookmarks file, or import later from Bookmarks.";
  sourceChanged();
  for (const [name, label] of [["command-bar", "Open command bar"], ["focus-address-search", "Focus address bar"], ["reopen-tab", "Reopen a closed tab"], ["new-tab", "Open a new tab"]]) {
    const row = document.createElement("div");
    const term = Object.assign(document.createElement("dt"), { textContent: label });
    const keys = Object.assign(document.createElement("kbd"), { textContent: state.shortcuts[name] });
    const value = document.createElement("dd");
    value.append(keys);
    row.append(term, value);
    $("#shortcuts").append(row);
  }
  showStep(0);
}

await initialize();

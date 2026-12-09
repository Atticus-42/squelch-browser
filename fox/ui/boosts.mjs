export function createBoostsUi({ fox, overlay, getState }) {
  const $ = selector => document.querySelector(selector);
  const layer = $("#boosts-layer");
  const panel = $("#boosts-panel");
  const button = $("#boosts-button");
  const status = $("#boosts-status");
  let target = null;
  let pageKey = "";
  let request = 0;
  let edits = 0;
  let pending = 0;

  const close = (restore = true) => {
    request++;
    layer.hidden = true;
    button.setAttribute("aria-expanded", "false");
    overlay("boosts", false, { refocusPage: !restore });
    if (restore && !button.hidden) button.focus();
  };

  function fill(data) {
    target = { ...target, ...data };
    const value = target.value;
    $("#boosts-site").textContent = target.site;
    $("#boosts-enabled").checked = value.enabled;
    $("#boosts-controls").disabled = !value.enabled;
    for (const name of ["font", "size", "colors", "css"]) {
      const control = $(`#boosts-${name}`);
      if (document.activeElement !== control) control.value = String(value[name]);
    }
    $("#boosts-size-value").textContent = `${$("#boosts-size").value}%`;
    $("#boosts-count").textContent = `${$("#boosts-css").value.length.toLocaleString()} / 10,000`;
    $("#boosts-clear").disabled = !value.enabled || !value.zaps.length;
    $("#boosts-zap").disabled = value.zaps.length >= 100;
    $("#boosts-zaps").replaceChildren(...(value.zaps.length ? value.zaps.map(selector => {
      const row = document.createElement("li");
      const label = document.createElement("code");
      label.textContent = selector;
      label.title = selector;
      const undo = document.createElement("button");
      undo.type = "button";
      undo.textContent = "Undo";
      undo.setAttribute("aria-label", `Undo squelch: ${selector}`);
      undo.addEventListener("click", () => { void edit({ action: "undo", selector }).then(() => $("#boosts-zap").focus()); });
      row.append(label, undo);
      return row;
    }) : [Object.assign(document.createElement("li"), { className: "empty", textContent: "No elements hidden yet." })]));
  }

  async function refresh() {
    const seq = ++request;
    const data = await fox.getBoost?.();
    if (seq !== request || layer.hidden || pending) return;
    if (!data || data.tabId !== getState().activeTabId) return close(false);
    fill(data);
  }

  async function open() {
    const seq = ++request;
    const data = await fox.getBoost?.();
    if (seq !== request || !data || data.tabId !== getState().activeTabId) return;
    target = data;
    fill(data);
    status.textContent = "";
    const rect = button.getBoundingClientRect();
    panel.style.top = `${Math.round(rect.bottom + 8)}px`;
    layer.hidden = false;
    button.setAttribute("aria-expanded", "true");
    overlay("boosts", true);
    $("#boosts-close").focus();
  }

  async function edit(change) {
    if (!target) return;
    const site = target.site;
    const tabId = target.tabId;
    const seq = ++edits;
    pending++;
    try {
      const result = await fox.editBoost?.({ site, tabId, ...change });
      if (seq !== edits || target?.site !== site || target?.tabId !== tabId) return;
      if (result?.ok) { fill(result); status.textContent = "Saved on this device."; }
      else status.textContent = result?.error ?? "Could not save customizations.";
    } catch { status.textContent = "Could not save customizations."; }
    finally { pending--; }
  }

  button.addEventListener("click", () => { if (layer.hidden) void open(); else close(); });
  $("#boosts-close").addEventListener("click", () => close());
  layer.addEventListener("pointerdown", event => { if (event.target === layer) close(); });
  layer.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
    if (event.key !== "Tab") return;
    const controls = [...panel.querySelectorAll("button, input, select, textarea")].filter(node => !node.matches(":disabled") && !node.hidden);
    const first = controls[0]; const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  });
  $("#boosts-enabled").addEventListener("change", event => { void edit({ action: "look", patch: { enabled: event.target.checked } }); });
  for (const name of ["font", "size", "colors", "css"]) {
    $(`#boosts-${name}`).addEventListener(name === "size" || name === "css" ? "input" : "change", event => {
      const value = name === "size" ? Number(event.target.value) : event.target.value;
      if (name === "size") $("#boosts-size-value").textContent = `${value}%`;
      if (name === "css") $("#boosts-count").textContent = `${value.length.toLocaleString()} / 10,000`;
      void edit({ action: "look", patch: { [name]: value } });
    });
  }
  $("#boosts-clear").addEventListener("click", () => { void edit({ action: "clear" }); });
  $("#boosts-reset").addEventListener("click", async () => {
    // Reset must also replace a focused editor's value.
    $("#boosts-reset").focus();
    await edit({ action: "reset" });
  });
  $("#boosts-zap").addEventListener("click", async () => {
    const input = { site: target.site, tabId: target.tabId };
    close(false);
    const result = await fox.pickZap?.(input);
    if (!result?.ok) void open();
  });
  fox.onBoostChanged?.(() => { if (!layer.hidden && !pending) void refresh(); });
  fox.onZapStopped?.(data => { if (data.tabId === getState().activeTabId) void open(); });

  return {
    open,
    render(active) {
      button.hidden = !/^https?:\/\//u.test(active?.url ?? "");
      const key = `${active?.id}:${active?.url}`;
      if (pageKey && key !== pageKey) { close(false); void fox.stopZap?.(); }
      pageKey = key;
    }
  };
}

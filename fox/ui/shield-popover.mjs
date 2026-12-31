const $ = selector => document.querySelector(selector);
const node = (tag, text) => { const element = document.createElement(tag); element.textContent = text; return element; };

export function installShield(fox, overlay) {
  const layer = $("#shield-layer");
  const trigger = $("#shield");
  let active = null;
  let opened = null;
  function close({ restore = true } = {}) {
    if (layer.hidden) return;
    layer.hidden = true;
    opened = null;
    trigger.setAttribute("aria-expanded", "false");
    overlay("shield", false, { refocusPage: false });
    if (restore && !trigger.hidden) trigger.focus();
  }
  function render() {
    const protection = active.shield;
    $("#shield-title").textContent = new URL(active.url).hostname;
    const toggle = $("#shield-toggle");
    toggle.textContent = `Protections ${protection.enabled ? "on" : "off"} for this site`;
    toggle.setAttribute("aria-checked", String(protection.enabled));
    const popups = $("#shield-popups");
    popups.hidden = protection.overlayBlocker === undefined || !protection.overlayBlocker && !protection.popupsAllowed;
    popups.setAttribute("aria-checked", String(Boolean(protection.popupsAllowed)));
    $("#shield-status").textContent = !protection.enabled ? "Site blocking and fingerprint protection are paused. Global privacy settings still apply."
      : !protection.blockingEnabled ? "Ad and tracker blocking is disabled in Settings."
      : !protection.blockerReady ? "Filter lists are not available yet."
      : protection.basicRules ? "Ad and tracker blocking is active with basic rules for now. Some ads may get through."
      : "Ad and tracker blocking is active.";
    const labels = [["Trackers blocked", protection.counts.trackers], ["Ads blocked", protection.counts.ads], ["Consent requests blocked", protection.counts.consent], ["Banners and pop-ups closed", protection.counts.cookies], ["Fingerprinting attempts", "Not measured"]];
    $("#shield-categories").replaceChildren(...labels.flatMap(([label, value]) => [node("dt", label), node("dd", String(value ?? 0))]));
    const domains = protection.domains.map(({ domain, total }) => node("li", `${domain} (${total})`));
    $("#shield-domains").replaceChildren(...(domains.length ? domains : [node("li", "No blocked third-party requests on this page.")]));
    $("#shield-connection").textContent = new URL(active.url).protocol === "https:" ? "Connection: HTTPS (encrypted)" : "Connection: HTTP (not encrypted)";
    $("#shield-signals").textContent = `Fingerprint protection: ${protection.fingerprint ? "on" : "off"}. Cookie banner protection: ${protection.cookieBanners ? "on" : "off"}. HTTPS upgrades: ${protection.httpsOnly ? "on" : "off"}. Global Privacy Control: ${protection.gpc ? "on" : "off"}.`;
  }
  trigger.addEventListener("click", () => {
    if (!layer.hidden) return close();
    if (!active?.shield) return;
    opened = { id: active.id, document: active.shield.document };
    render();
    layer.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    overlay("shield", true);
    $("#shield-close").focus();
  });
  $("#shield-close").addEventListener("click", () => close());
  $("#shield-toggle").addEventListener("click", async () => {
    const id = opened?.id;
    close();
    if (id) await fox.toggleSiteBlocking(id);
  });
  $("#shield-popups").addEventListener("click", async () => {
    const id = opened?.id;
    close();
    if (id) await fox.togglePopupsAllowed?.(id);
  });
  $("#shield-report").addEventListener("click", event => {
    event.preventDefault(); close(); void fox.runCommand("privacy-report");
  });
  layer.addEventListener("click", event => { if (event.target === layer) close(); });
  layer.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
    if (event.key === "Tab") {
      const controls = [...layer.querySelectorAll("button, a[href]")].filter(element => !element.disabled);
      const first = controls[0]; const last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });
  return {
    update(tab) {
      active = tab;
      if (!opened) return;
      if (!tab?.blockingSite || tab.id !== opened.id || tab.shield?.document !== opened.document) close({ restore: false });
      else render();
    }
  };
}

export function createPeekUi(fox) {
  const layer = document.querySelector("#peek-layer");
  const card = document.querySelector("#peek-card");
  const title = document.querySelector("#peek-title");
  const domain = document.querySelector("#peek-domain");
  const icon = document.querySelector("#peek-icon");
  const snapshot = document.querySelector("#peek-snapshot");
  const first = document.querySelector("#peek-tab");
  const last = document.querySelector("#peek-close");
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let current = null;
  let openingTimer = null;
  let animation = null;
  let closing = false;
  const action = name => current && fox.peekAction?.(current.id, name, motion.matches);
  const place = (element, bounds) => {
    Object.assign(element.style, { left: `${bounds.x}px`, top: `${bounds.y}px`, width: `${bounds.width}px`, height: `${bounds.height}px` });
  };
  const animate = close => {
    animation?.cancel();
    if (!motion.matches && card.animate) animation = card.animate(close
      ? [{ transform: "scale(1)", opacity: 1 }, { transform: "scale(.96)", opacity: 0 }]
      : [{ transform: "scale(.96)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }],
    { duration: 160, easing: "ease-out", fill: "both" });
  };

  function render(next) {
    if (!next) {
      clearTimeout(openingTimer);
      animation?.cancel();
      current = null;
      closing = false;
      layer.hidden = true;
      snapshot.removeAttribute("src");
      return;
    }
    const isNew = current?.id !== next.id;
    current = next;
    if (!next.bounds) return;
    const { area, card: bounds } = next.bounds;
    place(layer, area);
    place(card, { ...bounds, x: bounds.x - area.x, y: bounds.y - area.y });
    layer.hidden = false;
    title.textContent = next.title;
    try { domain.textContent = new URL(next.url).host; } catch { domain.textContent = ""; }
    icon.hidden = !next.favicon;
    if (next.favicon && icon.getAttribute("src") !== next.favicon) icon.src = next.favicon;
    if (isNew) {
      closing = false;
      snapshot.hidden = true;
      snapshot.removeAttribute("src");
      clearTimeout(openingTimer);
      animate(false);
      first.focus({ preventScroll: true });
      const id = next.id;
      openingTimer = setTimeout(() => {
        if (current?.id === id) void fox.peekAction?.(id, "ready", motion.matches);
      }, motion.matches ? 0 : 160);
    }
    if (next.closing && !closing) {
      closing = true;
      snapshot.hidden = !next.snapshot;
      if (next.snapshot) snapshot.src = next.snapshot;
      animate(true);
    }
  }

  first.addEventListener("click", () => action("tab"));
  document.querySelector("#peek-split").addEventListener("click", () => action("split"));
  last.addEventListener("click", () => action("close"));
  layer.addEventListener("click", event => { if (event.target === layer) action("close"); });
  layer.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); action("close"); }
    if (event.key === "F6" || (event.key === "Tab" && ((!event.shiftKey && event.target === last) || (event.shiftKey && event.target === first)))) {
      event.preventDefault(); action("focus");
    }
  });
  window.addEventListener("focus", () => {
    if (current && document.querySelector("#palette")?.hidden) first.focus({ preventScroll: true });
  });
  icon.addEventListener("error", () => { icon.hidden = true; });
  fox.onPeek?.(render);
  return { render };
}

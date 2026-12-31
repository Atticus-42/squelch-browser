// The centre follows the watched fraction; half-width clamping keeps the ink inside the line.
export function heldPlace(document, share) {
  if (typeof share !== "number" || !Number.isFinite(share)) return null;
  const node = tag => document.createElementNS("http://www.w3.org/2000/svg", tag);
  const bolt = node("svg");
  bolt.setAttribute("class", "held-place");
  bolt.setAttribute("viewBox", "0 0 16 24");
  bolt.setAttribute("aria-hidden", "true");
  bolt.setAttribute("focusable", "false");
  bolt.style.left = `clamp(var(--held-half, 4px), ${Math.max(0, Math.min(1, share)) * 100}%, calc(100% - var(--held-half, 4px)))`;
  const ink = node("path");
  ink.setAttribute("d", "M10 1L2 13H7L5 23L14 10H9Z");
  bolt.appendChild(ink);
  return bolt;
}

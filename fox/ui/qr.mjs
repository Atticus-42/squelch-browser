const $ = selector => document.querySelector(selector);
const details = await globalThis.foxQr?.details().catch(() => null);

if (!details) {
  $("#hint").hidden = true;
  $("#code").hidden = true;
  $("#problem").hidden = false;
  $("#problem").textContent = "This code is no longer available.";
} else {
  $("#address").textContent = details.url;
  if (details.svg) {
    const svg = new DOMParser().parseFromString(details.svg, "image/svg+xml").documentElement;
    $("#code").dataset.version = String(details.version);
    $("#code").replaceChildren(document.importNode(svg, true));
  } else {
    $("#code").hidden = true;
    $("#problem").hidden = false;
    $("#problem").textContent = "This address is too long for a QR code.";
  }
}
$("#close").addEventListener("click", () => window.close());
document.addEventListener("keydown", event => { if (event.key === "Escape") window.close(); });
$("#close").focus();

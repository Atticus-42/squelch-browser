// Draws the toast the browser UI sent and reports its size, so the view can be fitted to it.
const box = document.getElementById("toast");
let shown = 0;

function report() {
  const rect = box.getBoundingClientRect();
  window.foxToast.size(Math.ceil(rect.width), Math.ceil(rect.height));
}

window.foxToast.onRender(toast => {
  const pieces = [];
  let index = 0;
  for (const part of toast.parts) {
    if (part.button) {
      const at = index++;
      const button = Object.assign(document.createElement("button"), { type: "button", textContent: part.text, disabled: part.disabled });
      button.tabIndex = -1;
      if (at === toast.focused) button.classList.add("focused");
      button.addEventListener("click", () => window.foxToast.click(at));
      pieces.push(button);
    } else if (part.text.trim()) {
      pieces.push(Object.assign(document.createElement("span"), { textContent: part.text.trim() }));
    }
  }
  box.replaceChildren(...pieces);
  if (toast.style.background) box.style.background = toast.style.background;
  if (toast.style.color) box.style.color = toast.style.color;
  if (toast.style.font) box.style.fontFamily = toast.style.font;
  report();
  // Fade in once per appearance; a changed toast (a button turning disabled) just redraws.
  const now = ++shown;
  requestAnimationFrame(() => { if (now === shown) box.classList.add("show"); });
});

box.addEventListener("mouseenter", () => window.foxToast.hover(true));
box.addEventListener("mouseleave", () => window.foxToast.hover(false));

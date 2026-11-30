// Keep custom manager dialogs keyboard-contained without changing their layout.
export function createModal(overlay, { cancel, initialFocus, fallbackFocus } = {}) {
  const doc = overlay.ownerDocument;
  let opener = null;
  let previousInert = [];
  let active = false;
  const controls = () => [...overlay.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
    .filter(node => !node.disabled && node.tabIndex >= 0 && !node.closest('[hidden], [inert]'));
  const focusFirst = () => (overlay.querySelector(initialFocus) ?? controls()[0])?.focus();
  const onFocus = event => {
    if (active && !overlay.contains(event.target)) focusFirst();
  };
  const onKey = event => {
    if (!active) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      overlay.querySelector(cancel)?.click();
    } else if (event.key === 'Tab') {
      const nodes = controls();
      const first = nodes[0];
      const last = nodes.at(-1);
      if (!nodes.length || (event.shiftKey ? doc.activeElement === first : doc.activeElement === last) || !overlay.contains(doc.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
  };
  return {
    open() {
      if (active) return;
      opener = doc.activeElement;
      overlay.hidden = false;
      active = true;
      previousInert = [...doc.body.children].filter(node => node !== overlay && !node.contains(overlay)).map(node => [node, node.inert]);
      for (const [node] of previousInert) node.inert = true;
      doc.addEventListener('focusin', onFocus);
      doc.addEventListener('keydown', onKey, true);
      focusFirst();
    },
    close() {
      overlay.hidden = true;
      if (!active) return;
      active = false;
      doc.removeEventListener('focusin', onFocus);
      doc.removeEventListener('keydown', onKey, true);
      for (const [node, inert] of previousInert) node.inert = inert;
      const target = opener?.isConnected && !opener.disabled && !opener.closest('[hidden], [inert]') ? opener : doc.querySelector(fallbackFocus);
      target?.focus();
    }
  };
}

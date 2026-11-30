import test from "node:test";
import assert from "node:assert/strict";
import { peekBounds, peekUrl, peekPageShortcut, createPeekController } from "../peek.mjs";
import { EventEmitter } from "node:events";

test("Peek accepts web addresses and rejects executable or credentialled destinations", () => {
  assert.equal(peekUrl("https://example.com/a#b"), "https://example.com/a#b");
  assert.equal(peekUrl("example.com/a"), "https://example.com/a");
  for (const input of [null, "", "javascript:alert(1)", "file:///secret", "data:text/html,hi", "https://user:pass@example.com"]) {
    assert.equal(peekUrl(input), null);
  }
});

function fixture(options = {}) {
  let state = { activeTabId: "source", activeWorkspace: "private", tabs: [{ id: "source", workspaceId: "private" }] };
  const session = {};
  const source = { webContents: { session, focus() {} } };
  const created = [];
  const adopted = [];
  const win = {
    tabManager: {
      getState: () => state, getActiveView: () => source,
      createTab(url, options) { adopted.push({ url, ...options }); return "promoted"; }
    },
    fox: { attachPeekView(view) { this.preview = view; }, uiView: { webContents: { focus() {} } } }
  };
  const controller = createPeekController({ win, createView(options) {
    const contents = new EventEmitter();
    Object.assign(contents, {
      session: options.webPreferences.session, url: "", closed: false,
      loadURL(url) { this.url = url; }, getURL() { return this.url; }, getTitle: () => "Preview",
      setWindowOpenHandler(handler) { this.openWindow = handler; }, focus() {},
      close() { this.closed = true; this.emit("destroyed"); }, isDestroyed() { return this.closed; }
    });
    const view = { webContents: contents, setVisible() {} };
    created.push(view);
    return view;
  }, onChange() {}, ...options });
  return { controller, created, adopted, session, win, switchTab() { state = { ...state, activeTabId: "other" }; controller.reconcile(); } };
}

test("Peek shares its source session, keeps new-window links inside, and closes on tab switch", () => {
  const { controller, created, session, switchTab } = fixture();
  assert.equal(controller.open("https://example.com/one"), true);
  const contents = created[0].webContents;
  assert.equal(contents.session, session);
  assert.deepEqual(contents.openWindow({ url: "https://example.com/two" }), { action: "deny" });
  assert.equal(contents.url, "https://example.com/two");
  switchTab();
  assert.equal(controller.state(), null);
  assert.equal(contents.closed, true);
});

test("Peek replacement destroys the old view and promotion releases the live view without closing it", () => {
  const { controller, created, adopted } = fixture();
  controller.open("https://example.com/one");
  controller.open("https://example.com/two");
  assert.equal(created[0].webContents.closed, true);
  assert.equal(controller.promote(), "promoted");
  assert.equal(created[1].webContents.closed, false);
  assert.equal(adopted[0].existingView, created[1]);
  assert.equal(adopted[0].openerId, "source");
  assert.equal(adopted[0].workspaceId, "private");
  assert.equal(controller.state(), null);
});

test("page shortcuts in Peek act on the preview, not on the tab behind it", async () => {
  const key = (key, mods = {}) => ({ type: "keyDown", key, ...mods });
  assert.equal(peekPageShortcut(key("p", { control: true })), "print");
  assert.equal(peekPageShortcut(key("w", { control: true })), "close");
  assert.equal(peekPageShortcut(key("F4", { control: true })), "close");
  for (const input of [key("s", { control: true }), key("f", { control: true }), key("u", { meta: true }), key("d", { control: true }),
    key("G", { control: true, shift: true }), key("F3"), key("=", { control: true }), key("-", { control: true }), key("0", { control: true })]) {
    assert.equal(peekPageShortcut(input), "ignore", JSON.stringify(input));
  }
  // Browser shortcuts still reach the window.
  for (const input of [key("t", { control: true }), key("l", { control: true }), key("p", { control: true, alt: true }), key("a"), { type: "keyUp", key: "p", control: true }]) {
    assert.equal(peekPageShortcut(input), null, JSON.stringify(input));
  }

  const sent = [];
  const { controller, created } = fixture({ shortcuts: input => { sent.push(input.key); return true; } });
  controller.open("https://example.com/one");
  const contents = created.at(-1).webContents;
  let printed = 0;
  contents.print = () => { printed++; };
  const press = input => { const event = { prevented: false, preventDefault() { this.prevented = true; } }; contents.emit("before-input-event", event, input); return event.prevented; };
  assert.equal(press(key("p", { control: true })), true);
  assert.equal(printed, 1);
  assert.equal(press(key("s", { control: true })), true);
  assert.deepEqual(sent, [], "save and print never reach the window's shortcut handler");
  assert.equal(press(key("t", { control: true })), true);
  assert.deepEqual(sent, ["t"]);
  assert.equal(press(key("w", { control: true })), true);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(contents.closed, true, "Ctrl+W closes the preview");
  assert.equal(controller.state(), null);
});

test("Peek rejects unsafe destinations before allocating a view", () => {
  const { controller, created } = fixture();
  assert.equal(controller.open("javascript:alert(1)"), false);
  assert.equal(created.length, 0);
});

test("Peek stays centred within the page area and leaves room for its header", () => {
  assert.deepEqual(peekBounds({ x: 240, y: 100, width: 1000, height: 600 }), {
    card: { x: 330, y: 154, width: 820, height: 492 },
    page: { x: 330, y: 198, width: 820, height: 448 }
  });
  const { card, page } = peekBounds({ x: 0, y: 38, width: 100, height: 30 });
  assert.equal(card.width, 82);
  assert.equal(card.height, 25);
  assert.equal(page.height, 0);
});

import test from "node:test";
import assert from "node:assert/strict";
import { buildContextMenuTemplate } from "../context-menu.mjs";

function recorder() {
  const calls = [];
  const actions = new Proxy({}, { get: (_target, name) => (...args) => calls.push([name, ...args]) });
  return { calls, actions };
}

// Menu letters ("&") are Windows keyboard hints; compare the visible text.
const plain = label => label.replace(/&(&?)/gu, "$1");
const labels = template => template.map(item => item.type === "separator" ? "---" : plain(item.label));
const click = (template, label) => template.find(item => item.label && plain(item.label) === label).click();

test("offers Peek for safe links only while enabled", () => {
  const calls = [];
  const actions = { openPeek: url => calls.push(url) };
  const menu = buildContextMenuTemplate({ linkURL: "https://example.com/path" }, { peek: true }, actions);
  assert.ok(labels(menu).includes("Open link in Peek"));
  click(menu, "Open link in Peek");
  assert.deepEqual(calls, ["https://example.com/path"]);
  assert.ok(!labels(buildContextMenuTemplate({ linkURL: "https://example.com/" }, { peek: false }, actions)).includes("Open link in Peek"));
  assert.deepEqual(buildContextMenuTemplate({ linkURL: "javascript:alert(1)" }, { peek: true, page: false }, actions), []);
});

test("offers link actions for web links and ignores script or file links", () => {
  const { calls, actions } = recorder();
  const menu = buildContextMenuTemplate({ linkURL: "https://fox.example/a" }, {}, actions);
  assert.deepEqual(labels(menu), ["Open link in new tab", "Open link in private tab", "Copy link address", "Save link with Squelch", "Add link to reading list", "Download video from link…"]);
  click(menu, "Open link in new tab");
  click(menu, "Copy link address");
  assert.deepEqual(calls, [["openTab", "https://fox.example/a"], ["copyText", "https://fox.example/a"]]);

  for (const linkURL of ["javascript:alert(1)", "file:///c:/secret.txt"]) {
    assert.equal(labels(buildContextMenuTemplate({ linkURL }, {}, actions)).includes("Open link in new tab"), false);
  }
});

test("offers image, selection search, and editing actions", () => {
  const { calls, actions } = recorder();
  const image = buildContextMenuTemplate({ mediaType: "image", srcURL: "https://fox.example/fox.png", x: 4, y: 9 }, {}, actions);
  assert.deepEqual(labels(image), ["Open image in new tab", "Save image", "Save image as", "Copy image", "Copy image address"]);
  click(image, "Copy image");
  click(image, "Save image");
  image.find(item => item.label?.replace(/&/gu, "") === "Save image as").submenu.find(item => item.label === "JPG").click();

  const selected = buildContextMenuTemplate({ selectionText: "  red fox habitat  " }, {}, actions);
  assert.deepEqual(labels(selected), ["Copy", "---", "Search DuckDuckGo for “red fox habitat”", "Translate selection", "Is this true? (fact check)"]);
  click(selected, "Search DuckDuckGo for “red fox habitat”");
  click(selected, "Translate selection");

  const editable = buildContextMenuTemplate({ isEditable: true, editFlags: { canPaste: false } }, {}, actions);
  assert.equal(buildContextMenuTemplate({ linkURL: "https://a.example/" }, {}, actions)[2].label, "Copy link addr&ess", "Chrome's E key");
  assert.match(buildContextMenuTemplate({ selectionText: "R&D" }, {}, actions).find(item => /Search/u.test(item.label ?? "")).label, /R&&D/);
  assert.deepEqual(labels(editable), ["Undo", "Redo", "---", "Cut", "Copy", "Paste", "Paste as plain text", "Select all"]);
  assert.equal(editable.find(item => item.label && plain(item.label) === "Paste").enabled, false);
  click(editable, "Cut");
  assert.deepEqual(calls, [["copyImageAt", 4, 9], ["saveImage", "https://fox.example/fox.png", "auto"], ["saveImage", "https://fox.example/fox.png", "jpg"], ["search", "red fox habitat"], ["translateSelection", "red fox habitat"], ["edit", "cut"]]);
});

test("shows page navigation only for plain page clicks, reflecting history", () => {
  const { actions } = recorder();
  const menu = buildContextMenuTemplate({}, { canGoBack: true, canGoForward: false }, actions);
  assert.deepEqual(labels(menu), ["Back", "Forward", "Reload", "---", "Select all", "Find in page…", "Reader view", "Translate page", "Take screenshot", "Download all links…", "Fact-check this page…", "Add page to reading list", "Download video from this page…"]);
  assert.equal(menu[0].enabled, true);
  assert.equal(menu[1].enabled, false);
  assert.deepEqual(buildContextMenuTemplate({}, { page: false }, actions), []);
});

test("offers picture in picture and video links for videos", () => {
  const { calls, actions } = recorder();
  const menu = buildContextMenuTemplate({ mediaType: "video", srcURL: "https://cdn.example/v.mp4", x: 10, y: 20 }, {}, actions);
  assert.deepEqual(labels(menu), ["Picture in picture", "Open video in new tab", "Copy video address"]);
  click(menu, "Picture in picture");
  assert.deepEqual(calls, [["pictureInPicture", 10, 20]]);
  const blobVideo = buildContextMenuTemplate({ mediaType: "video", srcURL: "blob:https://x.example/1" }, {}, actions);
  assert.deepEqual(labels(blobVideo), ["Picture in picture"]);
});

test("a misspelled word gets its suggestions first, then Add to dictionary, then a separator before the edit items", () => {
  const { calls, actions } = recorder();
  const params = { isEditable: true, misspelledWord: "teh", dictionarySuggestions: ["the", "Tech", "t&h", "", "ten", "tea", "tee", "tel"] };
  const menu = buildContextMenuTemplate(params, { page: true }, actions);
  const shown = labels(menu);
  assert.deepEqual(shown.slice(0, 8), ["the", "Tech", "t&h", "ten", "tea", "---", "Add to dictionary", "---"]);
  assert.equal(shown[8], "Undo");
  assert.equal(menu[2].label, "t&&h", "ampersands in a suggestion are escaped");
  click(menu, "Tech");
  click(menu, "Add to dictionary");
  assert.deepEqual(calls, [["replaceMisspelling", "Tech"], ["addToDictionary", "teh"]]);
});

test("a misspelled word with no suggestions says so, and a correct word gets no spelling items", () => {
  const { actions } = recorder();
  const none = buildContextMenuTemplate({ isEditable: true, misspelledWord: "zzqx", dictionarySuggestions: [] }, {}, actions);
  assert.equal(none[0].label, "No spelling suggestions");
  assert.equal(none[0].enabled, false);
  assert.ok(labels(none).includes("Add to dictionary"));
  const fine = buildContextMenuTemplate({ isEditable: true, misspelledWord: "", dictionarySuggestions: [] }, {}, actions);
  assert.equal(labels(fine)[0], "Undo");
  assert.equal(labels(buildContextMenuTemplate({ isEditable: true, misspelledWord: "teh", dictionarySuggestions: ["the"] }, {}, { edit() {} })).includes("the"), false, "needs the replace action");
});

import { imageSearchName, imageSearchUrl } from "./image-search.mjs";
import { normalizeNavigationUrl } from "./url-policy.mjs";
import { waybackUrl } from "./wayback.mjs";

const SEARCH_PREVIEW = 32;
const MAX_SPELLING_SUGGESTIONS = 5;

function webUrl(value) {
  const url = normalizeNavigationUrl(value);
  return url && url.href === new URL(value).href ? url.href : null;
}

function safeWebUrl(value) {
  try { return webUrl(value); } catch { return null; }
}

function withSeparators(groups) {
  const items = [];
  for (const group of groups.filter(group => group.length)) {
    if (items.length) items.push({ type: "separator" });
    items.push(...group);
  }
  return items;
}

// Builds an Electron menu template for a right-click. "&" marks the same underlined letter
// Chrome uses (e.g. E for "Copy link address") so muscle memory carries over. `params` is Electron's context-menu
// params; `actions` performs each command. Only http(s) links and images can be opened.
export function buildContextMenuTemplate(params, { canGoBack = false, canGoForward = false, page = true, searchName = "DuckDuckGo", peek = false, archive = false, imageSearch = null, qr = false, squelch = false } = {}, actions) {
  const link = safeWebUrl(params?.linkURL);
  const image = params?.mediaType === "image" ? params.srcURL : "";
  const imageUrl = safeWebUrl(image);
  const selection = typeof params?.selectionText === "string" ? params.selectionText.trim() : "";
  const editable = Boolean(params?.isEditable);
  const flags = params?.editFlags ?? {};

  // Spelling: the spell checker's suggestions come first, then "Add to dictionary".
  const misspelled = typeof params?.misspelledWord === "string" ? params.misspelledWord.trim() : "";
  const escapeLabel = text => String(text).replace(/&/gu, "&&");
  const spellingGroup = misspelled && actions.replaceMisspelling ? [
    ...(Array.isArray(params.dictionarySuggestions) ? params.dictionarySuggestions : [])
      .filter(item => typeof item === "string" && item.trim()).slice(0, MAX_SPELLING_SUGGESTIONS)
      .map(suggestion => ({ label: escapeLabel(suggestion.slice(0, 60)), click: () => actions.replaceMisspelling(suggestion) })),
    ...(!(Array.isArray(params.dictionarySuggestions) && params.dictionarySuggestions.some(item => typeof item === "string" && item.trim()))
      ? [{ label: "No spelling suggestions", enabled: false }] : []),
    ...(actions.addToDictionary ? [{ type: "separator" }, { label: "Add to &dictionary", click: () => actions.addToDictionary(misspelled) }] : [])
  ] : [];

  const linkGroup = link ? [
    { label: "Open link in new &tab", click: () => actions.openTab(link) },
    ...(peek && actions.openPeek ? [{ label: "Open link in Peek", click: () => actions.openPeek(link) }] : []),
    ...(actions.openPrivate ? [{ label: "Open link in pri&vate tab", click: () => actions.openPrivate(link) }] : []),
    { label: "Copy link addr&ess", click: () => actions.copyText(link) },
    { label: "Save lin&k with Squelch", click: () => actions.downloadLink(link) },
    ...(actions.addToReadingList ? [{ label: "Add link to reading &list", click: () => actions.addToReadingList(link, params?.linkText || "") }] : []),
    ...(actions.downloadVideo ? [{ label: "Download video from lin&k…", click: () => actions.downloadVideo(link) }] : []),
    ...(archive && actions.viewArchived && waybackUrl(link) ? [{ label: "View archived copy of link", click: () => actions.viewArchived(link) }] : []),
    ...(qr && actions.showQr ? [{ label: "QR code for link", click: () => actions.showQr(link) }] : [])
  ] : [];
  const imageGroup = image ? [
    ...(imageUrl ? [{ label: "Open &image in new tab", click: () => actions.openTab(imageUrl) }] : []),
    ...(actions.saveImage && (imageUrl || image.startsWith("data:image/")) ? [
      { label: "Sa&ve image", click: () => actions.saveImage(image, "auto") },
      { label: "Save image &as", submenu: [
        { label: "JPG", click: () => actions.saveImage(image, "jpg") },
        { label: "PNG", click: () => actions.saveImage(image, "png") },
        { label: "Original format", click: () => actions.saveImage(image, "original") }
      ] }
    ] : []),
    { label: "Cop&y image", click: () => actions.copyImageAt(params.x, params.y) },
    ...(imageUrl ? [{ label: "C&opy image address", click: () => actions.copyText(imageUrl) }] : []),
    ...(imageSearch && actions.searchImage && imageSearchUrl(imageSearch, imageUrl) ? [{ label: `Search image with ${imageSearchName(imageSearch)}`, click: () => actions.searchImage(imageSearch, imageUrl) }] : [])
  ] : [];
  const video = params?.mediaType === "video" ? safeWebUrl(params.srcURL) : null;
  const videoGroup = params?.mediaType === "video" ? [
    { label: "&Picture in picture", click: () => actions.pictureInPicture(params.x, params.y) },
    ...(video ? [
      { label: "Open &video in new tab", click: () => actions.openTab(video) },
      { label: "C&opy video address", click: () => actions.copyText(video) }
    ] : [])
  ] : [];
  const editGroup = editable ? [
    { label: "&Undo", accelerator: "CmdOrCtrl+Z", enabled: flags.canUndo !== false, click: () => actions.edit("undo") },
    { label: "&Redo", accelerator: "CmdOrCtrl+Y", enabled: flags.canRedo !== false, click: () => actions.edit("redo") },
    { type: "separator" },
    { label: "Cu&t", accelerator: "CmdOrCtrl+X", enabled: flags.canCut !== false, click: () => actions.edit("cut") },
    { label: "&Copy", accelerator: "CmdOrCtrl+C", enabled: flags.canCopy !== false, click: () => actions.edit("copy") },
    { label: "&Paste", accelerator: "CmdOrCtrl+V", enabled: flags.canPaste !== false, click: () => actions.edit("paste") },
    { label: "Paste as plain te&xt", accelerator: "CmdOrCtrl+Shift+V", enabled: flags.canPaste !== false, click: () => actions.edit("pasteAndMatchStyle") },
    { label: "Select &all", accelerator: "CmdOrCtrl+A", enabled: flags.canSelectAll !== false, click: () => actions.edit("selectAll") }
  ] : selection ? [
    { label: "&Copy", accelerator: "CmdOrCtrl+C", click: () => actions.edit("copy") }
  ] : [];
  const searchGroup = selection ? [{
    // "&" marks a keyboard letter in menus, so literal ampersands in the selection are doubled.
    label: `&Search ${String(searchName).replace(/&/gu, "&&")} for “${(selection.length > SEARCH_PREVIEW ? `${selection.slice(0, SEARCH_PREVIEW)}…` : selection).replace(/&/gu, "&&")}”`,
    click: () => actions.search(selection)
  }, ...(actions.translateSelection ? [{ label: "T&ranslate selection", click: () => actions.translateSelection(selection) }] : []),
  ...(actions.factCheck && page && selection.length >= 12 ? [{ label: "Is this &true? (fact check)", click: () => actions.factCheck(selection) }] : [])] : [];
  const pageGroup = page && !link && !image && !videoGroup.length && !selection && !editable ? [
    { label: "&Back", accelerator: "Alt+Left", enabled: canGoBack, click: () => actions.back() },
    { label: "&Forward", accelerator: "Alt+Right", enabled: canGoForward, click: () => actions.forward() },
    { label: "&Reload", accelerator: "CmdOrCtrl+R", click: () => actions.reload() },
    { type: "separator" },
    { label: "Select &all", accelerator: "CmdOrCtrl+A", click: () => actions.edit("selectAll") },
    { label: "Find in pa&ge…", accelerator: "CmdOrCtrl+F", click: () => actions.find() },
    { label: "Reader &view", accelerator: "F9", click: () => actions.reader() },
    ...(actions.translatePage ? [{ label: "&Translate page", click: () => actions.translatePage() }] : []),
    ...(actions.screenshot ? [{ label: "Ta&ke screenshot", accelerator: "CmdOrCtrl+Shift+S", click: () => actions.screenshot() }] : []),
    { label: "&Download all links…", click: () => actions.downloadAllLinks() },
    ...(actions.factCheck ? [{ label: "Fact-&check this page…", click: () => actions.factCheck() }] : []),
    ...(actions.addToReadingList ? [{ label: "Add page to reading list", click: () => actions.addToReadingList() }] : []),
    ...(actions.downloadVideo ? [{ label: "Download &video from this page…", click: () => actions.downloadVideo() }] : []),
    ...(archive && actions.viewArchived && waybackUrl(params?.pageURL) ? [{ label: "View archived copy", click: () => actions.viewArchived(params.pageURL) }] : []),
    ...(qr && actions.showQr && /^https?:/u.test(params?.pageURL ?? "") ? [{ label: "QR code for this page", click: () => actions.showQr(params.pageURL) }] : [])
  ] : [];

  // Hides whatever was right-clicked on this site. Not offered inside text fields, where a click is for editing.
  const squelchGroup = page && squelch && actions.squelchThis && !editable ? [{ label: "S&quelch this", click: () => actions.squelchThis(params?.x, params?.y) }] : [];

  return withSeparators([spellingGroup, linkGroup, imageGroup, videoGroup, editGroup, searchGroup, pageGroup, squelchGroup]);
}

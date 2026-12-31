// Loads ui/app.mjs as a classic script for JSDOM tests. JSDOM can't run ES module imports,
// so the imported UI helpers are injected as window globals and the imports are stripped.
import { readFile } from "node:fs/promises";
import { createPeekUi } from "../ui/peek.mjs";
import { inlineCompletion } from "../omnibox.mjs";
import { progressKey } from "../film-key.mjs";
import { drawCover } from "../ui/film-cover.mjs";
import { heldPlace } from "../ui/held-place.mjs";
import { formatLeft } from "../ui/film-info.mjs";
import { filmHeading, filmRows, timeLimit } from "../ui/film-rows.mjs";
import { normalizeNavigationUrl, resolveAddressInput } from "../url-policy.mjs";

const here = new URL("../ui/", import.meta.url);

export async function appSource(window) {
  window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.createPeekUi = window.eval(`(${createPeekUi.toString()})`);
  window.normalizeNavigationUrl = normalizeNavigationUrl;
  window.resolveAddressInput = resolveAddressInput;
  window.inlineCompletion = inlineCompletion;
  Object.assign(window, { progressKey, drawCover, heldPlace, formatLeft, filmHeading, filmRows, timeLimit });
  const boosts = (await readFile(new URL("boosts.mjs", here), "utf8")).replace("export function", "function");
  const model = (await readFile(new URL("palette-model.mjs", here), "utf8")).replace(/^export /gmu, "");
  const app = (await readFile(new URL("app.mjs", here), "utf8"))
    .replace(/^import .*;\s*$/gmu, "")
    .replace("installShield(fox, overlay)", "({ update() {} })");
  return `${boosts}\n${model}\n${app}`;
}

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { availableParallelism } from "node:os";

// Squelch translates pages on this PC with Bergamot, the engine Firefox uses, and Firefox's own
// published models. Only the language packs are downloaded; page text never leaves the device.
export const MODELS_URL = "https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records";
export const ATTACHMENTS_URL = "https://firefox-settings-attachments.cdn.mozilla.net/";
const PIVOT = "en";
const REGISTRY_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

// Firefox marks some models for other platforms or channels; keep the ones desktop release uses.
export function matchesDesktop(expression, env = { "env.appinfo.OS": "WINNT", "env.channel": "release" }) {
  if (!expression || !expression.trim()) return true;
  return expression.split("||").some(part => part.split("&&").every(test => {
    const match = /^\s*\(?\s*(env\.[\w.]+)\s*(==|!=)\s*'([^']*)'\s*\)?\s*$/u.exec(test);
    if (!match) return false;
    return match[2] === "==" ? env[match[1]] === match[3] : env[match[1]] !== match[3];
  }));
}

const newer = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }) > 0;

// Newest desktop model per language pair: { "ja|en": { from, to, version, files: { model: {url, hash, size}, ... } } }
export function buildRegistry(records) {
  const pairs = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    if (!record?.fromLang || !record?.toLang || !record.attachment?.location || !/^[0-9a-f]{64}$/u.test(record.attachment.hash ?? "")) continue;
    if (!matchesDesktop(record.filter_expression)) continue;
    const key = `${record.fromLang}|${record.toLang}`;
    const current = pairs.get(key);
    if (!current || newer(record.version, current.version)) {
      pairs.set(key, { from: record.fromLang, to: record.toLang, version: record.version, files: {} });
    }
    const entry = pairs.get(key);
    if (entry.version === record.version) {
      entry.files[record.fileType] = { url: ATTACHMENTS_URL + record.attachment.location, hash: record.attachment.hash, size: record.attachment.size ?? 0 };
    }
  }
  // A usable pack has a model, a shortlist, and its vocabulary.
  for (const [key, entry] of pairs) {
    const files = entry.files;
    if (!files.model || !files.lex || !(files.vocab || (files.srcvocab && files.trgvocab))) pairs.delete(key);
  }
  return pairs;
}

// Any language with a model to or from English can be translated, pivoting through English.
export function languagesOf(registry) {
  const sources = new Set([PIVOT]);
  const targets = new Set([PIVOT]);
  for (const { from, to } of registry.values()) {
    if (to === PIVOT) sources.add(from);
    if (from === PIVOT) targets.add(to);
  }
  return { sources, targets };
}

// The model pairs needed to go from one language to another.
export function routeFor(registry, from, to) {
  if (from === to) return [];
  if (registry.has(`${from}|${to}`)) return [registry.get(`${from}|${to}`)];
  const out = registry.get(`${from}|${PIVOT}`);
  const back = registry.get(`${PIVOT}|${to}`);
  if (from === PIVOT && back) return [back];
  if (to === PIVOT && out) return [out];
  return out && back ? [out, back] : null;
}

const ALIASES = { iw: "he", in: "id", no: "nb", "zh-cn": "zh-Hans", "zh-sg": "zh-Hans", "zh-hans": "zh-Hans", "zh-tw": "zh-Hant", "zh-hk": "zh-Hant", "zh-mo": "zh-Hant", "zh-hant": "zh-Hant", zh: "zh-Hans" };

// "ja-JP" → "ja", "zh-TW" → "zh-Hant".
export function normalizeLanguage(tag) {
  const clean = String(tag ?? "").trim().toLowerCase().replaceAll("_", "-");
  if (!clean || !/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/u.test(clean)) return "";
  if (ALIASES[clean]) return ALIASES[clean];
  const [base, region] = clean.split("-");
  if (base === "zh") return ["tw", "hk", "mo", "hant"].includes(region) ? "zh-Hant" : "zh-Hans";
  return ALIASES[base] ?? base;
}

export function languageName(code, locale = "en") {
  try {
    return new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/* Language detection: the page's declared language, checked against the writing system, with a
   common-word count for pages in Latin script that don't say. */
const SCRIPTS = [
  [/[぀-ヿ]/gu, "ja"], [/[가-힯ᄀ-ᇿ]/gu, "ko"], [/[฀-๿]/gu, "th"],
  [/[֐-׿]/gu, "he"], [/[؀-ۿ]/gu, "ar"], [/[Ѐ-ӿ]/gu, "ru"], [/[Ͱ-Ͽ]/gu, "el"],
  [/[ऀ-ॿ]/gu, "hi"], [/[ঀ-৿]/gu, "bn"], [/[஀-௿]/gu, "ta"], [/[ఀ-౿]/gu, "te"],
  [/[ಀ-೿]/gu, "kn"], [/[ഀ-ൿ]/gu, "ml"], [/[઀-૿]/gu, "gu"], [/[一-鿿]/gu, "zh"]
];
const TRADITIONAL = /[們這個來說國會學為開時對發還經後點應裡麼樣與讓機關問題實現電話]/gu;
const SIMPLIFIED = /[们这个来说国会学为开时对发还经后点应里么样与让机关问题实现电话]/gu;
const STOPWORDS = {
  en: "the and of to in is that for it with as was on are this be by you have not",
  de: "der die und das ist nicht ein eine zu den mit sich des auf für von dem im",
  fr: "le la les et des est une pour que dans qui pas sur du au avec ce il",
  es: "el la los las y que de en es por para una con del se no lo su",
  it: "il di che la è per non una sono della con del gli le un anche",
  pt: "o os que de não uma para com do da em é você mais dos ao",
  nl: "de het een en van is dat niet op te zijn voor met ook als",
  pl: "i w nie na się jest że do to z jak ale co tak dla",
  cs: "a je se na že v to s ale jak jsem být pro není také",
  sk: "a je sa na že v to s ale ako som byť pre nie aj",
  ro: "și de la în este că nu cu pe o un pentru mai din",
  hu: "a az és hogy nem is egy van meg de ez azt",
  sv: "och att det är som en på i inte för med jag har",
  da: "og at det er en på i ikke for med jeg til som har",
  fi: "ja on ei se että oli ovat mutta kun hän myös",
  tr: "ve bir bu da de için ile çok ne gibi olan daha",
  id: "yang dan di itu dengan untuk tidak ini dari dalam akan",
  vi: "và của là có không được những trong cho một người",
  ca: "el la i de que els les per és amb una del"
};
const STOP_SETS = Object.fromEntries(Object.entries(STOPWORDS).map(([code, words]) => [code, new Set(words.split(" "))]));

function scriptLanguage(text) {
  let best = null;
  let bestCount = 0;
  for (const [pattern, code] of SCRIPTS) {
    const count = text.match(pattern)?.length ?? 0;
    if (count > bestCount) [best, bestCount] = [code, count];
  }
  // Japanese mixes kanji with kana; a little kana means Japanese, not Chinese.
  const kana = text.match(SCRIPTS[0][0])?.length ?? 0;
  if (best === "zh" && kana > bestCount * 0.05) best = "ja";
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (!best || bestCount < Math.max(10, letters * 0.3)) return null;
  if (best === "zh") return (text.match(TRADITIONAL)?.length ?? 0) > (text.match(SIMPLIFIED)?.length ?? 0) ? "zh-Hant" : "zh-Hans";
  if (best === "ru") {
    if (/[іїєґ]/iu.test(text)) return "uk";
    if (/ў/iu.test(text)) return "be";
    if (/[ђћџљњ]/iu.test(text)) return "sr";
  }
  if (best === "ar") {
    if ((text.match(/[ٹڈڑںے]/gu)?.length ?? 0) > 3) return "ur";
    if ((text.match(/[پچژگ]/gu)?.length ?? 0) > 3) return "fa";
  }
  return best;
}

function wordLanguage(text) {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < 12) return null;
  const scores = Object.entries(STOP_SETS).map(([code, set]) => [code, words.filter(word => set.has(word)).length / words.length]);
  scores.sort((a, b) => b[1] - a[1]);
  const [[code, score], [, second]] = scores;
  return score >= 0.08 && score >= second * 1.3 ? code : null;
}

export function detectLanguage({ declared = "", sample = "" } = {}) {
  const text = String(sample).slice(0, 5000);
  const byScript = scriptLanguage(text);
  const said = normalizeLanguage(declared);
  if (byScript) return said && said.split("-")[0] === byScript.split("-")[0] ? said : byScript;
  if (said) {
    // Plenty of sites leave lang="en" from a template; trust the words when they clearly disagree.
    const byWords = wordLanguage(text);
    return byWords && byWords !== said && said === "en" ? byWords : said;
  }
  return wordLanguage(text) ?? "";
}

/* The translation service */
export function createTranslationService({
  cacheDir, fetchImpl = fetch, now = Date.now, onDownload = () => {}, packsTimeoutMs = 3000,
  workers = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))),
  loadEngine = () => import("./vendor/bergamot/translator.js")
}) {
  if (typeof cacheDir !== "string" || !cacheDir) throw new TypeError("A cache folder is required");
  const registryFile = join(cacheDir, "models.json");
  const packsDir = join(cacheDir, "packs");
  let registryPromise = null;
  let translatorPromise = null;
  const downloads = new Map();

  async function fetchRegistry() {
    let cached = null;
    try {
      cached = JSON.parse(await readFile(registryFile, "utf8"));
    } catch {
      cached = null;
    }
    if (cached && now() - cached.savedAt < REGISTRY_MAX_AGE) return buildRegistry(cached.records);
    try {
      // A stalled connection must not hang everything that needs the list (Settings among them).
      const response = await fetchImpl(MODELS_URL, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`Model list answered ${response.status}`);
      const records = (await response.json())?.data ?? [];
      await mkdir(cacheDir, { recursive: true });
      const temporary = `${registryFile}.${randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify({ savedAt: now(), records }));
      await rename(temporary, registryFile);
      return buildRegistry(records);
    } catch (error) {
      if (cached) return buildRegistry(cached.records);
      throw new Error(`Couldn't get the list of languages (${error.message}). Check your connection.`);
    }
  }

  function registry() {
    if (!registryPromise) {
      registryPromise = fetchRegistry();
      registryPromise.catch(() => { registryPromise = null; });
    }
    return registryPromise;
  }

  const packPath = hash => join(packsDir, hash);
  async function isCached(file) {
    try {
      return (await stat(packPath(file.hash))).size === file.size || file.size === 0;
    } catch {
      return false;
    }
  }

  // Downloads one model file once, checks it against Mozilla's published SHA-256, and keeps it.
  function download(file, pair) {
    if (!downloads.has(file.hash)) {
      const task = (async () => {
        const target = packPath(file.hash);
        try {
          const buffer = await readFile(target);
          if (!file.size || buffer.length === file.size) return buffer;
        } catch { /* not cached yet */ }
        const response = await fetchImpl(file.url);
        if (!response.ok || !response.body) throw new Error(`Language pack download answered ${response.status}`);
        const reader = response.body.getReader();
        const chunks = [];
        let received = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          received += value.byteLength;
          onDownload({ pair, hash: file.hash, received, total: file.size });
        }
        const buffer = Buffer.concat(chunks);
        if (createHash("sha256").update(buffer).digest("hex") !== file.hash) throw new Error("A language pack download was damaged; try again.");
        await mkdir(packsDir, { recursive: true });
        const temporary = `${target}.${randomUUID()}.tmp`;
        await writeFile(temporary, buffer);
        await rename(temporary, target);
        return buffer;
      })();
      downloads.set(file.hash, task);
      task.finally(() => downloads.delete(file.hash)).catch(() => {});
    }
    return downloads.get(file.hash);
  }

  async function translator() {
    if (!translatorPromise) {
      translatorPromise = (async () => {
        const { BatchTranslator, TranslatorBacking } = await loadEngine();
        class FoxBacking extends TranslatorBacking {
          async loadModelRegistery() {
            return [...(await registry()).values()].map(({ from, to, files }) => ({
              from, to,
              files: Object.fromEntries(Object.entries(files).map(([type, file]) => [type, { name: file.hash, expectedSha256Hash: file.hash }]))
            }));
          }
          async fetch(hash) {
            const entry = [...(await registry()).values()].find(item => Object.values(item.files).some(file => file.hash === hash));
            const file = Object.values(entry?.files ?? {}).find(item => item.hash === hash);
            if (!file) throw new Error("Unknown language pack file");
            const buffer = await download(file, `${entry.from}|${entry.to}`);
            return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
          }
        }
        return new BatchTranslator({ workers, batchSize: 16 }, new FoxBacking({ pivotLanguage: PIVOT, downloadTimeout: 0 }));
      })();
      translatorPromise.catch(() => { translatorPromise = null; });
    }
    return translatorPromise;
  }

  return {
    async languages() {
      return languagesOf(await registry());
    },
    async supports(from, to) {
      return Boolean(from && to && from !== to && routeFor(await registry(), from, to));
    },
    // Bytes still to download before translating from → to (0 when the packs are already here).
    async pendingBytes(from, to) {
      const route = routeFor(await registry(), from, to) ?? [];
      let total = 0;
      for (const pair of route) for (const file of Object.values(pair.files)) if (!(await isCached(file))) total += file.size;
      return total;
    },
    // Translates each item ({ html } or { text }) and returns the translated strings in order.
    async translate(from, to, items) {
      if (!(await this.supports(from, to))) throw new Error(`Squelch can't translate ${languageName(from)} to ${languageName(to)} yet.`);
      const engine = await translator();
      return Promise.all(items.map(item => engine.translate({
        from, to, text: String(item.html ?? item.text ?? ""), html: typeof item.html === "string"
      }).then(response => response.target.text)));
    },
    // The installed packs, for Settings. With none installed there's nothing to look up, so the model
    // list isn't fetched; otherwise a slow list gives up after packsTimeoutMs rather than holding
    // Settings back (the packs then show the next time Settings opens).
    async packs() {
      let names = [];
      try {
        names = await readdir(packsDir);
      } catch {
        return [];
      }
      if (!names.length) return [];
      let timer;
      const known = await Promise.race([
        registry(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("slow")), packsTimeoutMs); })
      ]).catch(() => new Map()).finally(() => clearTimeout(timer));
      const sizes = new Map();
      for (const name of names) {
        try { sizes.set(name, (await stat(join(packsDir, name))).size); } catch { /* gone */ }
      }
      const out = [];
      for (const pair of known.values()) {
        const files = Object.values(pair.files);
        if (files.every(file => sizes.has(file.hash))) out.push({ from: pair.from, to: pair.to, bytes: files.reduce((sum, file) => sum + sizes.get(file.hash), 0) });
      }
      return out;
    },
    async removePacks() {
      if (translatorPromise) {
        const engine = await translatorPromise.catch(() => null);
        engine?.delete?.();
        translatorPromise = null;
      }
      await rm(packsDir, { recursive: true, force: true });
    },
    dispose() {
      void translatorPromise?.then(engine => engine.delete?.()).catch(() => {});
      translatorPromise = null;
    }
  };
}

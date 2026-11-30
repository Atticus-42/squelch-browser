import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ATTACHMENTS_URL, buildRegistry, createTranslationService, detectLanguage, languagesOf, matchesDesktop, MODELS_URL, normalizeLanguage, routeFor
} from "../translation.mjs";

const sha = text => createHash("sha256").update(text).digest("hex");
function record(fromLang, toLang, fileType, version, content, filter = "") {
  return { fromLang, toLang, fileType, version, filter_expression: filter, attachment: { location: `${fromLang}${toLang}/${fileType}-${version}`, hash: sha(content), size: Buffer.byteLength(content) } };
}
const pack = (from, to, version = "1.0", filter = "") => ["model", "lex", "vocab"].map(type => record(from, to, type, version, `${from}${to}${type}${version}`, filter));

test("keeps the desktop release models, newest version per language pair", () => {
  assert.equal(matchesDesktop(""), true);
  assert.equal(matchesDesktop("env.appinfo.OS == 'Android'"), false);
  assert.equal(matchesDesktop("env.appinfo.OS != 'Android' || env.channel != 'release'"), true);
  assert.equal(matchesDesktop("env.channel == 'nightly' || env.channel == 'beta'"), false);
  const registry = buildRegistry([
    ...pack("ja", "en", "2.0"), ...pack("ja", "en", "2.1", "env.appinfo.OS == 'Android'"), ...pack("ja", "en", "1.0"),
    ...pack("en", "de"), record("de", "en", "model", "1.0", "incomplete")
  ]);
  assert.deepEqual([...registry.keys()].sort(), ["en|de", "ja|en"]);
  assert.equal(registry.get("ja|en").version, "2.0");
  assert.equal(registry.get("ja|en").files.model.url, `${ATTACHMENTS_URL}jaen/model-2.0`);
  const { sources, targets } = languagesOf(registry);
  assert.deepEqual([...sources].sort(), ["en", "ja"]);
  assert.deepEqual([...targets].sort(), ["de", "en"]);
  assert.deepEqual(routeFor(registry, "ja", "de").map(pair => `${pair.from}-${pair.to}`), ["ja-en", "en-de"], "pivots through English");
  assert.equal(routeFor(registry, "de", "ja"), null);
});

test("normalizes language tags and detects a page's language", () => {
  assert.equal(normalizeLanguage("ja-JP"), "ja");
  assert.equal(normalizeLanguage("zh-TW"), "zh-Hant");
  assert.equal(normalizeLanguage("zh_CN"), "zh-Hans");
  assert.equal(normalizeLanguage("iw"), "he");
  assert.equal(normalizeLanguage("<script>"), "");
  assert.equal(detectLanguage({ sample: "今日はとても良い天気なので、公園を散歩します。明日も晴れるといいですね。" }), "ja");
  assert.equal(detectLanguage({ sample: "这是一个关于我们国家的问题，我们会在这里说明为什么这个问题很重要。" }), "zh-Hans");
  assert.equal(detectLanguage({ sample: "這是一個關於我們國家的問題，我們會在這裡說明為什麼這個問題很重要。" }), "zh-Hant");
  assert.equal(detectLanguage({ sample: "Сьогодні дуже гарна погода, і ми їдемо до моря з усією родиною." }), "uk");
  assert.equal(detectLanguage({ declared: "en", sample: "안녕하세요 오늘은 날씨가 정말 좋네요 우리는 공원에 갑니다 친구들과 함께" }), "ko");
  const german = "Das Wetter ist heute sehr schön und wir gehen mit den Kindern in den Park, weil die Sonne scheint und es nicht regnet.";
  assert.equal(detectLanguage({ sample: german }), "de");
  assert.equal(detectLanguage({ declared: "en", sample: german }), "de", "a template's lang=en is overruled by clearly German text");
  assert.equal(detectLanguage({ declared: "fr-FR", sample: "Bonjour" }), "fr");
  assert.equal(detectLanguage({ sample: "ok" }), "");
});

test("downloads language packs once, checks them, and translates through the engine", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-translate-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const records = [...pack("ja", "en"), ...pack("en", "de")];
  const contents = new Map(records.map(item => [ATTACHMENTS_URL + item.attachment.location, `${item.fromLang}${item.toLang}${item.fileType}${item.version}`]));
  const fetched = [];
  const fetchImpl = async url => {
    fetched.push(url);
    if (url === MODELS_URL) return new Response(JSON.stringify({ data: records }));
    if (url.endsWith("/lex-1.0") && url.includes("jaen") && !fetched.includes("corrupted")) {
      fetched.push("corrupted");
      return new Response("damaged");
    }
    return new Response(contents.get(url));
  };
  const loaded = [];
  class TranslatorBacking {
    constructor() { this.registry = this.loadModelRegistery(); }
  }
  class BatchTranslator {
    constructor(_options, backing) { this.backing = backing; }
    async translate({ from, to, text, html }) {
      const registry = await this.backing.registry;
      const route = from === "en" || to === "en" ? [[from, to]] : [[from, "en"], ["en", to]];
      for (const [a, b] of route) {
        const entry = registry.find(item => item.from === a && item.to === b);
        for (const file of Object.values(entry.files)) loaded.push(Buffer.from(await this.backing.fetch(file.name, file.expectedSha256Hash)).toString());
      }
      return { target: { text: `[${from}>${to}${html ? " html" : ""}] ${text}` } };
    }
  }
  const service = createTranslationService({ cacheDir: dir, fetchImpl, loadEngine: async () => ({ BatchTranslator, TranslatorBacking }) });
  assert.equal(await service.supports("ja", "de"), true);
  assert.equal(await service.supports("de", "ja"), false);
  assert.equal(await service.pendingBytes("ja", "de"), records.reduce((sum, item) => sum + item.attachment.size, 0));
  await assert.rejects(service.translate("ja", "de", [{ text: "こんにちは" }]), /damaged/);
  const out = await service.translate("ja", "de", [{ text: "こんにちは" }, { html: "<b>元気</b>" }]);
  assert.deepEqual(out, ["[ja>de] こんにちは", "[ja>de html] <b>元気</b>"]);
  assert.ok(loaded.includes("jaenmodel1.0") && loaded.includes("endevocab1.0"));
  assert.equal(await service.pendingBytes("ja", "de"), 0, "packs are kept on disk");
  const downloadsBefore = fetched.length;
  await service.translate("ja", "de", [{ text: "また" }]);
  assert.equal(fetched.length, downloadsBefore, "no second download");
  assert.deepEqual((await service.packs()).map(item => `${item.from}-${item.to}`).sort(), ["en-de", "ja-en"]);
  await service.removePacks();
  assert.deepEqual(await service.packs(), []);
});

test("listing installed packs never waits on the network when none are installed, and gives up on a stalled model list", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fox-translate-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let asked = 0;
  const stalled = () => { asked++; return new Promise(() => {}); };
  const empty = createTranslationService({ cacheDir: dir, fetchImpl: stalled });
  assert.deepEqual(await empty.packs(), [], "no packs: answers at once");
  assert.equal(asked, 0, "and doesn't fetch the model list");

  const { mkdir, writeFile } = await import("node:fs/promises");
  await mkdir(join(dir, "packs"), { recursive: true });
  await writeFile(join(dir, "packs", "somehash"), "x");
  const waiting = createTranslationService({ cacheDir: dir, fetchImpl: stalled, packsTimeoutMs: 50 });
  const started = Date.now();
  assert.deepEqual(await waiting.packs(), [], "a model list that never arrives doesn't hold up the answer");
  assert.ok(Date.now() - started < 2000);
});

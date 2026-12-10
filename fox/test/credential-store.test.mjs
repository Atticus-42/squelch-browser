import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createCredentialStore } from "../credential-store.mjs";

test("credentials are encrypted at rest, scoped to exact origins, and revealed only by explicit lookup", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fox-credentials-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(`protected:${value}`),
    decryptString: value => value.toString().replace(/^protected:/u, "")
  };
  const store = createCredentialStore({ filePath: join(directory, "credentials.json"), safeStorage });

  const saved = await store.save({ origin: "https://account.example", username: "alex", password: "secret-passphrase" });
  assert.deepEqual(await store.listForOrigin("https://account.example"), [{
    id: saved.id, origin: "https://account.example", username: "alex"
  }]);
  assert.deepEqual(await store.listForOrigin("https://other.example"), []);
  assert.equal((await store.get(saved.id, "https://other.example")), null);
  assert.deepEqual(await store.get(saved.id, "https://account.example"), {
    id: saved.id, origin: "https://account.example", username: "alex", password: "secret-passphrase"
  });

  const persisted = await readFile(join(directory, "credentials.json"), "utf8");
  assert.equal(persisted.includes("secret-passphrase"), false);
  assert.equal(persisted.includes("alex"), true);
});

test("credential storage rejects invalid origins and unavailable OS encryption", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fox-credentials-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createCredentialStore({
    filePath: join(directory, "credentials.json"),
    safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.from("x") }
  });

  await assert.rejects(store.save({ origin: "https://*.example", username: "alex", password: "secret" }), /exact HTTP\(S\) origin/);
  await assert.rejects(store.save({ origin: "https://account.example", username: "alex", password: "secret" }), /encryption is unavailable/);
});

test("removing a credential leaves other logins for that origin intact", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fox-credentials-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value), decryptString: value => value.toString()
  };
  const store = createCredentialStore({ filePath: join(directory, "credentials.json"), safeStorage });
  const first = await store.save({ origin: "https://account.example", username: "alex", password: "one" });
  await store.save({ origin: "https://account.example", username: "sam", password: "two" });
  await store.remove(first.id);
  const remaining = await store.listForOrigin("https://account.example");
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].username, "sam");
  const persisted = JSON.parse(await readFile(join(directory, "credentials.json"), "utf8"));
  assert.equal(Object.hasOwn(persisted, "removed"), false);
});

const sealing = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from(`protected:${value}`),
  decryptString: value => value.toString().replace(/^protected:/u, "")
};

test("a two-factor secret is encrypted like the password, survives password updates, and can be cleared", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fox-credentials-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createCredentialStore({ filePath: join(directory, "credentials.json"), safeStorage: sealing });
  const saved = await store.save({ origin: "https://account.example", username: "alex", password: "pw-one", totp: "gezd gnbv gy3t qojq" });
  const raw = await readFile(join(directory, "credentials.json"), "utf8");
  assert.equal(raw.includes("GEZDGNBV"), false, "the secret is not stored in plain text");
  assert.equal(raw.includes("encryptedTotp"), true);
  assert.deepEqual(await store.list(), [{ id: saved.id, origin: "https://account.example", username: "alex", hasTotp: true }]);
  assert.equal((await store.getById(saved.id)).totp, "GEZDGNBVGY3TQOJQ");
  assert.equal((await store.exportAll())[0].totp, "GEZDGNBVGY3TQOJQ");
  const code = await store.totpFor(saved.id);
  assert.match(code.code, /^\d{6}$/u);
  assert.ok(code.remaining >= 1 && code.remaining <= 30);
  assert.equal("secret" in code, false);

  await store.save({ origin: "https://account.example", username: "alex", password: "pw-two" });
  assert.equal((await store.getById(saved.id)).totp, "GEZDGNBVGY3TQOJQ", "saving again without a secret keeps it");
  await assert.rejects(store.update(saved.id, { totp: "nonsense!" }), /valid two-factor secret/u);
  await store.update(saved.id, { totp: "otpauth://totp/A:b?secret=GEZDGNBV&digits=8" });
  assert.match((await store.getById(saved.id)).totp, /digits=8/u);
  await store.update(saved.id, { totp: "" });
  assert.equal("totp" in (await store.getById(saved.id)), false);
  assert.equal(await store.totpFor(saved.id), null);
  assert.deepEqual(await store.list(), [{ id: saved.id, origin: "https://account.example", username: "alex" }]);
});

test("a damaged credentials file is set aside and the store starts empty, then works normally", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fox-credentials-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, "credentials.json");
  const safeStorage = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(`protected:${value}`), decryptString: value => value.toString().replace(/^protected:/u, "") };
  for (const content of ["not json", '{"credentials": [{"id": "a", "orig', "", '{"credentials": [{"id": "a", "origin": "https://*.example", "username": "x", "encryptedPassword": "y"}]}']) {
    await writeFile(filePath, content);
    const store = createCredentialStore({ filePath, safeStorage, now: () => Date.UTC(2026, 11, 9, 10, 15, 30) });
    assert.deepEqual(await store.list(), []);
    const notice = store.takeRecovery();
    assert.equal(notice.restoredFromBackup, false);
    assert.equal(notice.message, "Squelch reset damaged passwords; your old file was kept as credentials.json.corrupt-20261209T101530");
    assert.equal(await readFile(join(directory, "credentials.json.corrupt-20261209T101530"), "utf8"), content, "the old file is kept");
    assert.equal(store.takeRecovery(), null);
    const saved = await store.save({ origin: "https://account.example", username: "alex", password: "secret" });
    assert.equal((await store.list())[0].id, saved.id);
    await rm(filePath);
  }
});

test("a credentials load that failed is retried, not cached", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fox-credentials-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, "credentials.json");
  await mkdir(filePath);
  const store = createCredentialStore({ filePath, safeStorage: {} });
  await assert.rejects(store.list(), { code: "EISDIR" });
  await rm(filePath, { recursive: true });
  assert.deepEqual(await store.list(), []);
});

test("revision moves with every change to the saved logins, and only then", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fox-credentials-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(`protected:${value}`),
    decryptString: value => value.toString().replace(/^protected:/u, "")
  };
  const store = createCredentialStore({ filePath: join(directory, "credentials.json"), safeStorage });
  const start = store.revision();
  await store.list();
  await store.exportAll();
  assert.equal(store.revision(), start);
  const saved = await store.save({ origin: "https://a.example", username: "alex", password: "secret-passphrase" });
  const afterSave = store.revision();
  assert.notEqual(afterSave, start);
  await store.update(saved.id, { password: "another-passphrase" });
  const afterUpdate = store.revision();
  assert.notEqual(afterUpdate, afterSave);
  await store.remove(saved.id);
  assert.notEqual(store.revision(), afterUpdate);
});

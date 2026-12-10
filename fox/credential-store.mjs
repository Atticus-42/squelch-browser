import { randomUUID } from "node:crypto";
import { describeRecovery, readJsonRecovering, writeJsonAtomic } from "./json-recovery.mjs";

import { currentTotp, parseTotp, serializeTotp } from "./totp.mjs";

function exactOrigin(value) {
  if (typeof value !== "string" || value.includes("*")) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password && url.origin === value;
  } catch {
    return false;
  }
}

// Throws TypeError/SyntaxError for damaged content (see json-recovery.mjs).
function parseCredentials(raw) {
  const value = JSON.parse(raw);
  if (!Array.isArray(value?.credentials) || value.credentials.some(item =>
    !item || typeof item.id !== "string" || !exactOrigin(item.origin) ||
    typeof item.username !== "string" || typeof item.encryptedPassword !== "string"
  )) throw new TypeError("Invalid credential store");
  return value;
}

export function createCredentialStore({ filePath, safeStorage, now = Date.now }) {
  if (typeof filePath !== "string" || !filePath) throw new TypeError("A credential file path is required");
  let queue = Promise.resolve();
  let state = null;
  let inFlight = null;
  let recovery = null;
  // Counts saved changes so callers can cache what they derive from the logins (password health).
  let revision = 0;

  // A damaged file is set aside (kept, never deleted) and the store starts empty, so it can't
  // lock the password manager out for good. No .bak is kept: a deleted password must stay deleted.
  // Only a successful read is remembered; a failed one is tried again next time.
  function read() {
    if (state) return Promise.resolve(state);
    inFlight ??= readJsonRecovering({ filePath, parse: parseCredentials, empty: () => ({ credentials: [] }), backup: false, now })
      .then(result => {
        state = result.value;
        if (result.recovery) recovery = result.recovery;
        return state;
      })
      .finally(() => { inFlight = null; });
    return inFlight;
  }

  async function persist(value) {
    await writeJsonAtomic({ filePath, text: JSON.stringify(value) });
    state = value;
    revision++;
  }

  function mutate(change) {
    const operation = queue.then(async () => {
      const next = await change(structuredClone(await read()));
      await persist(next);
      return structuredClone(next);
    });
    queue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  function requireEncryption() {
    if (typeof safeStorage?.encryptString !== "function" || typeof safeStorage?.decryptString !== "function" ||
        safeStorage.isEncryptionAvailable?.() === false) {
      throw new Error("OS-backed credential encryption is unavailable");
    }
  }

  // The two-factor secret is stored encrypted exactly like the password; "" or null clears it.
  function sealTotp(input) {
    const config = parseTotp(input);
    return Buffer.from(safeStorage.encryptString(serializeTotp(config))).toString("base64");
  }
  const openTotp = item => (item.encryptedTotp ? safeStorage.decryptString(Buffer.from(item.encryptedTotp, "base64")) : null);
  const withTotp = (item, value) => ({ ...value, ...(item.encryptedTotp ? { totp: openTotp(item) } : {}) });
  const wantsTotp = totp => typeof totp === "string" && totp.trim() !== "";

  return {
    revision: () => revision,
    // The one-time notice that a damaged passwords file was set aside, or null.
    takeRecovery() {
      const notice = recovery && { ...recovery, message: describeRecovery("passwords", recovery) };
      recovery = null;
      return notice;
    },
    async list() {
      await queue;
      return (await read()).credentials.map(({ id, origin, username, encryptedTotp }) => ({ id, origin, username, ...(encryptedTotp ? { hasTotp: true } : {}) }));
    },
    async listForOrigin(origin) {
      await queue;
      if (!exactOrigin(origin)) return [];
      return (await read()).credentials.filter(item => item.origin === origin)
        .map(({ id, username, encryptedTotp }) => ({ id, origin, username, ...(encryptedTotp ? { hasTotp: true } : {}) }));
    },
    save({ origin, username, password, totp }) {
      if (!exactOrigin(origin)) return Promise.reject(new TypeError("Enter an exact HTTP(S) origin"));
      // Some sites sign in with a password alone, so the username may be empty.
      const cleanUsername = typeof username === "string" ? username.trim() : "";
      if (cleanUsername.length > 256) return Promise.reject(new TypeError("Username must be at most 256 characters"));
      if (typeof password !== "string" || !password.length || password.length > 4096) {
        return Promise.reject(new TypeError("Password must contain 1 to 4096 characters"));
      }
      try { requireEncryption(); } catch (error) { return Promise.reject(error); }
      return mutate(value => {
        const current = value.credentials.find(item => item.origin === origin && item.username === cleanUsername);
        const encryptedPassword = Buffer.from(safeStorage.encryptString(password)).toString("base64");
        // A save without a two-factor secret keeps the one already stored.
        const encryptedTotp = wantsTotp(totp) ? sealTotp(totp) : undefined;
        if (current) Object.assign(current, { encryptedPassword, ...(encryptedTotp ? { encryptedTotp } : {}), updatedAt: now() });
        else value.credentials.push({ id: randomUUID(), origin, username: cleanUsername, encryptedPassword, ...(encryptedTotp ? { encryptedTotp } : {}), createdAt: now(), updatedAt: now() });
        return value;
      }).then(value => value.credentials.find(item => item.origin === origin && item.username === cleanUsername));
    },
    async get(id, origin) {
      await queue;
      if (!exactOrigin(origin)) return null;
      const item = (await read()).credentials.find(credential => credential.id === id && credential.origin === origin);
      if (!item) return null;
      requireEncryption();
      return withTotp(item, {
        id: item.id, origin: item.origin, username: item.username,
        password: safeStorage.decryptString(Buffer.from(item.encryptedPassword, "base64"))
      });
    },
    // For the settings page and matching logins across one site's subdomains; the caller checks the origin.
    async getById(id) {
      await queue;
      const item = (await read()).credentials.find(credential => credential.id === id);
      if (!item) return null;
      requireEncryption();
      return withTotp(item, {
        id: item.id, origin: item.origin, username: item.username,
        password: safeStorage.decryptString(Buffer.from(item.encryptedPassword, "base64"))
      });
    },
    // The current one-time code for a login (never the secret), or null when it has none.
    async totpFor(id) {
      await queue;
      const item = (await read()).credentials.find(credential => credential.id === id);
      if (!item?.encryptedTotp) return null;
      requireEncryption();
      return currentTotp(parseTotp(openTotp(item)));
    },
    // Every login with its password, for export and the weak/reused check.
    async exportAll() {
      await queue;
      const credentials = (await read()).credentials;
      if (credentials.length) requireEncryption();
      return credentials.map(item => withTotp(item, {
        id: item.id, origin: item.origin, username: item.username,
        password: safeStorage.decryptString(Buffer.from(item.encryptedPassword, "base64"))
      }));
    },
    update(id, { username, password, totp } = {}) {
      if (typeof id !== "string") return Promise.reject(new TypeError("Unknown login"));
      const cleanUsername = typeof username === "string" ? username.trim() : undefined;
      if (cleanUsername !== undefined && cleanUsername.length > 256) return Promise.reject(new TypeError("Username must be at most 256 characters"));
      if (password !== undefined && (typeof password !== "string" || !password.length || password.length > 4096)) {
        return Promise.reject(new TypeError("Password must contain 1 to 4096 characters"));
      }
      if (password !== undefined || totp) {
        try { requireEncryption(); } catch (error) { return Promise.reject(error); }
      }
      if (wantsTotp(totp)) {
        try { parseTotp(totp); } catch (error) { return Promise.reject(error); }
      }
      return mutate(value => {
        const current = value.credentials.find(item => item.id === id);
        if (!current) throw new RangeError("That login no longer exists");
        if (cleanUsername !== undefined && cleanUsername !== current.username &&
            value.credentials.some(item => item.id !== id && item.origin === current.origin && item.username === cleanUsername)) {
          throw new RangeError("Another saved login for this site already uses that username");
        }
        if (cleanUsername !== undefined) current.username = cleanUsername;
        if (password !== undefined) current.encryptedPassword = Buffer.from(safeStorage.encryptString(password)).toString("base64");
        if (wantsTotp(totp)) current.encryptedTotp = sealTotp(totp);
        else if (totp === "" || totp === null) delete current.encryptedTotp;
        current.updatedAt = now();
        return value;
      }).then(() => true);
    },
    remove(id) {
      if (typeof id !== "string") return Promise.resolve(false);
      let removed = false;
      return mutate(value => {
        const before = value.credentials.length;
        value.credentials = value.credentials.filter(item => item.id !== id);
        removed = before !== value.credentials.length;
        return value;
      }).then(() => removed);
    }
  };
}

// Time-based one-time passwords (RFC 6238 over RFC 4226 HMAC-based codes), with node:crypto only.
// Secrets and codes are never logged; errors never include them.
import { createHmac } from "node:crypto";

const ALGORITHMS = Object.freeze({ SHA1: "sha1", SHA256: "sha256", SHA512: "sha512" });
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_DEFAULTS = Object.freeze({ digits: 6, period: 30, algorithm: "SHA1" });
const MAX_SECRET_BYTES = 128;
const BAD_SECRET = "That isn't a valid two-factor secret.";

export function base32Decode(text) {
  const clean = String(text ?? "").replace(/[\s-]+/gu, "").replace(/=+$/u, "").toUpperCase();
  if (!clean || !/^[A-Z2-7]+$/u.test(clean)) throw new TypeError(BAD_SECRET);
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }
  if (!bytes.length || bytes.length > MAX_SECRET_BYTES) throw new TypeError(BAD_SECRET);
  return Buffer.from(bytes);
}

export function base32Encode(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

const pick = (value, allowed, fallback) => {
  const number = Number(value);
  return allowed.includes(number) ? number : fallback;
};

// Returns { secret (normalised base32), digits, period, algorithm, issuer?, account? } from a bare
// base32 secret or an otpauth://totp/... address; throws a plain-language error otherwise.
export function parseTotp(input) {
  const text = String(input ?? "").trim();
  if (!text) throw new TypeError("Enter a two-factor secret or an otpauth:// address.");
  let secretText = text;
  const config = { ...TOTP_DEFAULTS };
  if (/^otpauth:/iu.test(text)) {
    let url;
    try { url = new URL(text); } catch { throw new TypeError("That otpauth:// address isn't valid."); }
    if (url.hostname.toLowerCase() !== "totp") throw new TypeError("Only time-based (totp) codes are supported.");
    const params = url.searchParams;
    secretText = params.get("secret") ?? "";
    config.digits = pick(params.get("digits"), [6, 8], 6);
    config.period = pick(params.get("period"), [30, 60], 30);
    const algorithm = String(params.get("algorithm") ?? "SHA1").toUpperCase();
    if (!Object.hasOwn(ALGORITHMS, algorithm)) throw new TypeError("That code uses an unsupported algorithm.");
    config.algorithm = algorithm;
    let label = "";
    try { label = decodeURIComponent(url.pathname.replace(/^\//u, "")); } catch { label = ""; }
    const colon = label.indexOf(":");
    const issuerFromLabel = colon >= 0 ? label.slice(0, colon).trim() : "";
    const account = (colon >= 0 ? label.slice(colon + 1) : label).trim();
    const issuer = (params.get("issuer") ?? issuerFromLabel).trim();
    if (issuer) config.issuer = issuer.slice(0, 100);
    if (account) config.account = account.slice(0, 256);
  }
  return { ...config, secret: base32Encode(base32Decode(secretText)) };
}

// The code for a base32 secret (or raw key bytes) at a time in milliseconds.
export function totpCode(secret, { time = Date.now(), digits = 6, period = 30, algorithm = "SHA1" } = {}) {
  const key = Buffer.isBuffer(secret) ? secret : base32Decode(secret);
  const hash = ALGORITHMS[String(algorithm).toUpperCase()];
  if (!hash) throw new TypeError("That code uses an unsupported algorithm.");
  const counter = Math.floor(time / 1000 / period);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac(hash, key).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

// The current code and how many seconds it stays valid, for the countdown ring.
export function currentTotp(stored, time = Date.now()) {
  const config = typeof stored === "string" ? parseTotp(stored) : stored;
  const period = config.period ?? 30;
  const elapsed = (time / 1000) % period;
  return {
    code: totpCode(config.secret, { time, digits: config.digits ?? 6, period, algorithm: config.algorithm ?? "SHA1" }),
    remaining: Math.max(1, Math.ceil(period - elapsed)),
    period
  };
}

// An otpauth:// address, so any authenticator app can import what Squelch exports.
export function totpToUri(config, { account = "", issuer = "" } = {}) {
  const name = issuer || config.issuer || "";
  const user = account || config.account || "";
  const label = name ? `${encodeURIComponent(name)}:${encodeURIComponent(user)}` : encodeURIComponent(user);
  const params = new URLSearchParams({ secret: config.secret });
  if (name) params.set("issuer", name);
  if (config.algorithm && config.algorithm !== "SHA1") params.set("algorithm", config.algorithm);
  if (config.digits && config.digits !== 6) params.set("digits", String(config.digits));
  if (config.period && config.period !== 30) params.set("period", String(config.period));
  return `otpauth://totp/${label}?${params}`;
}

// What the store keeps: a bare base32 secret when everything is default, otherwise an otpauth address.
export function serializeTotp(config) {
  const plain = config.digits === 6 && config.period === 30 && config.algorithm === "SHA1" && !config.issuer && !config.account;
  return plain ? config.secret : totpToUri(config);
}

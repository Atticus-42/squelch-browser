import { randomInt as cryptoRandomInt } from "node:crypto";

import { parseTotp, serializeTotp } from "./totp.mjs";

// Look-alike characters (l/1/I, O/0) are left out so a password can be read aloud or retyped.
const LOWER = "abcdefghijkmnopqrstuvwxyz";
const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const DIGITS = "23456789";
const SYMBOLS = "-_.!@#$%^&*+=?";

export const PASSWORD_LENGTHS = Object.freeze({ min: 8, max: 64, default: 20 });

export function generatePassword({ length = PASSWORD_LENGTHS.default, symbols = true, randomInt = cryptoRandomInt } = {}) {
  const size = Math.min(PASSWORD_LENGTHS.max, Math.max(PASSWORD_LENGTHS.min, Math.round(Number(length) || PASSWORD_LENGTHS.default)));
  const groups = symbols ? [LOWER, UPPER, DIGITS, SYMBOLS] : [LOWER, UPPER, DIGITS];
  const all = groups.join("");
  // One from each group so strict sites accept it, the rest from everything, then shuffled.
  const chars = groups.map(group => group[randomInt(group.length)]);
  while (chars.length < size) chars.push(all[randomInt(all.length)]);
  for (let index = chars.length - 1; index > 0; index--) {
    const swap = randomInt(index + 1);
    [chars[index], chars[swap]] = [chars[swap], chars[index]];
  }
  return chars.join("");
}

const COMMON = new Set([
  "password", "123456", "12345678", "123456789", "1234567890", "qwerty", "qwerty123", "abc123", "111111", "123123",
  "password1", "iloveyou", "admin", "welcome", "letmein", "monkey", "dragon", "football", "baseball", "sunshine",
  "princess", "master", "000000", "654321", "superman", "1q2w3e4r", "passw0rd", "trustno1", "zaq12wsx", "asdfghjkl"
]);

// A quick local estimate: short, common, or single-kind passwords are weak.
export function passwordStrength(password) {
  const value = String(password ?? "");
  if (value.length < 8 || COMMON.has(value.toLowerCase())) return "weak";
  const kinds = [/[a-z]/u, /[A-Z]/u, /\d/u, /[^A-Za-z0-9]/u].filter(pattern => pattern.test(value)).length;
  if (/^(.)\1+$/u.test(value) || (value.length < 12 && kinds < 3) || kinds < 2) return "weak";
  return value.length >= 14 && kinds >= 3 ? "strong" : "ok";
}

// Marks weak passwords and ones used on more than one site, without returning any password.
export function passwordHealth(credentials) {
  const counts = new Map();
  for (const item of credentials) counts.set(item.password, (counts.get(item.password) ?? 0) + 1);
  return credentials.map(item => ({
    id: item.id,
    weak: passwordStrength(item.password) === "weak",
    reused: counts.get(item.password) > 1
  }));
}

// What to offer after a login form is sent: save a new login, update a changed password, or nothing.
export function loginDecision(existing, { username, password }) {
  const name = String(username ?? "").trim();
  const same = existing.find(item => item.username === name);
  if (same) return same.password === password ? { action: "none" } : { action: "update", id: same.id };
  // A form with no username field: if the site has exactly one saved login, it's that one changing.
  if (!name && existing.length === 1) {
    return existing[0].password === password ? { action: "none" } : { action: "update", id: existing[0].id, username: existing[0].username };
  }
  if (existing.some(item => item.password === password && !name)) return { action: "none" };
  return { action: "save" };
}

/* CSV (RFC 4180), as exported by Chrome, Edge, Firefox, Bitwarden, 1Password, and others */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const input = String(text).replace(/^﻿/u, "");
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quoted) {
      if (char === "\"" && input[index + 1] === "\"") { field += "\""; index++; }
      else if (char === "\"") quoted = false;
      else field += char;
    } else if (char === "\"") quoted = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[index + 1] === "\n") index++;
      row.push(field);
      if (row.some(value => value !== "")) rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  row.push(field);
  if (row.some(value => value !== "")) rows.push(row);
  return rows;
}

const COLUMN_NAMES = {
  url: ["url", "login_uri", "website", "web site", "origin", "hostname", "login url"],
  username: ["username", "login_username", "user name", "login", "email", "user"],
  password: ["password", "login_password"],
  // Bitwarden's login_totp; "otpauth" is 1Password's; the rest are common in other managers' exports.
  totp: ["login_totp", "totp", "otpauth", "otp", "otp auth", "one-time password", "authenticator key", "2fa", "totp secret", "otp secret"]
};

export function originOf(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

// Turns a password export into { origin, username, password } rows; rows without a web address are skipped.
export function credentialsFromCsv(text) {
  const [header, ...rows] = parseCsv(text);
  if (!header) throw new Error("That file is empty.");
  const names = header.map(name => name.trim().toLowerCase());
  const column = key => names.findIndex(name => COLUMN_NAMES[key].includes(name));
  const at = { url: column("url"), username: column("username"), password: column("password"), totp: column("totp") };
  if (at.url < 0 || at.password < 0) throw new Error("That file doesn't look like a password export (it needs url and password columns).");
  const credentials = [];
  let skipped = 0;
  let badTotp = 0;
  for (const row of rows) {
    const origin = originOf(row[at.url]);
    const password = row[at.password] ?? "";
    const username = at.username >= 0 ? (row[at.username] ?? "").trim() : "";
    if (!origin || !password || password.length > 4096 || username.length > 256) {
      skipped++;
      continue;
    }
    const entry = { origin, username, password };
    const rawTotp = at.totp >= 0 ? (row[at.totp] ?? "").trim() : "";
    if (rawTotp) {
      // A login is still imported when its two-factor secret can't be read.
      try { entry.totp = serializeTotp(parseTotp(rawTotp)); } catch { badTotp++; }
    }
    credentials.push(entry);
  }
  return { credentials, skipped, ...(badTotp ? { badTotp } : {}) };
}

const csvField = value => (/[",\r\n]/u.test(value) ? `"${String(value).replaceAll("\"", "\"\"")}"` : String(value));

// Same columns as Chrome's export, so the file imports back into Chrome, Edge, Firefox, or Bitwarden.
// When any login has a two-factor secret, a final login_totp column (Bitwarden's name) carries it.
export function credentialsToCsv(credentials) {
  const withTotp = credentials.some(item => item.totp);
  const lines = [["name", "url", "username", "password", "note", ...(withTotp ? ["login_totp"] : [])].join(",")];
  for (const item of credentials) {
    const host = (() => { try { return new URL(item.origin).hostname; } catch { return item.origin; } })();
    lines.push([host, `${item.origin}/`, item.username, item.password, "", ...(withTotp ? [item.totp ?? ""] : [])].map(csvField).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

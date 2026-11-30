// Pure domain-matching and origin helpers for clearing a single site's cookies and storage.

import { siteOf } from "./content-blocker.mjs";

export const SITE_STORAGES = Object.freeze([
  "localstorage",
  "indexdb",
  "cachestorage",
  "serviceworkers",
  "filesystem",
  "websql",
  "shadercache"
]);

const COMMON_SUBDOMAINS = Object.freeze(["www", "m"]);

function normalizeHost(host) {
  return String(host ?? "").trim().toLowerCase().replace(/^\.+/u, "").replace(/\.$/u, "").replace(/^\[|\]$/gu, "");
}

export function isIpOrLocalHost(host) {
  const clean = normalizeHost(host);
  if (!clean) return true;
  return /^[\d.]+$/u.test(clean) || clean.includes(":") || !clean.includes(".");
}

// Formats an IPv6 literal with brackets for use in a URL host.
function formatUrlHost(host) {
  const clean = normalizeHost(host);
  return clean.includes(":") ? `[${clean}]` : clean;
}

// The site a host belongs to (example.co.uk for www.example.co.uk), as the content blocker decides it.
export function registrableDomain(host) {
  const clean = normalizeHost(host);
  if (!clean || isIpOrLocalHost(clean)) return clean;
  return siteOf(clean);
}

// Returns the site identifier for an http(s) URL, or null for internal/file/non-web pages.
export function siteFromUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const site = registrableDomain(parsed.hostname);
  return site || null;
}

// True when a cookie's domain belongs to `site` (exact match or subdomain; never a lookalike like notyoutube.com).
export function cookieMatchesSite(cookieDomain, site) {
  const domain = normalizeHost(cookieDomain);
  const target = normalizeHost(site);
  if (!domain || !target) return false;
  if (isIpOrLocalHost(target)) return domain === target;
  return domain === target || domain.endsWith(`.${target}`);
}

// Builds the URL argument required by Electron's session.cookies.remove(url, name).
export function cookieRemovalUrl(cookie) {
  const host = formatUrlHost(cookie?.domain);
  if (!host) return null;
  const scheme = cookie?.secure ? "https" : "http";
  const path = typeof cookie?.path === "string" && cookie.path.startsWith("/") ? cookie.path : "/";
  return `${scheme}://${host}${path}`;
}

// Includes cookie hosts and known page or worker URLs, preserving explicit ports.
export function originsForSite(rawUrl, extraHosts = []) {
  if (typeof rawUrl !== "string" || !rawUrl) return [];
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return [];
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return [];
  const currentHost = normalizeHost(parsed.hostname);
  const site = registrableDomain(currentHost);
  if (!site) return [];

  const origins = new Set();
  const port = parsed.port ? `:${parsed.port}` : "";

  if (isIpOrLocalHost(site)) {
    const urlHost = formatUrlHost(currentHost);
    origins.add(`https://${urlHost}${port}`);
    origins.add(`http://${urlHost}${port}`);
  } else {
    const hosts = new Set([site, ...COMMON_SUBDOMAINS.map(sub => `${sub}.${site}`), currentHost]);

    for (const host of hosts) {
      const urlHost = formatUrlHost(host);
      const suffix = host === currentHost ? port : "";
      origins.add(`https://${urlHost}${suffix}`);
      origins.add(`http://${urlHost}${suffix}`);
      if (suffix) {
        origins.add(`https://${urlHost}`);
        origins.add(`http://${urlHost}`);
      }
    }
  }
  for (const extra of extraHosts) {
    if (typeof extra !== "string" || !extra) continue;
    let known;
    try {
      known = new URL(extra.includes("://") ? extra : `https://${normalizeHost(extra)}`);
    } catch {
      continue;
    }
    if (!["http:", "https:"].includes(known.protocol) || !cookieMatchesSite(known.hostname, site)) continue;
    const host = formatUrlHost(known.hostname);
    const suffix = known.port ? `:${known.port}` : "";
    origins.add(`https://${host}${suffix}`);
    origins.add(`http://${host}${suffix}`);
  }
  return [...origins];
}

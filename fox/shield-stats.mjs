export const CATEGORIES = Object.freeze(["trackers", "ads", "consent", "cookies"]);
export const emptyCounts = () => Object.fromEntries(CATEGORIES.map(key => [key, 0]));
export const dayKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const count = value => Number.isSafeInteger(value) && value > 0 ? value : 0;
const validDomain = domain => typeof domain === "string" && domain.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/u.test(domain) && !["__proto__", "constructor", "prototype"].includes(domain);
export const rankDomains = (domains, limit = 10) => Object.entries(domains).filter(([domain, value]) => validDomain(domain) && count(value)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([domain, total]) => ({ domain, total }));

// Only date/category aggregates and blocked tracker hosts cross the storage boundary.
export function normalizeStatistics(input = {}) {
  const days = {};
  for (const [key, value] of Object.entries(input?.days ?? {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(key) || dayKey(new Date(`${key}T12:00:00`)) !== key) continue;
    days[key] = Object.fromEntries(CATEGORIES.map(category => [category, count(value?.[category])]));
  }
  const domains = Object.fromEntries(rankDomains(input?.domains ?? {}, Infinity).map(({ domain, total }) => [domain, total]));
  return { days, domains };
}

export function recordStatistic(state, { category, domain, private: isPrivate = false }, date = new Date()) {
  if (isPrivate || !CATEGORIES.includes(category)) return false;
  const day = state.days[dayKey(date)] ??= emptyCounts();
  day[category] = Math.min(Number.MAX_SAFE_INTEGER, day[category] + 1);
  if (category === "trackers" && validDomain(domain)) state.domains[domain] = Math.min(Number.MAX_SAFE_INTEGER, (state.domains[domain] ?? 0) + 1);
  return true;
}

export const networkTotal = counts => counts.trackers + counts.ads + counts.consent;
export function estimateSavings(counts) {
  const requests = networkTotal(counts);
  return { bytes: requests * 50 * 1024, milliseconds: requests * 10 };
}

export function statisticsReport(state, date = new Date()) {
  const today = dayKey(date);
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  const weekStart = dayKey(monday);
  const totals = { today: emptyCounts(), week: emptyCounts(), all: emptyCounts() };
  for (const [day, counts] of Object.entries(state.days)) {
    if (day > today) continue;
    for (const category of CATEGORIES) {
      totals.all[category] += counts[category];
      if (day >= weekStart) totals.week[category] += counts[category];
      if (day === today) totals.today[category] += counts[category];
    }
  }
  const days = Array.from({ length: 14 }, (_, index) => {
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate() - 13 + index);
    const key = dayKey(day);
    const counts = { ...(state.days[key] ?? emptyCounts()) };
    return { day: key, ...counts, total: networkTotal(counts) };
  });
  return { totals, days, domains: rankDomains(state.domains), estimates: Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, estimateSavings(value)])) };
}

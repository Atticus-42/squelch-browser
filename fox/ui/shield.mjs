const api = window.foxShield;
const $ = selector => document.querySelector(selector);
const format = value => Number(value).toLocaleString();
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
};
const svg = (tag, attrs, text) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
};
if (new URLSearchParams(location.search).get("private") === "1") document.body.classList.add("private");
let loading = false;
async function load() {
  if (loading) return;
  loading = true;
  try {
    const report = await api.report();
    if (!report) throw new Error("Privacy statistics are not available.");
    $("#status").textContent = report.storageError ? "Statistics could not be saved to disk. These totals include this session's activity." : "";
    document.body.classList.toggle("private", report.privateTheme === true);
    const names = { today: "Today", week: "This week (from Monday)", all: "All time" };
    const cards = Object.entries(report.totals).map(([period, counts]) => {
      const card = element("article", "", "total-card");
      const total = counts.trackers + counts.ads + counts.consent;
      card.append(element("h2", names[period]), element("p", format(total), "number"), element("p", "network requests blocked"));
      const list = element("dl", "");
      for (const [label, count] of [["Trackers", counts.trackers], ["Ads", counts.ads], ["Consent requests", counts.consent], ["Banners closed", counts.cookies]]) list.append(element("dt", label), element("dd", format(count)));
      const saved = report.estimates[period];
      card.append(list, element("p", `Estimated savings: ${(saved.bytes / 1024 / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} MiB and ${(saved.milliseconds / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} seconds`, "savings"));
      return card;
    });
    $("#totals").replaceChildren(...cards);
    const bars = svg("g", {});
    const maximum = Math.max(1, ...report.days.map(day => day.total));
    $("#daily").replaceChildren(...report.days.map((day, index) => {
      const date = new Date(`${day.day}T12:00:00`);
      const label = date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
      const height = day.total / maximum * 150;
      const x = 12 + index * 59;
      const bar = svg("rect", { x, y: 170 - height, width: 38, height, ...(index === report.days.length - 1 ? { class: "today" } : {}) });
      bar.append(svg("title", {}, `${day.day}: ${format(day.total)} requests blocked`));
      bars.append(bar, svg("text", { x: x + 19, y: 192, "text-anchor": "middle" }, label), svg("text", { x: x + 19, y: 162 - height, "text-anchor": "middle", class: "value" }, format(day.total)));
      const row = element("tr", "");
      const dateCell = element("th", date.toLocaleDateString()); dateCell.scope = "row";
      row.append(dateCell, ...[day.trackers, day.ads, day.consent, day.total, day.cookies].map(value => element("td", format(value))));
      return row;
    }));
    $("#activity g")?.remove();
    $("#activity").append(bars);
    $("#domains").replaceChildren(...(report.domains.length ? report.domains.map(({ domain, total }) => {
      const row = element("li", domain); row.append(element("span", format(total), "domain-count")); return row;
    }) : [element("li", "No blocked tracker domains recorded yet.")]));
  } catch (error) {
    $("#status").textContent = error.message || "Privacy statistics could not be loaded.";
  } finally { loading = false; }
}
$("#reset").addEventListener("click", () => $("#reset-dialog").showModal());
$("#reset-dialog").addEventListener("close", async () => {
  if ($("#reset-dialog").returnValue !== "reset") return;
  try {
    const result = await api.reset();
    await load();
    $("#status").textContent = result?.ok ? "Statistics reset." : "Statistics could not be cleared from disk. Try again.";
  } catch { $("#status").textContent = "Statistics could not be reset. Try again."; }
  $("#reset").focus();
});
window.addEventListener("focus", () => { void load(); });
void load();

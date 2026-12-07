// Data sources: venue and feed health, freshness definitions.
import { api, dt, errorBox, h, mount, panel, skeleton, ago } from "../core.js";

export function render(root, _p, ctx) {
  const ctl = new AbortController();
  mount(root, skeleton(8));
  async function load() {
    try {
      const d = await api("/api/health", { signal: ctl.signal });
      const tbl = (rows, cols) => h("table", { class: "t" },
        h("thead", null, h("tr", null, cols.map((c) => h("th", null, c)))),
        h("tbody", null, rows.map((s) => h("tr", null,
          h("td", null, h("span", { class: "row" }, h("span", { class: `dot ${s.status}` }), s.source)),
          h("td", null, h("span", { class: `chip ${s.status}` }, s.status.toUpperCase())),
          h("td", { class: "num" }, String(s.count)), h("td", { class: "num", title: dt(s.fetched_at) }, ago(s.fetched_at)),
          h("td", { class: "small dim" }, s.error || "")))));
      mount(root,
        h("div", { class: "page-head" }, h("div", null, h("h1", null, "Data sources"),
          h("div", { class: "sub" }, `Service v${d.version} · up ${Math.round(d.uptime_s / 60)} min · analyst mode: ${d.analyst_mode}`))),
        h("div", { class: "grid g-2" },
          panel("Market venues", h("div", { class: "panel-b flush" }, tbl(d.venues, ["Venue", "Status", "Markets", "Last success", "Last error"]))),
          panel("News feeds", h("div", { class: "panel-b flush", style: { maxHeight: "520px", overflow: "auto" } }, tbl(d.news, ["Feed", "Status", "Items", "Last success", "Last error"])))),
        panel("Freshness labels", h("div", { class: "panel-b small muted col" },
          h("div", null, h("span", { class: "chip live" }, "LIVE"), " quote fetched within 2.5× the refresh interval (≈150 s)."),
          h("div", null, h("span", { class: "chip delayed" }, "DELAYED"), " fetched within 20 minutes — e.g. Kalshi markets outside the fast-refresh set between full crawls (every 15 min)."),
          h("div", null, h("span", { class: "chip stale" }, "STALE"), " older than 20 minutes: the venue has not answered; the last good copy is shown."),
          h("div", null, h("span", { class: "chip ghost" }, "PLAY $"), " Manifold markets use play money and are never mixed into cross-venue or sizing tools."),
          h("div", null, "Each market shows the time of its own last successful fetch. Price history comes from the venue's history API; if unavailable, from Resolv's own recorded snapshots."))));
    } catch (e) { if (e.name !== "AbortError") mount(root, errorBox(e.message)); }
  }
  load();
  const t = setInterval(load, 20000);
  return () => { clearInterval(t); ctl.abort(); };
}

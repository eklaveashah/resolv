// Catalyst calendar: official scheduled events + the largest markets' close times.
import { api, compact, day, empty, errorBox, ext, h, marketHref, mount, pct, skeleton, venueChip } from "../core.js";

export function render(root) {
  let days = 14;
  const ctl = new AbortController();
  const body = h("div", null, skeleton(10));
  const seg = h("div", { class: "seg", role: "group", "aria-label": "Window" }, [7, 14, 30, 60].map((d) =>
    h("button", { type: "button", class: d === days ? "on" : "", onclick: (e) => { days = d; seg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === e.target)); load(); } }, `${d}D`)));
  async function load() {
    try {
      const d = await api(`/api/catalysts?days=${days}&limit=200`, { signal: ctl.signal });
      const now = Date.now() / 1000;
      const rows = d.items.filter((c) => c.t > now - 3600);
      if (!rows.length) { body.replaceChildren(empty("No catalysts in this window")); return; }
      const groups = new Map();
      rows.forEach((c) => { const k = day(c.t); groups.set(k, [...(groups.get(k) || []), c]); });
      body.replaceChildren(...[...groups].flatMap(([k, cs]) => [h("div", { class: "day-h" }, k), h("table", { class: "t" }, h("tbody", null, cs.map((c) =>
        h("tr", null,
          h("td", { class: "num small", style: { width: "70px" } }, new Date(c.t * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })),
          h("td", { style: { width: "90px" } }, c.kind === "official_schedule" ? h("span", { class: "chip accent" }, "OFFICIAL") : venueChip(c.source)),
          h("td", { class: "title" }, h("span", { class: "ellipsis" }, c.url && c.kind === "official_schedule" ? ext(c.url, c.title) : c.title),
            c.markets && c.markets.length ? h("span", { class: "ev ellipsis" }, c.markets.slice(0, 3).map((m, i) =>
              h("a", { href: marketHref(m.id) }, `${i ? " · " : ""}${(m.outcome || m.title).slice(0, 40)} ${pct(m.prob)}`))) : null),
          h("td", { class: "r num small dim" }, c.volume_24h ? `${compact(c.volume_24h)} 24h vol` : `${c.market_ids.length} markets`)))))]));
    } catch (e) { if (e.name !== "AbortError") body.replaceChildren(h("div", { class: "panel-b" }, errorBox(e.message))); }
  }
  mount(root,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "Catalysts"),
      h("div", { class: "sub" }, "Dated events from real sources only: the Federal Reserve's FOMC calendar and the scheduled close of the most-traded markets. Short-lived daily markets are excluded.")),
      h("div", { style: { marginLeft: "auto" } }, seg)),
    h("section", { class: "panel" }, body));
  load();
  return () => ctl.abort();
}

// Cross-market intelligence: cross-venue gaps, exclusive-outcome sums, threshold ladders.
import { api, empty, errorBox, h, marketHref, mount, panel, pct, skeleton, venueChip, ago, until } from "../core.js";

const CLS = {
  inconsistent_after_costs_candidate: ["warn", "GAP AFTER SPREAD"],
  inconsistent_but_not_tradeable: ["ghost", "INSIDE SPREAD"],
  consistent: ["live", "CONSISTENT"],
  probable_mismatch: ["bad", "PROBABLE MISMATCH"],
};
const chip = (c) => h("span", { class: `chip ${CLS[c]?.[0] || "ghost"}` }, CLS[c]?.[1] || c);

export function render(root) {
  const ctl = new AbortController();
  let tab = "cross";
  const body = h("div", null, skeleton(10));
  const meta = h("span", { class: "dim small mono" });
  let data = null;
  const tabs = h("div", { class: "seg", role: "tablist" }, [["cross", "Cross-venue"], ["groups", "Exclusive outcomes"], ["ladders", "Threshold ladders"]].map(([k, l]) =>
    h("button", { type: "button", role: "tab", class: k === tab ? "on" : "", onclick: (e) => { tab = k; tabs.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === e.target)); paint(); } }, l)));

  const caveats = (cs) => h("details", { class: "small dim" }, h("summary", null, "Caveats"), h("ul", { style: { margin: "4px 0", paddingLeft: "16px" } }, cs.map((c) => h("li", null, c))));
  function paint() {
    if (!data) return;
    if (tab === "cross") {
      const rows = data.cross_venue;
      body.replaceChildren(rows.length ? h("table", { class: "t" },
        h("thead", null, h("tr", null, ["Question (venue A)", "A", "B", "Gap", "After spread", "Closes", "Status", ""].map((x, i) => h("th", { class: i > 0 && i < 6 ? "r" : "" }, x)))),
        h("tbody", null, rows.map((c) => h("tr", null,
          h("td", { class: "title" }, h("a", { class: "ellipsis", href: marketHref(c.a.id) }, c.a.title),
            h("a", { class: "ev ellipsis", href: marketHref(c.b.id) }, `${c.b.venue}: ${c.b.title}`)),
          h("td", { class: "r" }, venueChip(c.a.venue), " ", h("span", { class: "prob" }, pct(c.a.prob))),
          h("td", { class: "r" }, venueChip(c.b.venue), " ", h("span", { class: "prob" }, pct(c.b.prob))),
          h("td", { class: "r num" }, `${(c.price_gap * 100).toFixed(1)}`),
          h("td", { class: "r num" }, c.gap_after_spread == null ? "—" : `${(c.gap_after_spread * 100).toFixed(1)}¢`),
          h("td", { class: "r num small" }, `${until(c.a.close_time)} / ${until(c.b.close_time)}`),
          h("td", null, chip(c.classification)), h("td", null, caveats(c.caveats)))))) : empty("No near-identical questions matched across venues"));
    } else if (tab === "groups") {
      const rows = data.exclusive_groups;
      body.replaceChildren(rows.length ? h("table", { class: "t" },
        h("thead", null, h("tr", null, ["Event", "Venue", "Legs", "Σ mid", "Σ bid", "Σ ask", "Status", "Detail"].map((x, i) => h("th", { class: i >= 2 && i <= 5 ? "r" : "" }, x)))),
        h("tbody", null, rows.map((g) => h("tr", { class: "click", onclick: () => (location.hash = marketHref(g.market_ids[0])) },
          h("td", { class: "title" }, h("span", { class: "ellipsis" }, g.event_title || g.event_id)), h("td", null, venueChip(g.venue)),
          h("td", { class: "r num" }, String(g.n_legs)), h("td", { class: "r num" }, g.sum_mid.toFixed(3)),
          h("td", { class: "r num" }, g.sum_bid == null ? "—" : g.sum_bid.toFixed(3)), h("td", { class: "r num" }, g.sum_ask == null ? "—" : g.sum_ask.toFixed(3)),
          h("td", null, chip(g.classification)), h("td", { class: "small muted" }, g.detail || ""))))) : empty("No inconsistent outcome groups"));
    } else {
      const rows = data.ladders;
      body.replaceChildren(rows.length ? h("table", { class: "t" },
        h("thead", null, h("tr", null, ["Event", "Lower threshold", "Higher threshold", "Violation", "Status"].map((x, i) => h("th", { class: i === 3 ? "r" : "" }, x)))),
        h("tbody", null, rows.map((l) => h("tr", null,
          h("td", { class: "title" }, h("span", { class: "ellipsis" }, l.event_title || ""), h("span", { class: "ev" }, `${l.venue} · P(${l.direction} X) should ${l.direction === "above" ? "fall" : "rise"} as X rises`)),
          h("td", null, h("a", { href: marketHref(l.lower.id) }, `${l.lower.threshold.toLocaleString()} → ${pct(l.lower.prob)}`)),
          h("td", null, h("a", { href: marketHref(l.higher.id) }, `${l.higher.threshold.toLocaleString()} → ${pct(l.higher.prob)}`)),
          h("td", { class: "r num" }, `${(l.violation * 100).toFixed(1)} pts`), h("td", null, chip(l.classification)))))) : empty("No monotonicity violations in two-sided markets"));
    }
  }
  api("/api/crossmarket", { signal: ctl.signal }).then((d) => {
    data = d;
    meta.textContent = `scanned ${ago(d.as_of)} · ${d.cross_venue.length} venue pairs · ${d.exclusive_groups.length} groups · ${d.ladders.length} ladder breaks`;
    paint();
  }).catch((e) => { if (e.name !== "AbortError") body.replaceChildren(h("div", { class: "panel-b" }, errorBox(e.message))); });

  mount(root,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "Cross-market"),
      h("div", { class: "sub" }, "Logical-consistency checks across related markets. Every row is a candidate for human review — never risk-free arbitrage."))),
    h("div", { class: "note", style: { marginBottom: "12px" } }, data?.note || "Cross-venue pairs are matched only when titles are near-identical; resolution sources, dates, fees and size at the quote must still be verified. Exclusive-outcome “buy all” checks are only shown when the listed outcomes look exhaustive (midpoints ≈ 1)."),
    h("section", { class: "panel" }, h("div", { class: "panel-h" }, tabs, h("div", { class: "right" }, meta)), h("div", { class: "panel-b flush", style: { overflowX: "auto" } }, body)));
  return () => ctl.abort();
}

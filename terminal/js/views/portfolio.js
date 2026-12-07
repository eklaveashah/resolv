// Paper portfolio & risk: positions, EV, Monte Carlo P&L distribution, exposure, sensitivity.
import { api, empty, errorBox, h, marketHref, money, mount, panel, pct, skeleton, toast, venueChip, dirClass, pts } from "../core.js";

export function render(root) {
  const ctl = new AbortController();
  mount(root, skeleton(8));
  async function load() {
    let d;
    try { d = await api("/api/portfolio", { signal: ctl.signal }); }
    catch (e) { if (e.name !== "AbortError") mount(root, errorBox(e.message)); return; }
    const head = h("div", { class: "page-head" }, h("div", null, h("h1", null, "Paper portfolio"),
      h("div", { class: "sub" }, d.disclaimer + " Add positions from any market page.")));
    if (!d.positions.length) {
      mount(root, head, h("section", { class: "panel" }, empty("No paper positions yet", h("span", null, "Open a market from the ", h("a", { href: "#/markets" }, "screener"), " and use “Paper buy YES/NO”."))));
      return;
    }
    const s = d.summary, sim = d.simulation;
    const k = (label, v, sub, cls) => h("div", { class: "kpi" }, h("div", { class: "k" }, label), h("div", { class: `v ${cls || ""}` }, v), h("div", { class: "s" }, sub || ""));
    const kpis = h("div", { class: "kpis" },
      k("Capital at risk", money(s.total_stake), `${d.positions.length} positions`),
      k("Mark value", money(s.mark_value), "at exit-side quotes"),
      k("EV (market probs)", money(s.ev_market), "≈ 0 minus costs by construction", dirClass(s.ev_market, 0.5)),
      k("EV (your probs)", s.ev_user == null ? "—" : money(s.ev_user), "uses the prob you entered", dirClass(s.ev_user, 0.5)),
      k("Worst 5% (VaR / CVaR)", sim.var95 > 0 ? `−${money(sim.var95)} / −${money(sim.cvar95)}`.replace("−-", "−") : "no loss",
        sim.var95 > 0 ? "simulated loss at the 5th percentile / average beyond it" : "even the worst 5% of paths end at or above zero"),
      k("Max loss / gain", `${money(s.max_loss)} / ${money(s.max_gain)}`, "exact bounds"));
    const rows = h("table", { class: "t" },
      h("thead", null, h("tr", null, ["", "Market", "Side", "Stake", "Entry", "Now", "Contracts", "If YES", "If NO", "EV mkt", "EV you", "Unreal.", ""].map((x, i) => h("th", { class: i > 2 && i < 12 ? "r" : "" }, x)))),
      h("tbody", null, d.positions.map((p) => {
        const m = p.market, x = p.metrics || {};
        return h("tr", null,
          h("td", null, m ? venueChip(m.venue) : h("span", { class: "chip bad" }, "GONE")),
          h("td", { class: "title" }, m ? h("a", { class: "ellipsis", href: marketHref(m.id) }, m.title) : h("span", { class: "dim" }, `${p.market_id} (no longer listed)`)),
          h("td", null, h("span", { class: `chip ${p.side === "YES" ? "live" : "bad"}` }, p.side)),
          h("td", { class: "r num" }, money(p.stake)), h("td", { class: "r num" }, pct(p.entry_prob)), h("td", { class: "r num" }, m ? pct(m.prob) : "—"),
          h("td", { class: "r num" }, x.contracts ? x.contracts.toFixed(1) : "—"),
          h("td", { class: `r num ${dirClass(x.pnl_if_yes)}` }, money(x.pnl_if_yes)), h("td", { class: `r num ${dirClass(x.pnl_if_no)}` }, money(x.pnl_if_no)),
          h("td", { class: "r num" }, money(x.ev_market)), h("td", { class: "r num" }, x.ev_user == null ? "—" : money(x.ev_user)),
          h("td", { class: `r num ${dirClass(x.unrealized_pnl)}` }, money(x.unrealized_pnl)),
          h("td", null, h("button", { class: "btn sm ghost", type: "button", "aria-label": "Remove position", onclick: async () => {
            await api(`/api/portfolio/positions/${p.id}`, { method: "DELETE" }); toast("Position removed"); load(); } }, "×")));
      })));
    // histogram
    const counts = sim.histogram.counts, edges = sim.histogram.edges, maxc = Math.max(...counts);
    const hist = h("div", { class: "hist", role: "img", "aria-label": "Simulated P&L distribution" }, counts.map((c, i) => {
      const mid = (edges[i] + edges[i + 1]) / 2;
      return h("i", { class: mid < 0 ? "neg" : "pos", style: { height: `${(c / maxc) * 100}%` }, title: `${money(edges[i])} to ${money(edges[i + 1])}: ${(c / sim.n_paths * 100).toFixed(1)}%` });
    }));
    const pctl = sim.percentiles;
    const simPanel = panel("Simulated P&L at resolution", h("div", { class: "panel-b col" },
      hist,
      h("div", { class: "row small mono", style: { justifyContent: "space-between" } }, h("span", null, money(edges[0])), h("span", null, money(edges[edges.length - 1]))),
      h("dl", { class: "kv" },
        h("dt", null, "Paths"), h("dd", null, sim.n_paths.toLocaleString()),
        h("dt", null, "Mean / analytic EV"), h("dd", null, `${money(sim.mean)} / ${money(sim.analytic_ev)}`),
        h("dt", null, "Std dev"), h("dd", null, money(sim.std)),
        h("dt", null, "P(loss)"), h("dd", null, pct(sim.prob_loss)),
        h("dt", null, "5th / 50th / 95th pct"), h("dd", null, `${money(pctl["5"])} / ${money(pctl["50"])} / ${money(pctl["95"])}`),
        h("dt", null, "If independent: std / VaR95"), h("dd", null, `${money(d.simulation_independent.std)} / ${money(d.simulation_independent.var95)}`))),
      { foot: "Outcomes drawn at current market probabilities with a Gaussian copula. Correlations are assumptions (below), not estimates." });
    const sens = panel("Sensitivity: EV if every probability shifts", h("div", { class: "panel-b flush" }, h("table", { class: "t" }, h("tbody", null,
      d.sensitivity.map((r) => h("tr", null, h("td", { class: "num" }, `${pts(r.shift, 0)} pts`), h("td", { class: `r num ${dirClass(r.ev, 0.5)}` }, money(r.ev))))))));
    const expo = (title, obj) => panel(title, h("div", { class: "panel-b flush" }, h("table", { class: "t" }, h("tbody", null,
      Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k2, v]) => h("tr", null, h("td", { class: "ellipsis" }, k2), h("td", { class: "r num" }, money(v))))))));
    mount(root, head, kpis,
      d.warnings.length ? h("div", { class: "note", style: { marginBottom: "12px" } }, `Concentration: ${d.warnings.join("; ")}.`) : null,
      h("section", { class: "panel", style: { marginBottom: "12px", overflowX: "auto" } }, h("div", { class: "panel-h" }, h("h2", null, "Positions")), rows),
      h("div", { class: "grid g-3" }, simPanel,
        h("div", { class: "col", style: { gap: "12px" } }, sens, panel("Correlation assumptions", h("div", { class: "panel-b small muted col" }, d.correlation_assumptions.map((a) => h("div", null, `• ${a}`))))),
        h("div", { class: "col", style: { gap: "12px" } }, expo("Exposure by category", d.exposure.by_category), expo("Exposure by venue", d.exposure.by_venue))));
  }
  load();
  return () => ctl.abort();
}

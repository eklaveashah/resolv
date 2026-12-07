// Model card & validation: data, held-out metrics vs the market baseline, reliability, backtest.
import { api, empty, errorBox, h, mount, panel, skeleton, pct } from "../core.js";

const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

function reliabilityChart(series) {
  const c = h("canvas", { role: "img", "aria-label": "Reliability diagram: predicted probability vs observed frequency" });
  const wrap = h("div", { style: { height: "300px", position: "relative" } }, c);
  const draw = () => {
    const r = wrap.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    c.width = r.width * dpr; c.height = r.height * dpr; c.style.width = "100%"; c.style.height = "100%";
    const g = c.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = r.width, H = r.height, L = 40, R = W - 12, T = 10, B = H - 30;
    const X = (v) => L + v * (R - L), Y = (v) => B - v * (B - T);
    g.strokeStyle = css("--line"); g.fillStyle = css("--fg-3"); g.font = `10.5px ${css("--mono")}`;
    for (let v = 0; v <= 1.001; v += 0.2) {
      g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(R, Y(v)); g.stroke();
      g.fillText(`${Math.round(v * 100)}`, 8, Y(v) + 3); g.fillText(`${Math.round(v * 100)}`, X(v) - 6, H - 12);
    }
    g.setLineDash([4, 4]); g.strokeStyle = css("--fg-3"); g.beginPath(); g.moveTo(X(0), Y(0)); g.lineTo(X(1), Y(1)); g.stroke(); g.setLineDash([]);
    series.forEach(({ bins, color }) => {
      const tot = bins.reduce((a, b) => a + b.n, 0);
      g.strokeStyle = color; g.lineWidth = 1.5; g.beginPath();
      bins.forEach((b, i) => (i ? g.lineTo(X(b.mean_pred), Y(b.freq)) : g.moveTo(X(b.mean_pred), Y(b.freq))));
      g.stroke();
      bins.forEach((b) => { g.fillStyle = color; g.beginPath(); g.arc(X(b.mean_pred), Y(b.freq), 2 + 6 * Math.sqrt(b.n / tot), 0, 7); g.fill(); });
    });
    g.fillStyle = css("--fg-3"); g.fillText("predicted %  →", R - 90, H - 2);
  };
  new ResizeObserver(draw).observe(wrap);
  return wrap;
}

export function render(root) {
  const ctl = new AbortController();
  mount(root, skeleton(10));
  Promise.all([api("/api/model", { signal: ctl.signal }), api("/api/model/report", { signal: ctl.signal })]).then(([card, rep]) => {
    if (!card.available) { mount(root, h("div", { class: "page-head" }, h("h1", null, "Model & validation")), empty("No model installed", card.reason)); return; }
    const ev = rep.evaluation, bt = rep.backtest, v = card.validation, td = card.training_data;
    const k = (label, val, sub, cls) => h("div", { class: "kpi" }, h("div", { class: "k" }, label), h("div", { class: `v ${cls || ""}` }, val), h("div", { class: "s" }, sub));
    const models = Object.entries(ev.test);
    const metricTable = h("table", { class: "t" },
      h("thead", null, h("tr", null, ["Model (held-out test)", "Brier", "Log loss", "ECE", "Δ Brier vs market", "95% CI (event bootstrap)", "Verdict"].map((x, i) => h("th", { class: i && i < 6 ? "r" : "" }, x)))),
      h("tbody", null, models.map(([name, s]) => {
        const vs = s.vs_market;
        const beats = vs && vs.ci95[1] < 0;
        return h("tr", null, h("td", { class: "mono" }, name === "market" ? "market price (baseline)" : name),
          h("td", { class: "r num" }, s.brier.toFixed(5)), h("td", { class: "r num" }, s.log_loss.toFixed(4)), h("td", { class: "r num" }, s.ece.toFixed(4)),
          h("td", { class: "r num" }, vs ? vs.delta.toFixed(5) : "—"), h("td", { class: "r num" }, vs ? `[${vs.ci95[0].toFixed(5)}, ${vs.ci95[1].toFixed(5)}]` : "—"),
          h("td", null, vs ? h("span", { class: `chip ${beats ? "live" : "warn"}` }, beats ? "BEATS MARKET" : "NOT SIGNIFICANT") : h("span", { class: "chip ghost" }, "BASELINE")));
      })));
    const wf = h("table", { class: "t" }, h("thead", null, h("tr", null, Object.keys(ev.walk_forward[0]).map((x) => h("th", { class: "r" }, x)))),
      h("tbody", null, ev.walk_forward.map((r) => h("tr", null, Object.entries(r).map(([key, x]) => h("td", { class: "r num" }, key !== "fold" && key !== "n_test" ? Number(x).toFixed(5) : String(x)))))));
    const shipped = ev.test[models.find(([n]) => n.startsWith("logit_full"))?.[0]];
    const rel = reliabilityChart([{ bins: ev.test.market.reliability, color: css("--fg-2") }, ...(shipped ? [{ bins: shipped.reliability, color: css("--info") }] : [])]);
    const btRows = [];
    for (const [strat, byCost] of Object.entries(bt.results)) {
      for (const [cost, s] of Object.entries(byCost)) {
        btRows.push(h("tr", null, h("td", { class: "mono" }, strat), h("td", { class: "mono" }, cost.replace("half_spread_", "")),
          h("td", { class: "r num" }, String(s.n_positions || 0)),
          h("td", { class: "r num" }, s.n_positions ? pct(s.roi_on_staked) : "—"),
          h("td", { class: "r num" }, s.n_positions ? `[${pct(s.roi_on_staked_ci95_event_bootstrap[0])}, ${pct(s.roi_on_staked_ci95_event_bootstrap[1])}]` : "—"),
          h("td", { class: "r num" }, s.n_positions ? pct(s.hit_rate, 0) : "—"),
          h("td", { class: "r num" }, s.n_positions ? `$${Math.round(s.max_drawdown).toLocaleString()}` : "—")));
      }
    }
    mount(root,
      h("div", { class: "page-head" }, h("div", null, h("h1", null, "Model & validation"),
        h("div", { class: "sub" }, `${card.family} · ${card.version} · trained ${card.trained_at}`))),
      h("div", { class: `note ${card.status === "validated" ? "info" : ""}`, style: { marginBottom: "12px" } },
        h("b", null, `Status: ${card.status.toUpperCase()}. `), card.verdict,
        " A model is called validated only if the 95% confidence interval of its Brier-score difference against the contemporaneous market price lies entirely below zero on held-out data."),
      h("div", { class: "kpis" },
        k("Training rows", td.rows.toLocaleString(), `${td.markets.toLocaleString()} markets · ${td.events.toLocaleString()} events`),
        k("Test period", `${td.split_close_ranges.test[0].slice(5)}→${td.split_close_ranges.test[1].slice(5)}`, td.split_close_ranges.test[0].slice(0, 4)),
        k("Test rows", v.n_test.toLocaleString(), "scored once"),
        k("Brier: model", v.brier_model.toFixed(4), "lower is better"),
        k("Brier: market", v.brier_market.toFixed(4), "baseline"),
        k("Δ 95% CI", `[${v.delta_ci[0].toFixed(4)}, ${v.delta_ci[1].toFixed(4)}]`, v.delta_ci[1] < 0 ? "excludes 0" : "includes 0", v.delta_ci[1] < 0 ? "up" : "")),
      h("div", { class: "grid g-2", style: { marginBottom: "12px" } },
        panel("Held-out test metrics", h("div", { class: "panel-b flush", style: { overflowX: "auto" } }, metricTable),
          { foot: `Selected on validation: ${ev.selected_model}. Splits by event and close time: train ${ev.data.split_close_ranges.train.join(" → ")}, validation ${ev.data.split_close_ranges.val.join(" → ")}, test ${ev.data.split_close_ranges.test.join(" → ")}.` }),
        panel("Reliability (test)", h("div", { class: "panel-b" }, rel,
          h("div", { class: "row small", style: { gap: "14px" } }, h("span", { style: { color: css("--fg-2") } }, "● market price"), h("span", { style: { color: css("--info") } }, "● shipped model"), h("span", { class: "dim" }, "dot size ∝ rows; dashed = perfect calibration"))))),
      h("div", { class: "grid g-2", style: { marginBottom: "12px" } },
        panel("Walk-forward Brier (expanding window, train+validation)", h("div", { class: "panel-b flush", style: { overflowX: "auto" } }, wf)),
        panel("Coefficients (log-odds)", h("div", { class: "panel-b flush", style: { maxHeight: "300px", overflow: "auto" } }, h("table", { class: "t" }, h("tbody", null,
          Object.entries(card.coefficients).map(([n, c]) => h("tr", null, h("td", { class: "mono small" }, n), h("td", { class: "r num" }, c.toFixed(4))))))))),
      panel("Backtest on the test period (simulated)", h("div", { class: "panel-b flush", style: { overflowX: "auto" } }, h("table", { class: "t" },
        h("thead", null, h("tr", null, ["Strategy", "Half-spread", "Positions", "ROI on staked", "95% CI (event bootstrap)", "Hit rate", "Max drawdown"].map((x, i) => h("th", { class: i > 1 ? "r" : "" }, x)))),
        h("tbody", null, btRows))),
        { foot: "Simulated on historical data under stated assumptions: one decision per market 3 days before close, entry at price ± half-spread, no fees, ¼-Kelly capped at 2% of a fixed $10k bankroll, no compounding, no slippage beyond the spread. 8 strategy/cost combinations were tested on one period, so treat positive results as hypotheses to confirm with forward paper-trading, not as expected returns." }));
  }).catch((e) => { if (e.name !== "AbortError") mount(root, errorBox(e.message)); });
  return () => ctl.abort();
}

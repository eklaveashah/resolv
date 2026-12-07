// Market detail: price & history, order book, model estimate, linked news, event context, sizing.
import { api, chg, compact, dt, empty, errorBox, ext, freshChip, h, marketHref, mount, panel, pct, playChip, pts, skeleton, toast, until, venueChip, dirClass, money } from "../core.js";
import { probChart } from "../chart.js";
import { marketTable, newsItem } from "./common.js";

export function render(root, [id]) {
  const ctl = new AbortController();
  const sig = { signal: ctl.signal };
  let chart = null;
  mount(root, skeleton(8));

  api(`/api/markets/${encodeURIComponent(id)}`, sig).then((d) => paint(d)).catch((e) => {
    if (e.name === "AbortError") return;
    mount(root, h("div", { class: "crumbs" }, h("a", { href: "#/markets" }, "Screener"), " / market"),
      errorBox(e.status === 404 ? "This market is not in the live catalog. It may have closed, or the catalog is still loading — try again in a minute." : e.message));
  });

  function paint(d) {
    const m = d.market;
    const fc = d.forecast;
    let watching = d.watching;
    const watchBtn = h("button", { class: "btn", type: "button" });
    const paintWatch = () => { watchBtn.textContent = watching ? "★ Watching" : "☆ Watch"; watchBtn.setAttribute("aria-pressed", String(watching)); };
    watchBtn.addEventListener("click", async () => {
      try {
        if (watching) await api(`/api/watchlist/${encodeURIComponent(m.id)}`, { method: "DELETE" });
        else await api("/api/watchlist", { method: "POST", body: { market_id: m.id } });
        watching = !watching; paintWatch(); toast(watching ? "Added to watchlist" : "Removed from watchlist");
      } catch (e) { toast(e.message); }
    });
    paintWatch();

    const stat = (k, v, title) => h("div", { class: "stat", title }, h("div", { class: "k" }, k), h("div", { class: "v" }, v));
    const head = h("div", { class: "mhead" },
      h("div", { class: "grow" },
        h("div", { class: "row wrap" }, venueChip(m.venue), m.play_money ? playChip() : freshChip(m), h("span", { class: "chip ghost" }, m.category),
          m.mutually_exclusive_group ? h("span", { class: "chip ghost", title: "The venue flags this event's outcomes as mutually exclusive" }, "EXCLUSIVE OUTCOMES") : null,
          h("span", { class: "dim small mono" }, `updated ${m.fetched_at ? new Date(m.fetched_at * 1000).toLocaleTimeString() : "—"}`)),
        h("h1", null, m.title),
        m.event_title && m.event_title !== m.title ? h("div", { class: "muted small" }, m.event_title) : null),
      h("div", { class: "col", style: { alignItems: "flex-end", gap: "4px" } },
        h("div", { class: "bigprob" }, pct(m.prob)),
        h("div", { class: "row" }, chg(m.move_24h), h("span", { class: "dim small" }, "24h"),
          h("span", { class: "dim small", title: "How the probability was derived" }, `· ${m.prob_source === "mid" ? "midpoint" : m.prob_source === "last" ? "last trade" : "venue"}`)),
        h("div", { class: "row" }, watchBtn,
          h("a", { class: "btn", href: `#/research`, onclick: () => sessionStorage.setItem("resolv:ask", JSON.stringify({ market_id: m.id, title: m.title })) }, "Ask analyst"),
          m.url ? ext(m.url, h("span", { class: "btn ghost" }, `Open on ${m.venue} ↗`)) : null)));

    const stats = h("div", { class: "stats" },
      stat("Bid / Ask", `${pct(m.bid)} / ${pct(m.ask)}`), stat("Spread", m.spread == null ? "—" : `${(m.spread * 100).toFixed(1)}¢`),
      stat("Vol 24h", m.play_money ? compact(m.volume_24h, "Ṁ") : compact(m.volume_24h, m.venue === "kalshi" ? "" : "$"), m.venue === "kalshi" ? "Kalshi reports contracts" : ""),
      stat("Closes", until(m.close_time), dt(m.close_time, { year: "numeric" })),
      stat("Volume (total)", compact(m.volume, m.play_money ? "Ṁ" : m.venue === "kalshi" ? "" : "$")), stat("Liquidity", compact(m.liquidity, "$")),
      stat("Open interest", compact(m.open_interest)), stat("Source", m.venue, `Fetched ${dt(m.fetched_at, { second: "2-digit" })}`));

    // chart
    const chartWrap = h("div", { class: "chart-wrap" }, h("div", { class: "panel-b" }, h("div", { class: "sk", style: { height: "260px" } })));
    const histSrc = h("span", { class: "dim small mono" });
    let range = "1w";
    const seg = h("div", { class: "seg", role: "group", "aria-label": "Chart range" }, ["1d", "1w", "1m", "3m", "all"].map((r) =>
      h("button", { type: "button", class: r === range ? "on" : "", onclick: (e) => { range = r; seg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === e.target)); loadChart(); } }, r.toUpperCase())));
    const markers = (d.news || []).filter((n) => n.published_at).map((n) => ({ t: n.published_at, title: n.title, source: n.source, url: n.url }));
    async function loadChart() {
      try {
        const hd = await api(`/api/markets/${encodeURIComponent(m.id)}/history?range=${range}`, sig);
        histSrc.textContent = `${hd.points.length} pts · ${hd.source === "venue" ? `${m.venue} history API` : "Resolv recorded snapshots"}`;
        chart?.destroy();
        chart = probChart(chartWrap, { points: hd.points, markers,
          model: fc ? { p: fc.model_prob, lo: fc.interval?.[0], hi: fc.interval?.[1] } : null,
          onMarker: (mk) => window.open(mk.url, "_blank", "noopener,noreferrer") });
      } catch (e) { if (e.name !== "AbortError") chartWrap.replaceChildren(h("div", { class: "panel-b" }, errorBox(`History unavailable: ${e.message}`))); }
    }
    const chartPanel = panel("Probability", chartWrap, { right: h("div", { class: "row" }, histSrc, seg),
      foot: markers.length ? "▲ marks the publication time of linked articles (hover, click to open). Timing overlap is not evidence of cause." : null });

    // order book
    const bookBody = h("div", { class: "panel-b" }, m.play_money ? empty("No order book", "Manifold uses an automated market maker.") : skeleton(4));
    if (!m.play_money) {
      api(`/api/markets/${encodeURIComponent(m.id)}/book`, sig).then((b) => {
        const max = Math.max(1, ...b.bids.slice(0, 10).map((x) => x[1]), ...b.asks.slice(0, 10).map((x) => x[1]));
        const lv = (cls, [p, s]) => h("div", { class: `lv ${cls}` }, h("i", { style: { width: `${(s / max) * 100}%` } }), h("span", null, pct(p)), h("span", null, compact(s)));
        bookBody.replaceChildren(h("div", { class: "book" },
          h("div", { class: "side" }, h("div", { class: "tiny dim upper" }, "Bids (YES)"), b.bids.length ? b.bids.slice(0, 10).map((x) => lv("bid", x)) : h("div", { class: "dim" }, "none")),
          h("div", { class: "side" }, h("div", { class: "tiny dim upper" }, "Asks (YES)"), b.asks.length ? b.asks.slice(0, 10).map((x) => lv("ask", x)) : h("div", { class: "dim" }, "none"))),
          h("div", { class: "dim small", style: { marginTop: "6px" } }, `Fetched ${new Date(b.fetched_at * 1000).toLocaleTimeString()} · sizes in contracts/shares`));
      }).catch((e) => { if (e.name !== "AbortError") bookBody.replaceChildren(errorBox(e.message)); });
    }

    // model
    const modelBody = h("div", { class: "panel-b col" });
    if (fc) {
      const ci = fc.validation.delta_ci;
      modelBody.append(
        h("div", { class: "row" }, h("span", { class: `chip ${fc.status === "validated" ? "live" : "warn"}` }, fc.status.toUpperCase()),
          h("span", { class: "dim small mono" }, fc.version)),
        h("div", { class: "row", style: { gap: "20px" } },
          h("div", null, h("div", { class: "tiny dim upper" }, "Model"), h("div", { class: "prob", style: { fontSize: "20px" } }, pct(fc.model_prob))),
          h("div", null, h("div", { class: "tiny dim upper" }, "Market"), h("div", { class: "prob", style: { fontSize: "20px" } }, pct(fc.market_prob))),
          h("div", null, h("div", { class: "tiny dim upper" }, "Divergence"), h("div", { class: `prob ${dirClass(fc.divergence, 0.005)}`, style: { fontSize: "20px" } }, pts(fc.divergence)))),
        fc.interval ? h("div", { class: "small muted" }, `Band ${pct(fc.interval[0])} – ${pct(fc.interval[1])} (${fc.interval_kind})`) : null,
        h("div", { class: "note" }, `${fc.verdict} Held-out Brier: model ${fc.validation.brier_model.toFixed(4)} vs market ${fc.validation.brier_market.toFixed(4)}; 95% CI of the difference [${ci[0].toFixed(4)}, ${ci[1].toFixed(4)}] (n=${fc.validation.n_test}).`),
        h("dl", { class: "kv" }, Object.entries(fc.inputs).flatMap(([k, v]) => [h("dt", null, k.replace(/_/g, " ")), h("dd", null, String(v))])),
        h("div", { class: "tiny dim upper" }, "Largest contributions (log-odds)"),
        h("dl", { class: "kv" }, fc.top_contributions_logodds.flatMap((c) => [h("dt", null, c.feature), h("dd", { class: dirClass(c.value, 0.01) }, c.value.toFixed(3))])),
        h("ul", { class: "small dim", style: { margin: 0, paddingLeft: "16px" } }, fc.limitations.map((l) => h("li", null, l))),
        h("a", { class: "small", href: "#/model" }, "Methodology & validation →"));
    } else {
      modelBody.append(empty("No model estimate", m.venue === "polymarket" ? "Insufficient price history for the model's features." :
        "The model was trained on Polymarket only, so it makes no claim about this venue."));
    }

    // news
    const newsBody = h("div", null, d.news.length ? skeleton(3) : empty("No linked news in the last 72 hours", "Relevance-matched articles appear here as feeds refresh."));
    if (d.news.length) {
      api(`/api/markets/${encodeURIComponent(m.id)}/news`, sig).then((nd) => newsBody.replaceChildren(...nd.items.map((n) => newsItem(n, { showLinks: false }))))
        .catch(() => newsBody.replaceChildren(...d.news.map((n) => newsItem(n, { showLinks: false }))));
    }

    // sizing tools
    const sizing = sizingPanel(m);

    const left = h("div", { class: "col", style: { gap: "12px" } },
      chartPanel,
      panel(`Linked news (${d.news.length})`, newsBody, { foot: "Matched by entities, text similarity and category. “price since” is the observed change after publication, not an attributed effect." }),
      d.event_markets.length > 1 ? panel(`Outcomes in this event (${d.event_markets.length})`, h("div", { class: "panel-b flush", style: { maxHeight: "360px", overflow: "auto" } },
        marketTable(d.event_markets, { cols: ["title", "prob", "bid", "ask", "move", "vol24"], compactRows: true }))) : null,
      d.related.length ? panel("Related markets", h("div", { class: "panel-b flush" }, marketTable(d.related, { cols: ["venue", "title", "prob", "move", "close"] })),
        { foot: "Related by question wording. Not a statement of correlation." }) : null,
      panel("Resolution criteria", h("div", { class: "panel-b" }, h("div", { class: "rules" }, m.rules || "The venue did not publish rules text for this market."),
        m.resolution_source ? h("div", { class: "small dim", style: { marginTop: "6px" } }, `Sources: ${m.resolution_source}`) : null)));
    const right = h("div", { class: "col", style: { gap: "12px" } },
      panel("Model estimate", modelBody), panel("Order book", bookBody), sizing);

    mount(root,
      h("div", { class: "crumbs" }, h("a", { href: "#/markets" }, "Screener"), " / ", m.category, " / ", h("span", { class: "mono" }, m.venue_id)),
      h("section", { class: "panel", style: { marginBottom: "12px" } }, h("div", { class: "panel-b" }, head), stats),
      h("div", { class: "grid g-main" }, left, right));
    loadChart();
  }

  function sizingPanel(m) {
    if (m.play_money) return panel("Position sizing", h("div", { class: "panel-b" }, empty("Not available", "Sizing is only offered for real-money markets.")));
    const p = h("input", { class: "inp", type: "number", min: 0, max: 100, step: 0.5, value: m.prob != null ? (m.prob * 100).toFixed(1) : 50, style: { width: "90px" }, "aria-label": "Your probability %" });
    const bank = h("input", { class: "inp", type: "number", min: 1, step: 100, value: 10000, style: { width: "110px" }, "aria-label": "Bankroll $" });
    const frac = h("select", { class: "inp", "aria-label": "Kelly fraction" }, [["0.25", "¼ Kelly"], ["0.5", "½ Kelly"], ["1", "Full Kelly"]].map(([v, l]) => h("option", { value: v }, l)));
    const out = h("div", { class: "col", style: { gap: "6px" } });
    const stake = h("input", { class: "inp", type: "number", min: 1, step: 10, value: 100, style: { width: "100px" }, "aria-label": "Paper stake $" });
    async function calc() {
      try {
        const r = await api("/api/quant/kelly", { method: "POST", body: { p: Number(p.value) / 100, market_id: m.id, side: "auto", fraction: Number(frac.value), max_fraction: 0.2, bankroll: Number(bank.value) } });
        out.replaceChildren(
          h("dl", { class: "kv" },
            h("dt", null, "Side"), h("dd", null, r.recommendation > 0 ? r.side : "none"),
            h("dt", null, "Entry (incl. spread)"), h("dd", null, `${(r.entry_price * 100).toFixed(1)}¢ + fee ${(r.fee_per_contract * 100).toFixed(2)}¢`),
            h("dt", null, "Break-even prob"), h("dd", null, pct(r.break_even_prob)),
            h("dt", null, "Edge after costs"), h("dd", { class: dirClass(r.edge_after_costs) }, pts(r.edge_after_costs)),
            h("dt", null, "EV per $1"), h("dd", { class: dirClass(r.ev_per_dollar) }, r.ev_per_dollar.toFixed(3)),
            h("dt", null, "Full Kelly"), h("dd", null, isFinite(r.kelly_full) ? pct(Math.max(0, r.kelly_full)) : "—"),
            h("dt", null, "Suggested stake"), h("dd", null, r.stake != null ? `${money(r.stake)} (${pct(r.recommendation)})` : "—")),
          h("div", { class: "dim small" }, `Fees: ${r.fee_source}. ${r.disclaimer}`));
        stake.value = Math.max(1, Math.round(r.stake || 100));
      } catch (e) { out.replaceChildren(errorBox(e.message)); }
    }
    async function addPaper(side) {
      try {
        const r = await api("/api/portfolio/positions", { method: "POST", body: { market_id: m.id, side, stake: Number(stake.value), my_prob: Number(p.value) / 100 } });
        toast(`Paper ${side} added: ${side === "YES" ? (r.entry_prob * 100).toFixed(1) : ((1 - r.entry_prob) * 100).toFixed(1)}¢ per contract`);
      } catch (e) { toast(e.message); }
    }
    [p, bank, frac].forEach((el) => el.addEventListener("change", calc));
    calc();
    return panel("Position sizing (Kelly)", h("div", { class: "panel-b col" },
      h("div", { class: "row wrap" }, h("label", { class: "f" }, "Your prob %", p), h("label", { class: "f" }, "Bankroll $", bank), h("label", { class: "f" }, "Fraction", frac)),
      out,
      h("div", { class: "row wrap", style: { borderTop: "1px solid var(--line)", paddingTop: "8px" } },
        h("label", { class: "f" }, "Paper stake $", stake),
        h("button", { class: "btn", type: "button", onclick: () => addPaper("YES") }, "Paper buy YES"),
        h("button", { class: "btn", type: "button", onclick: () => addPaper("NO") }, "Paper buy NO"),
        h("a", { class: "small", href: "#/portfolio" }, "Portfolio →")),
      h("div", { class: "dim small" }, "Paper positions only. Resolv never sends orders to a venue.")));
  }

  return () => { ctl.abort(); chart?.destroy(); };
}

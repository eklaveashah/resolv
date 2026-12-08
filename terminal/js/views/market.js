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
    const dir = dirClass(m.move_24h);
    const srcLabel = m.prob_source === "mid" ? "bid/ask midpoint" : m.prob_source === "last" ? "last trade inside the quote" : "venue-reported price";
    const quoteRow = m.play_money ? h("div", { class: "mq dim small" }, "Automated market maker · play money") :
      h("div", { class: "mq" },
        h("div", null, h("span", { class: "k" }, "Bid"), h("span", { class: "v up" }, pct(m.bid))),
        h("div", null, h("span", { class: "k" }, "Ask"), h("span", { class: "v down" }, pct(m.ask))),
        h("div", null, h("span", { class: "k" }, "Spread"), h("span", { class: "v" }, m.spread == null ? "—" : `${(m.spread * 100).toFixed(1)}¢`)),
        h("div", null, h("span", { class: "k" }, "NO"), h("span", { class: "v" }, m.prob == null ? "—" : pct(1 - m.prob))));
    const head = h("div", { class: "mhero" },
      h("div", { class: "mhero-l" },
        h("div", { class: "row wrap" }, venueChip(m.venue), m.play_money ? playChip() : freshChip(m), h("span", { class: "chip ghost" }, m.category),
          m.mutually_exclusive_group ? h("span", { class: "chip ghost", title: "The venue flags this event's outcomes as mutually exclusive" }, "EXCLUSIVE OUTCOMES") : null),
        h("h1", null, m.title),
        m.event_title && m.event_title !== m.title ? h("div", { class: "mev" }, m.event_title) : null,
        h("div", { class: "mmeta" },
          h("span", { title: dt(m.close_time, { year: "numeric" }) }, "Closes ", h("b", null, until(m.close_time)), m.close_time ? h("span", { class: "dim" }, ` · ${dt(m.close_time, { year: "numeric" })}`) : null),
          h("span", null, "Updated ", h("b", { class: "mono" }, m.fetched_at ? new Date(m.fetched_at * 1000).toLocaleTimeString() : "—")),
          h("span", { class: "mono dim" }, m.venue_id)),
        h("div", { class: "row wrap mact" }, watchBtn,
          h("a", { class: "btn", href: `#/research`, onclick: () => sessionStorage.setItem("resolv:ask", JSON.stringify({ market_id: m.id, title: m.title })) }, "Ask analyst"),
          m.url ? ext(m.url, h("span", { class: "btn ghost" }, `Open on ${m.venue === "polymarket" ? "Polymarket" : m.venue === "kalshi" ? "Kalshi" : "Manifold"} ↗`)) : null)),
      h("div", { class: `mprice ${dir}` },
        h("div", { class: "mp-top" }, h("span", { class: "yes" }, "YES"), h("span", { class: "src", title: "How the probability was derived" }, srcLabel)),
        h("div", { class: "bigprob" }, pct(m.prob)),
        h("div", { class: "mp-move" }, h("span", { class: `chg-pill ${dir}` }, `${dir === "up" ? "▲" : dir === "down" ? "▼" : "•"} ${pts(m.move_24h)}`), h("span", { class: "dim small" }, "pts · 24h")),
        h("div", { class: "pgauge", title: `Probability ${pct(m.prob)}` }, h("i", { style: { width: `${Math.max(0, Math.min(1, m.prob || 0)) * 100}%` } })),
        quoteRow));

    const volCur = m.play_money ? "Ṁ" : m.venue === "kalshi" ? "" : "$";
    const stats = h("div", { class: "stats s6" },
      stat("Vol 24h", compact(m.volume_24h, volCur), m.venue === "kalshi" ? "Kalshi reports contracts" : ""),
      stat("Volume (total)", compact(m.volume, volCur)), stat("Liquidity", compact(m.liquidity, "$")),
      stat("Open interest", compact(m.open_interest)),
      stat("Closes", until(m.close_time), dt(m.close_time, { year: "numeric" })),
      stat("Source", m.venue, `Fetched ${dt(m.fetched_at, { second: "2-digit" })}`));

    // chart
    const chartWrap = h("div", { class: "chart-wrap" }, h("div", { class: "panel-b" }, h("div", { class: "sk", style: { height: "260px" } })));
    const histSrc = h("span", { class: "dim small mono" });
    const rangeStats = h("div", { class: "rstats" });
    let range = "1w";
    const seg = h("div", { class: "seg", role: "group", "aria-label": "Chart range" }, ["1d", "1w", "1m", "3m", "all"].map((r) =>
      h("button", { type: "button", class: r === range ? "on" : "", "aria-pressed": String(r === range), onclick: (e) => { range = r;
        seg.querySelectorAll("button").forEach((b) => { b.classList.toggle("on", b === e.target); b.setAttribute("aria-pressed", String(b === e.target)); }); loadChart(); } }, r.toUpperCase())));
    const markers = (d.news || []).filter((n) => n.published_at).map((n) => ({ t: n.published_at, title: n.title, source: n.source, url: n.url }));
    async function loadChart() {
      chartWrap.classList.add("loading");
      try {
        const hd = await api(`/api/markets/${encodeURIComponent(m.id)}/history?range=${range}`, sig);
        histSrc.textContent = `${hd.points.length} pts · ${hd.source === "venue" ? `${m.venue} history` : "Resolv snapshots"}`;
        const ps = hd.points.map((x) => x.p);
        if (ps.length >= 2) {
          const delta = ps[ps.length - 1] - ps[0];
          rangeStats.replaceChildren(
            h("span", null, h("span", { class: "k" }, `${range.toUpperCase()} change`), h("span", { class: `chg ${dirClass(delta)}` }, `${pts(delta)} pts`)),
            h("span", null, h("span", { class: "k" }, "High"), h("span", { class: "mono" }, pct(Math.max(...ps)))),
            h("span", null, h("span", { class: "k" }, "Low"), h("span", { class: "mono" }, pct(Math.min(...ps)))),
            h("span", null, h("span", { class: "k" }, "Open"), h("span", { class: "mono" }, pct(ps[0]))));
        } else rangeStats.replaceChildren(h("span", { class: "dim small" }, "Not enough history in this range"));
        chart?.destroy();
        chart = probChart(chartWrap, { points: hd.points, markers,
          model: fc ? { p: fc.model_prob, lo: fc.interval?.[0], hi: fc.interval?.[1] } : null,
          onMarker: (mk) => window.open(mk.url, "_blank", "noopener,noreferrer") });
      } catch (e) { if (e.name !== "AbortError") chartWrap.replaceChildren(h("div", { class: "panel-b" }, errorBox(`History unavailable: ${e.message}`))); }
      finally { chartWrap.classList.remove("loading"); }
    }
    const chartPanel = h("section", { class: "panel" },
      h("div", { class: "panel-h" }, h("h2", null, "Probability"), h("div", { class: "right" }, histSrc, seg)),
      h("div", { class: "rstats-wrap" }, rangeStats),
      chartWrap,
      markers.length ? h("div", { class: "panel-f" }, "▲ marks the publication time of linked articles (hover, click to open). Timing overlap is not evidence of cause.") : null);

    // order book
    const bookBody = h("div", { class: "panel-b" }, m.play_money ? empty("No order book", "Manifold uses an automated market maker.") : skeleton(4));
    if (!m.play_money) {
      api(`/api/markets/${encodeURIComponent(m.id)}/book`, sig).then((b) => bookBody.replaceChildren(...orderBook(b)))
        .catch((e) => { if (e.name !== "AbortError") bookBody.replaceChildren(errorBox(e.message)); });
    }

    // model
    const modelBody = h("div", { class: "panel-b col" });
    if (fc) {
      const ci = fc.validation.delta_ci;
      modelBody.append(
        h("div", { class: "row" }, h("span", { class: `chip ${fc.status === "validated" ? "live" : "warn"}` }, fc.status.toUpperCase()),
          h("span", { class: "dim small mono" }, fc.version)),
        h("div", { class: "mcmp" },
          h("div", null, h("div", { class: "k" }, "Model"), h("div", { class: "v model" }, pct(fc.model_prob))),
          h("div", null, h("div", { class: "k" }, "Market"), h("div", { class: "v" }, pct(fc.market_prob))),
          h("div", null, h("div", { class: "k" }, "Divergence"), h("div", { class: `v ${dirClass(fc.divergence, 0.005)}` }, pts(fc.divergence)))),
        fc.interval ? bandBar(fc) : null,
        h("div", { class: "note" }, `${fc.verdict} Held-out Brier: model ${fc.validation.brier_model.toFixed(4)} vs market ${fc.validation.brier_market.toFixed(4)}; 95% CI of the difference [${ci[0].toFixed(4)}, ${ci[1].toFixed(4)}] (n=${fc.validation.n_test}).`),
        h("details", { class: "mdetails" }, h("summary", null, "Inputs & contributions"),
          h("dl", { class: "kv" }, Object.entries(fc.inputs).flatMap(([k, v]) => [h("dt", null, k.replace(/_/g, " ")), h("dd", null, String(v))])),
          h("div", { class: "tiny dim upper", style: { margin: "8px 0 4px" } }, "Largest contributions (log-odds)"),
          contribBars(fc.top_contributions_logodds),
          h("ul", { class: "small dim", style: { margin: "8px 0 0", paddingLeft: "16px" } }, fc.limitations.map((l) => h("li", null, l)))),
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

    // tabs: news / outcomes / related / rules
    const tabs = [
      ["news", `News`, d.news.length, () => h("div", null, newsBody,
        h("div", { class: "panel-f" }, "Matched by entities, text similarity and category. “price since” is the observed change after publication, not an attributed effect."))],
      d.event_markets.length > 1 ? ["outcomes", "Outcomes", d.event_markets.length, () => h("div", { class: "panel-b flush", style: { maxHeight: "420px", overflow: "auto" } },
        marketTable(d.event_markets, { cols: ["title", "prob", "quote", "move", "vol24"], compactRows: true }))] : null,
      d.related.length ? ["related", "Related", d.related.length, () => h("div", null, h("div", { class: "panel-b flush" }, marketTable(d.related, { cols: ["venue", "title", "prob", "move", "close"] })),
        h("div", { class: "panel-f" }, "Related by question wording. Not a statement of correlation."))] : null,
      ["rules", "Rules", null, () => h("div", { class: "panel-b" }, h("div", { class: "rules" }, m.rules || "The venue did not publish rules text for this market."),
        m.resolution_source ? h("div", { class: "small dim", style: { marginTop: "6px" } }, `Sources: ${m.resolution_source}`) : null)],
    ].filter(Boolean);
    let tab = d.news.length ? "news" : d.event_markets.length > 1 ? "outcomes" : d.related.length ? "related" : "news";
    const tabBody = h("div", { role: "tabpanel" });
    const tabBar = h("div", { class: "tabs", role: "tablist" });
    const built = {};
    function paintTabs() {
      tabBar.replaceChildren(...tabs.map(([k, label, n]) => h("button", { type: "button", role: "tab", class: k === tab ? "on" : "", "aria-selected": String(k === tab),
        onclick: () => { tab = k; paintTabs(); } }, label, n != null ? h("span", { class: "n" }, String(n)) : null)));
      const t = tabs.find(([k]) => k === tab);
      built[tab] = built[tab] || t[3]();
      tabBody.replaceChildren(built[tab]);
    }
    paintTabs();
    const tabPanel = h("section", { class: "panel" }, h("div", { class: "panel-h tabs-h" }, tabBar), tabBody);

    const left = h("div", { class: "col", style: { gap: "12px" } }, chartPanel, tabPanel);
    const right = h("div", { class: "col", style: { gap: "12px" } },
      panel("Order book", bookBody), panel("Model estimate", modelBody, { right: h("span", { class: "dim tiny upper" }, "experimental research") }), sizingPanel(m));

    mount(root,
      h("div", { class: "crumbs" }, h("a", { href: "#/markets" }, "← Screener"), " / ", m.category, m.event_title ? [" / ", h("span", null, m.event_title)] : null),
      h("section", { class: "panel mpanel" }, head, stats),
      h("div", { class: "grid g-main" }, left, right));
    loadChart();
  }

  // Depth ladder with cumulative size bars, a best-quote summary and top-of-book imbalance.
  function orderBook(b) {
    const N = 10;
    const bids = b.bids.slice(0, N), asks = b.asks.slice(0, N);
    const cum = (arr) => { let c = 0; return arr.map(([p, s]) => [p, s, (c += s)]); };
    const cb = cum(bids), ca = cum(asks);
    const max = Math.max(1, cb.length ? cb[cb.length - 1][2] : 0, ca.length ? ca[ca.length - 1][2] : 0);
    const bb = bids[0]?.[0], ba = asks[0]?.[0];
    const mid = bb != null && ba != null ? (bb + ba) / 2 : null;
    const row = (cls, [p, s, c]) => h("div", { class: `lv ${cls}` }, h("i", { style: { width: `${(c / max) * 100}%` } }),
      cls === "bid" ? [h("span", { class: "sz" }, compact(s)), h("span", { class: "px" }, pct(p))] : [h("span", { class: "px" }, pct(p)), h("span", { class: "sz" }, compact(s))]);
    const db = bids.reduce((a, x) => a + x[1], 0), da = asks.reduce((a, x) => a + x[1], 0);
    const share = db + da ? db / (db + da) : 0.5;
    return [
      h("div", { class: "bsum" },
        h("div", null, h("span", { class: "k" }, "Best bid"), h("span", { class: "v up" }, pct(bb))),
        h("div", null, h("span", { class: "k" }, "Mid"), h("span", { class: "v" }, pct(mid))),
        h("div", null, h("span", { class: "k" }, "Best ask"), h("span", { class: "v down" }, pct(ba))),
        h("div", null, h("span", { class: "k" }, "Spread"), h("span", { class: "v" }, bb != null && ba != null ? `${((ba - bb) * 100).toFixed(1)}¢` : "—"))),
      h("div", { class: "book" },
        h("div", { class: "side" }, h("div", { class: "bh" }, h("span", null, "Size"), h("span", null, "Bid")), cb.length ? cb.map((x) => row("bid", x)) : h("div", { class: "dim" }, "none")),
        h("div", { class: "side" }, h("div", { class: "bh" }, h("span", null, "Ask"), h("span", null, "Size")), ca.length ? ca.map((x) => row("ask", x)) : h("div", { class: "dim" }, "none"))),
      h("div", { class: "imb", title: "Share of displayed size (top 10 levels) on each side. Displayed size can be cancelled at any time." },
        h("span", { class: "up mono" }, `${Math.round(share * 100)}%`),
        h("div", { class: "imb-bar" }, h("i", { style: { width: `${share * 100}%` } })),
        h("span", { class: "down mono" }, `${Math.round((1 - share) * 100)}%`)),
      h("div", { class: "dim small" }, `Bars show cumulative depth · sizes in ${m0venue(b)} · fetched ${new Date(b.fetched_at * 1000).toLocaleTimeString()}`),
    ];
  }
  const m0venue = (b) => (String(b.market_id).startsWith("kalshi:") ? "contracts" : "shares");

  function bandBar(fc) {
    const [lo, hi] = fc.interval;
    const pad = Math.max(0.02, (hi - lo) * 0.6);
    const a = Math.max(0, Math.min(lo, fc.market_prob) - pad), z = Math.min(1, Math.max(hi, fc.market_prob) + pad);
    const X = (p) => `${((p - a) / Math.max(1e-6, z - a)) * 100}%`;
    return h("div", { class: "band" },
      h("div", { class: "band-track" },
        h("i", { class: "rng", style: { left: X(lo), width: `calc(${X(hi)} - ${X(lo)})` } }),
        h("b", { class: "mk model", style: { left: X(fc.model_prob) }, title: `Model ${pct(fc.model_prob)}` }),
        h("b", { class: "mk mkt", style: { left: X(fc.market_prob) }, title: `Market ${pct(fc.market_prob)}` })),
      h("div", { class: "band-lbl" }, h("span", null, pct(a)), h("span", { class: "mid", title: fc.interval_kind },
        h("i", { class: "sw model" }), "model ", h("i", { class: "sw mkt" }), "market · band ", `${pct(lo)}–${pct(hi)}`), h("span", null, pct(z))));
  }

  function contribBars(list) {
    const max = Math.max(0.01, ...list.map((c) => Math.abs(c.value)));
    return h("div", { class: "contrib" }, list.map((c) => h("div", { class: "cr" },
      h("span", { class: "ellipsis", title: c.feature }, c.feature),
      h("div", { class: "ct" }, h("i", { class: c.value >= 0 ? "pos" : "neg", style: { width: `${(Math.abs(c.value) / max) * 50}%` } })),
      h("span", { class: `mono ${dirClass(c.value, 0.01)}` }, c.value.toFixed(3)))));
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

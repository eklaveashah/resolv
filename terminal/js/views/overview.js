// Overview: what is happening right now across venues, news and catalysts.
import { api, compact, day, empty, errorBox, h, mount, panel, skeleton, ago, dt, venueChip, ext, marketHref, pct } from "../core.js";
import { marketTable, newsItem, linkRow } from "./common.js";

export function render(root, _p, ctx) {
  const kpis = h("div", { class: "kpis" }, Array.from({ length: 6 }, () => h("div", { class: "kpi" }, h("div", { class: "sk", style: { width: "60%" } }))));
  const movers = panel("Biggest 24h moves · one per event", skeleton(), { right: h("a", { class: "btn sm ghost", href: "#/markets" }, "Screener →") });
  const active = panel("Most active · 24h volume, real money, one per event", skeleton());
  const evs = panel("Developing events", skeleton(), { right: h("a", { class: "btn sm ghost", href: "#/events" }, "All events →") });
  const wire = panel("Linked news", skeleton(), { right: h("a", { class: "btn sm ghost", href: "#/news" }, "Wire →") });
  const cats = panel("Upcoming catalysts · 7 days", skeleton(), { right: h("a", { class: "btn sm ghost", href: "#/calendar" }, "Calendar →") });
  const xm = panel("Cross-market flags", skeleton(), { right: h("a", { class: "btn sm ghost", href: "#/cross" }, "Details →") });
  mount(root,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "Overview"),
      h("div", { class: "sub" }, "Live prices from Kalshi, Polymarket and Manifold, linked to news from official and major outlets."))),
    kpis,
    h("div", { class: "grid g-main" },
      h("div", { class: "col", style: { gap: "12px" } }, movers, active, evs),
      h("div", { class: "col", style: { gap: "12px" } }, cats, xm, wire)));

  const ctl = new AbortController();
  const sig = { signal: ctl.signal };
  const body = (p, el) => { p.querySelector(".panel-b, .empty, .err")?.remove(); p.querySelector(".panel-h").after(el); };
  const fail = (p) => (e) => { if (e.name !== "AbortError") body(p, h("div", { class: "panel-b" }, errorBox(e.message))); };

  function paintKpis(hl, news, cross) {
    const live = hl.venues.filter((v) => v.status === "live").length;
    const linked = news ? news.items.filter((n) => n.links && n.links.length).length : null;
    const k = (label, value, sub) => h("div", { class: "kpi" }, h("div", { class: "k" }, label), h("div", { class: "v" }, value), h("div", { class: "s" }, sub));
    kpis.replaceChildren(
      k("Markets tracked", compact(hl.markets), `${live}/${hl.venues.length} venues live`),
      k("Kalshi", compact(hl.venues.find((v) => v.source === "kalshi")?.count), "active markets"),
      k("Polymarket", compact(hl.venues.find((v) => v.source === "polymarket")?.count), "active markets"),
      k("News (72h)", news ? String(news.items.length) : "—", news ? `${linked} linked to markets` : "unavailable"),
      k("Cross-venue pairs", cross ? String(cross.cross_venue.length) : "—", "unverified matches"),
      k("Model", hl.model ? "EXPERIMENTAL" : "NONE", hl.model ? "does not beat market" : "no artifact"));
  }

  Promise.all([api("/api/health", sig), api("/api/news?limit=300", sig).catch(() => null), api("/api/crossmarket", sig).catch(() => null)])
    .then(([hl, nw, cr]) => {
      paintKpis(hl, nw, cr);
      if (nw) {
        const linked = nw.items.filter((n) => n.links.length).slice(0, 7);
        body(wire, linked.length ? h("div", null, linked.map((n) => newsItem(n, { maxLinks: 2 }))) : empty("No linked news yet", "Feeds refresh every 3 minutes."));
      } else body(wire, empty("News service unavailable"));
      if (cr) {
        const rows = [
          ...cr.cross_venue.filter((c) => c.classification !== "consistent").slice(0, 4).map((c) =>
            h("a", { class: "link-row", href: marketHref(c.a.id), style: { gridTemplateColumns: "1fr 110px" } },
              h("span", { class: "ellipsis" }, c.a.title), h("span", { class: "mono r small" }, `${pct(c.a.prob)} vs ${pct(c.b.prob)}`))),
          ...cr.ladders.slice(0, 3).map((l) => h("a", { class: "link-row", href: marketHref(l.lower.id), style: { gridTemplateColumns: "1fr 110px" } },
            h("span", { class: "ellipsis" }, `Ladder: ${l.event_title}`), h("span", { class: "mono r small" }, `${(l.violation * 100).toFixed(1)} pts`))),
        ];
        body(xm, h("div", { class: "panel-b col", style: { gap: "4px" } }, rows.length ? rows : empty("No flags right now"),
          h("div", { class: "dim small" }, "Candidates for review, never risk-free: resolution rules, fees and liquidity must be checked.")));
      }
    }).catch(fail(movers));

  api("/api/markets?sort=move&min_volume_24h=25000&max_spread=0.06&min_days_to_close=1&include_play_money=false&one_per_event=true&limit=12", sig)
    .then((d) => body(movers, h("div", { class: "panel-b flush" }, d.items.length ? marketTable(d.items, { cols: ["venue", "title", "prob", "move", "vol24", "close"] }) :
      empty("No markets moved more than the filters allow")))).catch(fail(movers));
  api("/api/markets?sort=volume_24h&include_play_money=false&one_per_event=true&limit=12", sig)
    .then((d) => body(active, h("div", { class: "panel-b flush" }, marketTable(d.items, { cols: ["venue", "title", "prob", "move", "vol24", "close"] })))).catch(fail(active));
  api("/api/events?limit=6", sig).then((d) => body(evs, d.items.length ? h("div", null, d.items.map((e) =>
    h("div", { class: "news-item" },
      h("div", { class: "row" }, h("a", { class: "h grow", href: `#/e/${encodeURIComponent(e.id)}` }, e.title),
        h("span", { class: "chip ghost", title: "Importance score 0–1" }, `IMP ${e.importance.toFixed(2)}`)),
      h("div", { class: "meta" }, h("span", null, `${e.n_articles} article${e.n_articles > 1 ? "s" : ""} · ${e.sources.length} source${e.sources.length > 1 ? "s" : ""}`),
        h("span", { class: "mono" }, ago(e.last_seen)), ...e.entities.slice(0, 4).map((x) => h("span", { class: "dim" }, `#${x}`))),
      e.markets.length ? h("div", { class: "links" }, e.markets.slice(0, 3).map(linkRow)) : null))) : empty("No events yet"))).catch(fail(evs));
  api("/api/catalysts?days=7&limit=60", sig).then((d) => {
    const rows = d.items.filter((c) => c.t > Date.now() / 1000).slice(0, 12);
    body(cats, rows.length ? h("div", { class: "panel-b flush" }, h("div", { class: "cat-list" }, rows.map((c) => {
      const top = (c.markets || [])[0];
      return h("a", { class: "cat-row", href: c.market_ids[0] ? marketHref(c.market_ids[0]) : (c.url || "#"), title: dt(c.t) },
        h("span", { class: "cat-when mono" }, h("b", null, day(c.t).split(",")[0]), new Date(c.t * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })),
        h("span", { class: "cat-what" }, h("span", { class: "ellipsis" }, c.title),
          top ? h("span", { class: "ellipsis dim small" }, `${(top.outcome || top.title).slice(0, 48)} · ${pct(top.prob)}`) : null),
        c.kind === "official_schedule" ? h("span", { class: "chip accent" }, "FED") : venueChip(c.source));
    }))) : empty("No catalysts in the next 7 days"));
  }).catch(fail(cats));

  const refresh = setInterval(() => { if (document.visibilityState === "visible") render(root, _p, ctx); }, 120000);
  return () => { ctl.abort(); clearInterval(refresh); };
}

// Shared view components.
import { chg, compact, freshChip, h, marketHref, pct, playChip, probBar, until, venueChip, dt, ago, ext, pts, dirClass } from "../core.js";

// Last seen probability per market, so tables can flash cells whose price changed since the last refresh.
const lastProb = new Map();
function flashClass(m) {
  const prev = lastProb.get(m.id);
  lastProb.set(m.id, m.prob);
  if (prev == null || m.prob == null || Math.abs(m.prob - prev) < 0.0005) return "";
  return m.prob > prev ? "flash-up" : "flash-down";
}

// Market table. cols: subset of ["venue","title","prob","bid","ask","spread","move","vol24","liq","close","news","fresh","div"]
export function marketTable(items, { cols = ["venue", "title", "prob", "move", "vol24", "close", "fresh"], sort, onSort, compactRows } = {}) {
  const defs = {
    venue: ["Venue", null, (m) => h("td", null, venueChip(m.venue))],
    title: ["Market", null, (m) => h("td", { class: "title" },
      h("span", { class: "ellipsis", title: m.title }, m.title),
      m.event_title && m.event_title !== m.title && !compactRows ? h("span", { class: "ev ellipsis" }, m.event_title) : null)],
    prob: ["Prob", "prob", (m) => h("td", { class: `r ${flashClass(m)}` }, h("div", { class: "col", style: { gap: "3px", alignItems: "flex-end" } },
      h("span", { class: "prob" }, pct(m.prob)), probBar(m.prob)))],
    bid: ["Bid", null, (m) => h("td", { class: "r num" }, pct(m.bid))],
    ask: ["Ask", null, (m) => h("td", { class: "r num" }, pct(m.ask))],
    spread: ["Spread", "spread", (m) => h("td", { class: "r num" }, m.spread == null ? "—" : `${(m.spread * 100).toFixed(1)}`)],
    move: ["24h", "move", (m) => h("td", { class: "r" }, chg(m.move_24h))],
    vol24: ["Vol 24h", "volume_24h", (m) => h("td", { class: "r num" }, m.play_money ? compact(m.volume_24h, "Ṁ") : compact(m.volume_24h, m.venue === "kalshi" ? "" : "$"))],
    liq: ["Liquidity", "liquidity", (m) => h("td", { class: "r num" }, compact(m.liquidity, "$"))],
    close: ["Closes", "closing", (m) => h("td", { class: "r num", title: dt(m.close_time) }, until(m.close_time))],
    news: ["News", "news", (m) => h("td", { class: "r num" }, m.news_count ? String(m.news_count) : h("span", { class: "dim" }, "—"))],
    div: ["Model Δ", "divergence", (m) => h("td", { class: "r" }, m.divergence == null ? h("span", { class: "dim" }, "—") : chg(m.divergence))],
    fresh: ["Data", null, (m) => h("td", { class: "r" }, m.play_money ? playChip() : freshChip(m))],
  };
  const head = h("tr", null, cols.map((c) => {
    const [label, key] = defs[c];
    const th = h("th", { class: `${["prob", "bid", "ask", "spread", "move", "vol24", "liq", "close", "news", "div", "fresh"].includes(c) ? "r" : ""} ${key && onSort ? "sortable" : ""} ${sort && key === sort.key ? "sorted" : ""}`,
      scope: "col", tabindex: key && onSort ? "0" : null, "aria-sort": sort && key === sort.key ? (sort.desc ? "descending" : "ascending") : null }, label,
      sort && key === sort.key ? (sort.desc ? " ↓" : " ↑") : "");
    if (key && onSort) {
      th.addEventListener("click", () => onSort(key));
      th.addEventListener("keydown", (e) => { if (e.key === "Enter") onSort(key); });
    }
    return th;
  }));
  const body = h("tbody", null, items.map((m) => {
    const tr = h("tr", { class: "click", tabindex: "0", dataset: { id: m.id } }, cols.map((c) => defs[c][2](m)));
    tr.addEventListener("click", (e) => { if (!e.target.closest("a")) location.hash = marketHref(m.id); });
    tr.addEventListener("keydown", (e) => { if (e.key === "Enter") location.hash = marketHref(m.id); });
    return tr;
  }));
  return h("table", { class: "t" }, h("thead", null, head), body);
}

export function newsItem(n, { showLinks = true, maxLinks = 4 } = {}) {
  const dir = n.direction && n.direction.hint !== "unclear"
    ? h("span", { class: `chip ${n.direction.hint === "cue_positive" ? "info" : "warn"}`, title: `${n.direction.method}. Cues: ${(n.direction.cues || []).join(", ")}` },
      n.direction.hint === "cue_positive" ? "+ CUE" : "− CUE") : null;
  const om = n.observed_move;
  return h("article", { class: "news-item" },
    h("div", { class: "h" }, ext(n.url, n.title)),
    h("div", { class: "meta" },
      h("span", { class: n.kind === "official" ? "chip accent" : "chip ghost" }, n.kind === "official" ? "OFFICIAL" : n.source.toUpperCase().slice(0, 22)),
      n.kind === "official" ? h("span", null, n.source) : null,
      h("span", { class: "mono", title: dt(n.published_at) }, ago(n.published_at)),
      ...(n.entities || []).slice(0, 4).map((e) => h("span", { class: "dim" }, `#${e}`)),
      dir,
      n.relevance != null ? h("span", { class: "score", title: (n.reasons || []).join(" · ") }, `relevance ${n.relevance.toFixed(2)}`) : null,
      om ? h("span", { class: `chg ${dirClass(om.delta)}`, title: `${om.label}: ${pct(om.before)} → ${pct(om.after)}` }, `price since: ${pts(om.delta)}`) : null),
    n.summary ? h("div", { class: "sum" }, n.summary) : null,
    showLinks && n.links && n.links.length ? h("div", { class: "links" }, n.links.slice(0, maxLinks).map(linkRow)) : null);
}

export function linkRow(l) {
  return h("a", { class: "link-row", href: marketHref(l.market_id), title: (l.reasons || []).join(" · ") },
    venueChip(l.venue), h("span", { class: "ellipsis" }, l.title), h("span", { class: "prob r" }, pct(l.prob)),
    h("span", { class: "r hide-m" }, chg(l.move_24h)), h("span", { class: "score r hide-m" }, l.score.toFixed(2)));
}

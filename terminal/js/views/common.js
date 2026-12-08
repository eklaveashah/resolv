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

// Probability cell: value, a 0–100 track filled to the price, and the bid–ask range bracketed on it.
export function probCell(m) {
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const track = h("div", { class: "pbar" }, h("i", { style: { width: `${clamp(m.prob || 0) * 100}%` } }));
  if (m.bid != null && m.ask != null && m.ask > m.bid) {
    track.append(h("b", { style: { left: `${clamp(m.bid) * 100}%`, width: `${Math.max(0.6, (clamp(m.ask) - clamp(m.bid)) * 100)}%` } }));
  }
  return h("div", { class: "pcell", title: m.bid != null || m.ask != null ? `bid ${pct(m.bid)} · ask ${pct(m.ask)}` : null },
    h("span", { class: "prob" }, pct(m.prob)), track);
}

// Market table. cols: subset of ["watch","venue","title","prob","quote","bid","ask","spread","move","vol24","liq","close","news","fresh","div"]
// watch: { has(id) -> bool, toggle(m, button) } adds a star column. heat: shade the 24h volume cell relative to the page.
export function marketTable(items, { cols = ["venue", "title", "prob", "move", "vol24", "close", "fresh"], sort, onSort, compactRows, watch, heat } = {}) {
  const maxVol = heat ? Math.max(1, ...items.map((m) => m.volume_24h || 0)) : 0;
  const volCur = (m) => (m.play_money ? "Ṁ" : m.venue === "kalshi" ? "" : "$");
  const defs = {
    watch: ["", null, (m) => {
      const on = watch.has(m.id);
      const b = h("button", { class: `star ${on ? "on" : ""}`, type: "button", title: on ? "Remove from watchlist (w)" : "Add to watchlist (w)",
        "aria-label": on ? "Remove from watchlist" : "Add to watchlist", "aria-pressed": String(on) }, on ? "★" : "☆");
      b.addEventListener("click", (e) => { e.stopPropagation(); watch.toggle(m, b); });
      return h("td", { class: "c w-star" }, b);
    }],
    venue: ["Venue", null, (m) => h("td", null, venueChip(m.venue))],
    title: ["Market", null, (m) => h("td", { class: "title" },
      h("span", { class: "ellipsis", title: m.title }, m.title),
      m.event_title && m.event_title !== m.title && !compactRows ? h("span", { class: "ev ellipsis" }, m.event_title) : null)],
    prob: ["Prob", "prob", (m) => h("td", { class: `r ${flashClass(m)}` }, probCell(m))],
    quote: ["Bid · Ask", null, (m) => h("td", { class: "r num quote" }, m.bid == null && m.ask == null ? h("span", { class: "dim" }, "—") :
      [h("span", { class: "q-bid" }, pct(m.bid)), h("span", { class: "dim" }, " · "), h("span", { class: "q-ask" }, pct(m.ask))])],
    bid: ["Bid", null, (m) => h("td", { class: "r num" }, pct(m.bid))],
    ask: ["Ask", null, (m) => h("td", { class: "r num" }, pct(m.ask))],
    spread: ["Spread ¢", "spread", (m) => h("td", { class: `r num ${m.spread != null && m.spread > 0.05 ? "wide" : ""}`, title: m.spread != null && m.spread > 0.05 ? "Wide spread: the price is less reliable" : null },
      m.spread == null ? "—" : `${(m.spread * 100).toFixed(1)}`)],
    move: ["24h", "move", (m) => h("td", { class: "r" }, chg(m.move_24h))],
    vol24: ["Vol 24h", "volume_24h", (m) => {
      const td = h("td", { class: "r num" }, compact(m.volume_24h, volCur(m)));
      if (heat && m.volume_24h) { td.classList.add("heat"); td.style.backgroundSize = `${Math.max(2, (m.volume_24h / maxVol) * 100)}% 2px`; }
      return td;
    }],
    liq: ["Liquidity", "liquidity", (m) => h("td", { class: "r num" }, compact(m.liquidity, "$"))],
    close: ["Closes", "closing", (m) => h("td", { class: "r num", title: dt(m.close_time) }, until(m.close_time))],
    news: ["News", "news", (m) => h("td", { class: "r num" }, m.news_count ? h("span", { class: "newsn" }, String(m.news_count)) : h("span", { class: "dim" }, "—"))],
    div: ["Model Δ", "divergence", (m) => h("td", { class: "r" }, m.divergence == null ? h("span", { class: "dim" }, "—") : chg(m.divergence))],
    fresh: ["Data", null, (m) => h("td", { class: "r" }, m.play_money ? playChip() : freshChip(m))],
  };
  const right = ["prob", "quote", "bid", "ask", "spread", "move", "vol24", "liq", "close", "news", "div", "fresh"];
  const head = h("tr", null, cols.map((c) => {
    const [label, key] = defs[c];
    const th = h("th", { class: `${right.includes(c) ? "r" : ""} ${c === "watch" ? "w-star" : ""} ${key && onSort ? "sortable" : ""} ${sort && key === sort.key ? "sorted" : ""}`,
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
    tr.addEventListener("click", (e) => { if (!e.target.closest("a,button")) location.hash = marketHref(m.id); });
    tr.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === tr) location.hash = marketHref(m.id); });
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

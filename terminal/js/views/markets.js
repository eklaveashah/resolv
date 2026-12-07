// Screener: filter, sort and save views over every loaded market.
import { api, empty, errorBox, h, mount, qs, skeleton, store, toast, compact } from "../core.js";
import { marketTable } from "./common.js";

const DEFAULT = { q: "", venue: [], category: "", min_prob: 0, max_prob: 100, min_volume_24h: "", max_spread: "", min_move: "",
  closes_within_days: "", min_days_to_close: "", include_play_money: true, has_news: false, sort: "volume_24h", desc: true };
const PRESETS = {
  "Most active": { sort: "volume_24h", include_play_money: false },
  "Biggest movers": { sort: "move", min_volume_24h: 10000, max_spread: 6, include_play_money: false, min_days_to_close: 1 },
  "Closing this week": { sort: "volume_24h", closes_within_days: 7, include_play_money: false },
  "Tight & liquid": { sort: "liquidity", max_spread: 2, min_volume_24h: 50000, include_play_money: false },
  "In the news": { sort: "news", has_news: true },
  "Coin flips": { sort: "volume_24h", min_prob: 40, max_prob: 60, min_volume_24h: 10000, include_play_money: false },
};

export function render(root) {
  let f = { ...DEFAULT, ...store.get("screener", {}) };
  let page = 0;
  const LIMIT = 50;
  let ctl = null;

  const out = h("div", { class: "panel-b flush" }, skeleton(10));
  const count = h("span", { class: "dim small mono" });
  const pager = h("div", { class: "row" });
  const presetSel = h("div", { class: "row wrap" }, Object.keys(PRESETS).map((name) =>
    h("button", { class: "btn sm", type: "button", onclick: () => { f = { ...DEFAULT, ...PRESETS[name] }; page = 0; paintFilters(); load(); } }, name)));
  const saved = store.get("screener-saved", {});
  const savedSel = h("select", { class: "inp", "aria-label": "Saved filters", onchange: (e) => {
    const v = saved[e.target.value]; if (v) { f = { ...DEFAULT, ...v }; page = 0; paintFilters(); load(); } } });
  const paintSaved = () => savedSel.replaceChildren(h("option", { value: "" }, "Saved filters…"), ...Object.keys(saved).map((k) => h("option", { value: k }, k)));
  paintSaved();

  const filters = h("div", { class: "filters" });
  function inp(key, attrs) {
    const el = h("input", { class: "inp", value: f[key] ?? "", ...attrs });
    el.addEventListener("change", () => { f[key] = el.type === "number" ? (el.value === "" ? "" : Number(el.value)) : el.value; page = 0; load(); });
    return el;
  }
  function paintFilters() {
    const venues = ["kalshi", "polymarket", "manifold"];
    const catSel = h("select", { class: "inp", onchange: (e) => { f.category = e.target.value; page = 0; load(); } }, h("option", { value: "" }, "All categories"));
    api("/api/categories").then((d) => d.categories.forEach((c) => catSel.append(h("option", { value: c.name, selected: c.name === f.category }, `${c.name} (${compact(c.count)})`)))).catch(() => {});
    const search = inp("q", { type: "search", placeholder: "Search titles…", style: { width: "220px" }, "aria-label": "Search titles" });
    search.addEventListener("keydown", (e) => { if (e.key === "Enter") { f.q = search.value; page = 0; load(); } });
    filters.replaceChildren(
      h("label", { class: "f" }, "Search", search),
      h("label", { class: "f" }, "Venue", h("div", { class: "seg" }, venues.map((v) => h("button", { type: "button", class: f.venue.includes(v) ? "on" : "",
        "aria-pressed": f.venue.includes(v) ? "true" : "false", onclick: () => { f.venue = f.venue.includes(v) ? f.venue.filter((x) => x !== v) : [...f.venue, v]; page = 0; paintFilters(); load(); } },
        v === "polymarket" ? "POLY" : v.toUpperCase())))),
      h("label", { class: "f" }, "Category", catSel),
      h("label", { class: "f" }, "Prob % min–max", h("div", { class: "row" }, inp("min_prob", { type: "number", min: 0, max: 100, style: { width: "60px" } }),
        inp("max_prob", { type: "number", min: 0, max: 100, style: { width: "60px" } }))),
      h("label", { class: "f" }, "Min 24h vol", inp("min_volume_24h", { type: "number", min: 0, step: 1000, style: { width: "100px" } })),
      h("label", { class: "f" }, "Max spread ¢", inp("max_spread", { type: "number", min: 0, max: 100, step: 0.5, style: { width: "70px" } })),
      h("label", { class: "f" }, "Min |24h move| pts", inp("min_move", { type: "number", min: 0, max: 100, step: 0.5, style: { width: "80px" } })),
      h("label", { class: "f" }, "Closes within (d)", inp("closes_within_days", { type: "number", min: 0, step: 1, style: { width: "80px" } })),
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: f.include_play_money, onchange: (e) => { f.include_play_money = e.target.checked; page = 0; load(); } }), "Include play money"),
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: f.has_news, onchange: (e) => { f.has_news = e.target.checked; page = 0; load(); } }), "Has linked news"),
      h("div", { class: "row", style: { marginLeft: "auto" } }, savedSel,
        h("button", { class: "btn", type: "button", onclick: () => {
          const name = prompt("Name this filter");
          if (name) { saved[name.slice(0, 40)] = { ...f }; store.set("screener-saved", saved); paintSaved(); toast("Filter saved"); } } }, "Save filter"),
        h("button", { class: "btn ghost", type: "button", onclick: () => { f = { ...DEFAULT }; page = 0; paintFilters(); load(); } }, "Reset")));
  }

  async function load() {
    store.set("screener", f);
    ctl?.abort(); ctl = new AbortController();
    const params = {
      q: f.q, venue: f.venue, category: f.category || null,
      min_prob: (Number(f.min_prob) || 0) / 100, max_prob: (f.max_prob === "" ? 100 : Number(f.max_prob)) / 100,
      min_volume_24h: f.min_volume_24h || null, max_spread: f.max_spread === "" ? null : Number(f.max_spread) / 100,
      min_move: f.min_move === "" ? null : Number(f.min_move) / 100, closes_within_days: f.closes_within_days || null, min_days_to_close: f.min_days_to_close || null,
      include_play_money: f.include_play_money ? "true" : "false", has_news: f.has_news ? "true" : null,
      sort: f.sort, desc: f.desc ? "true" : "false", limit: LIMIT, offset: page * LIMIT,
    };
    try {
      const d = await api(`/api/markets${qs(params)}`, { signal: ctl.signal });
      count.textContent = `${d.total.toLocaleString()} markets · as of ${new Date(d.as_of * 1000).toLocaleTimeString()}`;
      out.replaceChildren(d.items.length ? marketTable(d.items, {
        cols: ["venue", "title", "prob", "bid", "ask", "spread", "move", "vol24", "liq", "close", "news", "fresh"],
        sort: { key: f.sort, desc: f.desc },
        onSort: (key) => { if (f.sort === key) f.desc = !f.desc; else { f.sort = key; f.desc = key !== "closing"; } page = 0; load(); },
      }) : empty("No markets match these filters", "Loosen a filter or reset."));
      const pages = Math.ceil(d.total / LIMIT);
      pager.replaceChildren(
        h("button", { class: "btn sm", type: "button", disabled: page === 0, onclick: () => { page--; load(); } }, "← Prev"),
        h("span", { class: "dim mono small" }, `${page + 1} / ${Math.max(1, pages)}`),
        h("button", { class: "btn sm", type: "button", disabled: page + 1 >= pages, onclick: () => { page++; load(); } }, "Next →"));
    } catch (e) {
      if (e.name !== "AbortError") out.replaceChildren(h("div", { class: "panel-b" }, errorBox(e.message)));
    }
  }

  paintFilters();
  mount(root,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "Screener"),
      h("div", { class: "sub" }, "Every active market across venues. Probability is the bid/ask midpoint when the spread is ≤10¢, otherwise a last trade inside the quote."))),
    h("div", { class: "row wrap", style: { marginBottom: "10px" } }, h("span", { class: "dim small upper" }, "Presets"), presetSel),
    h("section", { class: "panel" }, filters, h("div", { class: "panel-h" }, count, h("div", { class: "right" }, pager)), out));
  load();
  const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, 60000);
  return () => { clearInterval(t); ctl?.abort(); };
}

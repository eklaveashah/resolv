// Screener: filter, sort and save views over every loaded market.
import { api, empty, errorBox, h, mount, qs, skeleton, store, toast, compact, marketHref } from "../core.js";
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
const SORTS = [["volume_24h", "24h volume"], ["liquidity", "Liquidity"], ["move", "24h move"], ["prob", "Probability"], ["spread", "Spread"],
  ["closing", "Closing soonest"], ["news", "Linked news"]];
const VENUES = [["kalshi", "KALSHI"], ["polymarket", "POLY"], ["manifold", "MANIFOLD"]];
// Numeric filters shown as removable chips: key -> label(value).
const CHIP = {
  min_volume_24h: (v) => `vol ≥ ${compact(v)}`, max_spread: (v) => `spread ≤ ${v}¢`, min_move: (v) => `|move| ≥ ${v} pts`,
  closes_within_days: (v) => `closes ≤ ${v}d`, min_days_to_close: (v) => `≥ ${v}d to close`,
};
const LIMIT = 50;

export function render(root) {
  let f = { ...DEFAULT, ...store.get("screener", {}) };
  let page = 0, total = 0, items = [];
  let ctl = null;
  let drawerOpen = store.get("screener-drawer", false);
  let cursor = -1;
  const watched = new Set();
  api("/api/watchlist").then((d) => { d.items.forEach((w) => watched.add(w.market_id)); paintTable(); }).catch(() => {});

  const out = h("div", { class: "panel-b flush scr-table" }, skeleton(10));
  const count = h("div", { class: "scr-count" });
  const chips = h("div", { class: "scr-chips" });
  const pagerTop = h("div", { class: "row" });
  const pagerBot = h("div", { class: "row" });
  const presets = h("div", { class: "scr-presets", role: "group", "aria-label": "Presets" });
  const drawer = h("div", { class: "scr-drawer" });
  const filterBtn = h("button", { class: "btn", type: "button", "aria-expanded": String(drawerOpen), onclick: () => {
    drawerOpen = !drawerOpen; store.set("screener-drawer", drawerOpen); paintBar(); } });
  const bar = h("div", { class: "scr-bar" });

  const saved = store.get("screener-saved", {});
  const savedSel = h("select", { class: "inp", "aria-label": "Saved filters", onchange: (e) => {
    const v = saved[e.target.value]; if (v) apply({ ...DEFAULT, ...v }); e.target.value = ""; } });
  const paintSaved = () => savedSel.replaceChildren(h("option", { value: "" }, Object.keys(saved).length ? "Saved views…" : "No saved views"),
    ...Object.keys(saved).map((k) => h("option", { value: k }, k)));
  paintSaved();

  function apply(next) { f = next; page = 0; paintBar(); load(); }
  function set(key, value) { f = { ...f, [key]: value }; page = 0; paintBar(); load(); }
  const isPreset = (name) => {
    const want = { ...DEFAULT, ...PRESETS[name] };
    return Object.keys(DEFAULT).every((k) => k === "q" || k === "desc" || JSON.stringify(want[k]) === JSON.stringify(f[k]));
  };
  const advancedCount = () => Object.keys(CHIP).filter((k) => f[k] !== "" && f[k] != null).length +
    (Number(f.min_prob) > 0 || (f.max_prob !== "" && Number(f.max_prob) < 100) ? 1 : 0) + (f.has_news ? 1 : 0) + (!f.include_play_money ? 1 : 0);

  function num(key, attrs) {
    const el = h("input", { class: "inp", type: "number", value: f[key] ?? "", ...attrs });
    el.addEventListener("change", () => set(key, el.value === "" ? "" : Number(el.value)));
    return el;
  }
  function quick(key, values, fmt) {
    return h("div", { class: "quick" }, values.map((v) => h("button", { type: "button", class: f[key] === v ? "on" : "",
      onclick: () => set(key, f[key] === v ? "" : v) }, fmt(v))));
  }

  function paintBar() {
    const n = advancedCount();
    filterBtn.replaceChildren(h("span", { class: "fico", "aria-hidden": "true" }), "Filters", ...(n ? [h("span", { class: "nbadge" }, String(n))] : []));
    filterBtn.classList.toggle("on", drawerOpen);
    filterBtn.setAttribute("aria-expanded", String(drawerOpen));

    const search = h("input", { class: "inp", type: "search", value: f.q, placeholder: "Search 50,000+ market titles…", "aria-label": "Search titles" });
    let tmr;
    search.addEventListener("input", () => { clearTimeout(tmr); tmr = setTimeout(() => { f.q = search.value.trim(); page = 0; paintChips(); load(); }, 300); });
    search.addEventListener("keydown", (e) => { if (e.key === "Enter") { clearTimeout(tmr); f.q = search.value.trim(); page = 0; paintChips(); load(); } });

    const catSel = h("select", { class: "inp", "aria-label": "Category", onchange: (e) => set("category", e.target.value) }, h("option", { value: "" }, "All categories"));
    api("/api/categories").then((d) => d.categories.forEach((c) => catSel.append(h("option", { value: c.name, selected: c.name === f.category }, `${c.name} · ${compact(c.count)}`)))).catch(() => {});
    if (f.category) catSel.append(h("option", { value: f.category, selected: true }, f.category));

    const sortSel = h("select", { class: "inp", "aria-label": "Sort by", onchange: (e) => { f.sort = e.target.value; f.desc = f.sort !== "closing"; page = 0; paintChips(); load(); } },
      SORTS.map(([k, l]) => h("option", { value: k, selected: k === f.sort }, `Sort: ${l}`)));
    const dirBtn = h("button", { class: "btn sq", type: "button", title: f.desc ? "Descending" : "Ascending", "aria-label": "Toggle sort direction",
      onclick: () => set("desc", !f.desc) }, f.desc ? "↓" : "↑");

    const prev = bar.querySelector("input[type=search]");
    const hadFocus = prev && document.activeElement === prev;
    bar.replaceChildren(
      h("div", { class: "scr-search" }, h("span", { class: "sico", "aria-hidden": "true" }), search),
      h("div", { class: "seg", role: "group", "aria-label": "Venues" }, VENUES.map(([v, label]) => h("button", { type: "button", class: f.venue.includes(v) ? "on" : "",
        "aria-pressed": String(f.venue.includes(v)), onclick: () => set("venue", f.venue.includes(v) ? f.venue.filter((x) => x !== v) : [...f.venue, v]) }, label))),
      catSel,
      h("div", { class: "row", style: { gap: "4px" } }, sortSel, dirBtn),
      filterBtn,
      h("div", { class: "row scr-views" }, savedSel,
        h("button", { class: "btn ghost", type: "button", title: "Save the current filters as a named view", onclick: () => {
          const name = prompt("Name this view");
          if (name) { saved[name.slice(0, 40)] = { ...f }; store.set("screener-saved", saved); paintSaved(); toast("View saved"); } } }, "Save view")));
    if (hadFocus) { search.focus(); search.setSelectionRange(search.value.length, search.value.length); }

    drawer.hidden = !drawerOpen;
    if (drawerOpen) {
      drawer.replaceChildren(
        h("div", { class: "fld" }, h("div", { class: "lbl" }, "Probability %"),
          h("div", { class: "row" }, num("min_prob", { min: 0, max: 100, "aria-label": "Minimum probability %", style: { width: "64px" } }), h("span", { class: "dim" }, "to"),
            num("max_prob", { min: 0, max: 100, "aria-label": "Maximum probability %", style: { width: "64px" } })),
          h("div", { class: "quick" }, [["Longshots", 0, 15], ["Toss-ups", 40, 60], ["Favourites", 85, 100]].map(([l, a, b]) =>
            h("button", { type: "button", class: Number(f.min_prob) === a && Number(f.max_prob) === b ? "on" : "",
              onclick: () => apply({ ...f, ...(Number(f.min_prob) === a && Number(f.max_prob) === b ? { min_prob: 0, max_prob: 100 } : { min_prob: a, max_prob: b }) }) }, l)))),
        h("div", { class: "fld" }, h("div", { class: "lbl" }, "Min 24h volume"), num("min_volume_24h", { min: 0, step: 1000, style: { width: "110px" }, "aria-label": "Minimum 24h volume" }),
          quick("min_volume_24h", [1000, 10000, 100000, 1000000], (v) => compact(v))),
        h("div", { class: "fld" }, h("div", { class: "lbl" }, "Max spread ¢"), num("max_spread", { min: 0, max: 100, step: 0.5, style: { width: "80px" }, "aria-label": "Maximum spread in cents" }),
          quick("max_spread", [1, 2, 5], (v) => `${v}¢`)),
        h("div", { class: "fld" }, h("div", { class: "lbl" }, "Min |24h move| pts"), num("min_move", { min: 0, max: 100, step: 0.5, style: { width: "80px" }, "aria-label": "Minimum absolute 24h move" }),
          quick("min_move", [1, 3, 10], (v) => `${v}`)),
        h("div", { class: "fld" }, h("div", { class: "lbl" }, "Closes within (days)"), num("closes_within_days", { min: 0, step: 1, style: { width: "80px" }, "aria-label": "Closes within days" }),
          quick("closes_within_days", [1, 7, 30], (v) => `${v}d`)),
        h("div", { class: "fld" }, h("div", { class: "lbl" }, "Include"),
          h("label", { class: "check" }, h("input", { type: "checkbox", checked: f.include_play_money, onchange: (e) => set("include_play_money", e.target.checked) }), "Play-money markets"),
          h("label", { class: "check" }, h("input", { type: "checkbox", checked: f.has_news, onchange: (e) => set("has_news", e.target.checked) }), "Only with linked news")),
        h("div", { class: "fld end" }, h("button", { class: "btn ghost", type: "button", onclick: () => apply({ ...DEFAULT, q: f.q, venue: f.venue, category: f.category, sort: f.sort, desc: f.desc }) }, "Clear filters")));
    }

    presets.replaceChildren(h("span", { class: "lbl" }, "Presets"), ...Object.keys(PRESETS).map((name) =>
      h("button", { type: "button", class: `pill ${isPreset(name) ? "on" : ""}`, "aria-pressed": String(isPreset(name)),
        onclick: () => apply(isPreset(name) ? { ...DEFAULT } : { ...DEFAULT, ...PRESETS[name] }) }, name)));
    paintChips();
  }

  function paintChips() {
    const list = [];
    const chip = (label, clear) => h("span", { class: "fchip" }, label, h("button", { type: "button", "aria-label": `Remove filter ${label}`, onclick: clear }, "×"));
    if (f.q) list.push(chip(`“${f.q}”`, () => set("q", "")));
    f.venue.forEach((v) => list.push(chip(v === "polymarket" ? "Polymarket" : v[0].toUpperCase() + v.slice(1), () => set("venue", f.venue.filter((x) => x !== v)))));
    if (f.category) list.push(chip(f.category, () => set("category", "")));
    if (Number(f.min_prob) > 0 || (f.max_prob !== "" && Number(f.max_prob) < 100)) list.push(chip(`prob ${Number(f.min_prob) || 0}–${f.max_prob === "" ? 100 : f.max_prob}%`, () => apply({ ...f, min_prob: 0, max_prob: 100 })));
    for (const [k, fmt] of Object.entries(CHIP)) if (f[k] !== "" && f[k] != null) list.push(chip(fmt(f[k]), () => set(k, "")));
    if (f.has_news) list.push(chip("has news", () => set("has_news", false)));
    if (!f.include_play_money) list.push(chip("real money only", () => set("include_play_money", true)));
    if (list.length > 1) list.push(h("button", { class: "linkbtn", type: "button", onclick: () => apply({ ...DEFAULT }) }, "Reset all"));
    chips.replaceChildren(...list);
  }

  function paintPager(el) {
    const pages = Math.max(1, Math.ceil(total / LIMIT));
    el.replaceChildren(
      h("button", { class: "btn sm", type: "button", disabled: page === 0, "aria-label": "Previous page", onclick: () => { page--; load("page"); } }, "←"),
      h("span", { class: "dim mono small" }, `${(page + 1).toLocaleString()} / ${pages.toLocaleString()}`),
      h("button", { class: "btn sm", type: "button", disabled: page + 1 >= pages, "aria-label": "Next page", onclick: () => { page++; load("page"); } }, "→"));
  }

  function paintTable() {
    if (!items.length) { out.replaceChildren(empty("No markets match these filters", h("button", { class: "linkbtn", type: "button", onclick: () => apply({ ...DEFAULT }) }, "Reset filters"))); return; }
    out.replaceChildren(marketTable(items, {
      cols: ["watch", "venue", "title", "prob", "quote", "spread", "move", "vol24", "liq", "close", "news", "fresh"],
      sort: { key: f.sort, desc: f.desc }, heat: true,
      onSort: (key) => { if (f.sort === key) f.desc = !f.desc; else { f.sort = key; f.desc = key !== "closing"; } page = 0; paintBar(); load(); },
      watch: { has: (id) => watched.has(id), toggle: toggleWatch },
    }));
    if (cursor >= 0) highlight(cursor, false);
    else rows().forEach((r) => r.classList.remove("sel"));
  }

  async function toggleWatch(m, btn) {
    const on = watched.has(m.id);
    try {
      if (on) await api(`/api/watchlist/${encodeURIComponent(m.id)}`, { method: "DELETE" });
      else await api("/api/watchlist", { method: "POST", body: { market_id: m.id } });
      on ? watched.delete(m.id) : watched.add(m.id);
      if (btn) { btn.textContent = on ? "☆" : "★"; btn.classList.toggle("on", !on); btn.setAttribute("aria-pressed", String(!on)); }
      toast(on ? "Removed from watchlist" : "Added to watchlist");
    } catch (e) { toast(e.message); }
  }

  function rows() { return [...out.querySelectorAll("tbody tr")]; }
  function highlight(i, scroll = true) {
    const rs = rows();
    if (!rs.length) return;
    cursor = Math.max(0, Math.min(rs.length - 1, i));
    rs.forEach((r, j) => r.classList.toggle("sel", j === cursor));
    if (scroll) { rs[cursor].focus({ preventScroll: true }); rs[cursor].scrollIntoView({ block: "nearest" }); }
  }
  let lastKey = "";
  function onKey(e) {
    const tag = (e.target.tagName || "").toLowerCase();
    const prevKey = lastKey; lastKey = e.key;
    if (tag === "input" || tag === "select" || tag === "textarea" || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector(".overlay.open")) return;
    if (prevKey === "g") return;  // leave g-chords to the global navigator
    if (e.key === "j" || e.key === "ArrowDown" && e.target === document.body) { e.preventDefault(); highlight(cursor + 1); }
    else if (e.key === "k" || e.key === "ArrowUp" && e.target === document.body) { e.preventDefault(); highlight(cursor - 1); }
    else if (e.key === "Enter" && cursor >= 0 && items[cursor] && e.target === document.body) location.hash = marketHref(items[cursor].id);
    else if (e.key === "w" && cursor >= 0 && items[cursor]) toggleWatch(items[cursor], rows()[cursor]?.querySelector(".star"));
    else if (e.key === "f") { e.preventDefault(); bar.querySelector("input[type=search]")?.focus(); }
    else if (e.key === "]" ) { if ((page + 1) * LIMIT < total) { page++; load("page"); } }
    else if (e.key === "[" ) { if (page > 0) { page--; load("page"); } }
  }
  document.addEventListener("keydown", onKey);

  async function load(mode = "new") {
    store.set("screener", f);
    ctl?.abort(); ctl = new AbortController();
    if (mode === "new") cursor = -1; else if (mode === "page") cursor = cursor >= 0 ? 0 : -1;
    out.classList.add("loading");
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
      total = d.total; items = d.items;
      const from = total ? page * LIMIT + 1 : 0, to = Math.min(total, (page + 1) * LIMIT);
      count.replaceChildren(h("b", null, total.toLocaleString()), h("span", null, total === 1 ? " market" : " markets"),
        h("span", { class: "dim mono small" }, total ? `  ·  ${from.toLocaleString()}–${to.toLocaleString()}` : ""),
        h("span", { class: "dim mono small" }, `  ·  as of ${new Date(d.as_of * 1000).toLocaleTimeString()}`));
      paintTable();
      paintPager(pagerTop); paintPager(pagerBot);
      if (mode === "page") out.closest(".panel").scrollIntoView({ block: "start", behavior: "smooth" });
    } catch (e) {
      if (e.name !== "AbortError") out.replaceChildren(h("div", { class: "panel-b" }, errorBox(e.message)));
    } finally { out.classList.remove("loading"); }
  }

  paintBar();
  mount(root,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "Screener"),
      h("div", { class: "sub" }, "Every active market across venues. Probability is the bid/ask midpoint when the spread is ≤10¢, otherwise a last trade inside the quote."))),
    h("section", { class: "panel scr-controls" }, bar, drawer, presets),
    h("section", { class: "panel" },
      h("div", { class: "panel-h scr-head" }, count, chips, h("div", { class: "right" }, pagerTop)),
      out,
      h("div", { class: "panel-f scr-foot" },
        h("span", { class: "keys" }, h("kbd", null, "j"), h("kbd", null, "k"), " move  ", h("kbd", null, "↵"), " open  ", h("kbd", null, "w"), " watch  ",
          h("kbd", null, "f"), " search  ", h("kbd", null, "["), h("kbd", null, "]"), " page"),
        h("span", { class: "dim" }, "Shaded volume is relative to this page. Kalshi volume is in contracts."),
        h("div", { class: "right" }, pagerBot))));
  load();
  const t = setInterval(() => { if (document.visibilityState === "visible") load("refresh"); }, 60000);
  return () => { clearInterval(t); ctl?.abort(); document.removeEventListener("keydown", onKey); };
}

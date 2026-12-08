// News wire: every ingested article grouped by time, filterable, with the markets each is linked to.
import { api, empty, errorBox, ext, h, mount, qs, skeleton, store, ago, dt, pct, pts, dirClass, venueChip, marketHref, compact } from "../core.js";

const TOPICS = ["Economics", "Politics", "Geopolitics", "Crypto", "Finance", "Tech & AI", "Sports", "Climate & Weather", "Culture"];
const SRC_KINDS = [["", "All"], ["official", "Official"], ["outlet", "Outlets"]];

// Stable monogram colour per source.
function hue(s) { let x = 0; for (const c of s) x = (x * 31 + c.charCodeAt(0)) % 360; return x; }
function monogram(source, kind) {
  const letters = source.replace(/^The /, "").split(/\s+/).filter((w) => /^[A-Z0-9]/.test(w)).slice(0, 2).map((w) => w[0]).join("") || source[0];
  const el = h("span", { class: `nw-mono ${kind === "official" ? "off" : ""}`, "aria-hidden": "true" }, letters.toUpperCase());
  if (kind !== "official") el.style.setProperty("--h", String(hue(source)));
  return el;
}
function bucket(t, now) {
  const age = now - t;
  if (age < 3600) return "Last hour";
  const d = new Date(t * 1000), today = new Date(now * 1000);
  if (d.toDateString() === today.toDateString()) return "Earlier today";
  const y = new Date(today); y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return "Older";
}

export function render(root) {
  const f = { q: "", topic: "", linked_only: true, source: "", feed: "", ...store.get("news-f", {}) };
  let view = store.get("news-view", "cards");
  let items = [], sources = [], seen = new Set(), pendingNew = [], highlight = new Set();
  let ctl = null;

  const list = h("div", { class: "nw-list" }, skeleton(10));
  const newPill = h("button", { class: "nw-newpill", type: "button", hidden: true, onclick: () => { highlight = new Set(pendingNew); pendingNew = []; newPill.hidden = true; paint(); list.scrollIntoView({ behavior: "smooth", block: "start" }); } });
  const stats = h("div", { class: "nw-stats" });
  const topicBar = h("div", { class: "nw-topics", role: "group", "aria-label": "Topics" });
  const rail = h("div", { class: "nw-rail col" });
  const save = () => store.set("news-f", { topic: f.topic, linked_only: f.linked_only, source: f.source });

  // ---- toolbar ---------------------------------------------------------------------------
  const q = h("input", { class: "inp", type: "search", value: f.q, placeholder: "Search headlines, people, places…", "aria-label": "Search headlines" });
  let tmr;
  q.addEventListener("input", () => { clearTimeout(tmr); tmr = setTimeout(() => { f.q = q.value.trim(); load(true); }, 300); });
  const srcSeg = h("div", { class: "seg", role: "group", "aria-label": "Source type" });
  const paintSeg = () => srcSeg.replaceChildren(...SRC_KINDS.map(([v, l]) => h("button", { type: "button", class: f.source === v ? "on" : "", "aria-pressed": String(f.source === v),
    onclick: () => { f.source = v; f.feed = ""; save(); paintSeg(); load(true); } }, l)));
  paintSeg();
  const linkedSw = h("button", { class: `nw-switch ${f.linked_only ? "on" : ""}`, type: "button", role: "switch", "aria-checked": String(f.linked_only),
    onclick: () => { f.linked_only = !f.linked_only; linkedSw.classList.toggle("on", f.linked_only); linkedSw.setAttribute("aria-checked", String(f.linked_only)); save(); load(true); } },
    h("i"), "Linked to a market");
  const viewSeg = h("div", { class: "seg", role: "group", "aria-label": "Density" });
  const paintView = () => viewSeg.replaceChildren(...[["cards", "Cards"], ["compact", "Compact"]].map(([v, l]) => h("button", { type: "button", class: view === v ? "on" : "",
    "aria-pressed": String(view === v), onclick: () => { view = v; store.set("news-view", v); paintView(); paint(); } }, l)));
  paintView();

  // ---- data --------------------------------------------------------------------------------
  async function load(reset = false) {
    ctl?.abort(); ctl = new AbortController();
    if (reset) { seen = new Set(); pendingNew = []; newPill.hidden = true; list.classList.add("loading"); }
    try {
      const d = await api(`/api/news${qs({ limit: 300, q: f.q, linked_only: f.linked_only ? "true" : null, source: f.source })}`, { signal: ctl.signal });
      sources = d.sources;
      const fresh = seen.size ? d.items.filter((n) => !seen.has(n.id)) : [];
      d.items.forEach((n) => seen.add(n.id));
      items = d.items;
      if (fresh.length && list.querySelector(".nw-item")) {
        pendingNew = fresh.map((n) => n.id);
        newPill.textContent = `↑ ${fresh.length} new article${fresh.length > 1 ? "s" : ""}`;
        newPill.hidden = false;
        paintStats(); paintRail(); paintTopics();
        return;  // keep the reader's place; the pill shows the new ones
      }
      paint();
    } catch (e) { if (e.name !== "AbortError") list.replaceChildren(h("div", { class: "panel-b" }, errorBox(e.message))); }
    finally { list.classList.remove("loading"); }
  }

  const visible = () => items.filter((n) => (!f.topic || (n.topics || []).includes(f.topic)) && (!f.feed || n.source === f.feed));

  function paint() { paintStats(); paintTopics(); paintRail(); paintList(); }

  function paintStats() {
    const now = Date.now() / 1000;
    const day = items.filter((n) => now - n.published_at < 86400);
    const live = sources.filter((s) => s.status === "live").length;
    const stat = (k, v, s) => h("div", { class: "nw-stat" }, h("div", { class: "k" }, k), h("div", { class: "v" }, v), s ? h("div", { class: "s" }, s) : null);
    stats.replaceChildren(
      stat("Articles", items.length.toLocaleString(), `${day.length} in the last 24h`),
      stat("Linked to markets", items.filter((n) => n.links?.length).length.toLocaleString(), f.linked_only ? "filter on" : "of those shown"),
      stat("Official releases", items.filter((n) => n.kind === "official").length.toLocaleString(), "Fed · SEC · CFTC · White House"),
      stat("Markets referenced", new Set(items.flatMap((n) => (n.links || []).map((l) => l.market_id))).size.toLocaleString(), "by relevance links"),
      stat("Feeds live", `${live}/${sources.length}`, "polled every 3 min"));
  }

  function paintTopics() {
    const counts = Object.fromEntries(TOPICS.map((t) => [t, items.filter((n) => (n.topics || []).includes(t)).length]));
    const pill = (t, label, n) => h("button", { type: "button", class: `pill ${f.topic === t ? "on" : ""}`, "aria-pressed": String(f.topic === t),
      onclick: () => { f.topic = f.topic === t && t ? "" : t; save(); paint(); } }, label, n != null ? h("span", { class: "n" }, String(n)) : null);
    topicBar.replaceChildren(pill("", "All", items.length), ...TOPICS.filter((t) => counts[t] || f.topic === t).map((t) => pill(t, t, counts[t])));
  }

  function paintList() {
    const vis = visible();
    if (!vis.length) {
      list.replaceChildren(empty("No articles match", h("span", null, "Try another topic, turn off “Linked to a market”, or ",
        h("button", { class: "linkbtn", type: "button", onclick: () => { Object.assign(f, { q: "", topic: "", feed: "", source: "" }); q.value = ""; save(); paintSeg(); load(true); } }, "clear all filters"), ".")));
      return;
    }
    const now = Date.now() / 1000;
    const groups = new Map();
    vis.forEach((n) => { const b = bucket(n.published_at, now); if (!groups.has(b)) groups.set(b, []); groups.get(b).push(n); });
    list.classList.toggle("compact", view === "compact");
    list.replaceChildren(...[...groups].map(([label, arr]) => h("section", { class: "nw-group" },
      h("div", { class: "nw-gh" }, h("span", null, label), h("span", { class: "n" }, `${arr.length}`)),
      ...arr.map((n) => (view === "compact" ? rowEl(n) : cardEl(n))))));
  }

  function linkCard(l) {
    return h("a", { class: "nw-link", href: marketHref(l.market_id), title: `Why linked: ${(l.reasons || []).join(" · ")}` },
      venueChip(l.venue), h("span", { class: "t ellipsis" }, l.title),
      h("span", { class: "p" }, l.play_money ? h("span", { class: "dim" }, "Ṁ ") : null, pct(l.prob)),
      l.move_24h != null ? h("span", { class: `chg ${dirClass(l.move_24h)}` }, pts(l.move_24h)) : null,
      h("span", { class: "rel", title: `Relevance ${l.score.toFixed(2)}` }, h("i", { style: { width: `${Math.min(1, l.score) * 100}%` } })));
  }

  function cueChip(n) {
    if (!n.direction || n.direction.hint === "unclear") return null;
    return h("span", { class: `chip ${n.direction.hint === "cue_positive" ? "info" : "warn"}`, title: `${n.direction.method}. Cues: ${(n.direction.cues || []).join(", ")}` },
      n.direction.hint === "cue_positive" ? "+ CUE" : "− CUE");
  }

  function cardEl(n) {
    const om = n.observed_move;
    return h("article", { class: `nw-item ${n.kind === "official" ? "official" : ""} ${highlight.has(n.id) ? "new" : ""}` },
      h("div", { class: "nw-time", title: dt(n.published_at) },
        h("b", null, new Date(n.published_at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })), h("span", null, ago(n.published_at))),
      h("div", { class: "nw-main" },
        h("div", { class: "nw-meta" }, monogram(n.source, n.kind), h("span", { class: "nw-src" }, n.source),
          n.kind === "official" ? h("span", { class: "chip accent" }, "OFFICIAL") : null,
          ...(n.topics || []).slice(0, 2).map((t) => h("span", { class: "tag" }, t)), cueChip(n)),
        h("h3", { class: "nw-title" }, ext(n.url, n.title)),
        n.summary ? h("p", { class: "nw-sum" }, n.summary.replace(/\s*Continue reading\.\.\.\s*$/, "")) : null,
        (n.entities || []).length ? h("div", { class: "nw-ents" }, (n.entities || []).slice(0, 5).map((e) => h("button", { type: "button", class: "ent",
          title: `Search for ${e}`, onclick: () => { q.value = e; f.q = e; load(true); } }, e))) : null,
        n.links?.length ? h("div", { class: "nw-links" },
          h("div", { class: "lh" }, `Linked markets · ${n.links.length}`, om ? h("span", { class: `chg ${dirClass(om.delta)}`, title: `${om.label}: ${pct(om.before)} → ${pct(om.after)}. Observed change, not attributed.` },
            `top market since publication ${pts(om.delta)} pts`) : null),
          ...n.links.slice(0, 3).map(linkCard),
          n.links.length > 3 ? h("div", { class: "more dim small" }, `+${n.links.length - 3} more`) : null) : null));
  }

  function rowEl(n) {
    const top = n.links?.[0];
    return h("article", { class: `nw-item nw-row ${n.kind === "official" ? "official" : ""} ${highlight.has(n.id) ? "new" : ""}` },
      h("span", { class: "nw-rt mono", title: dt(n.published_at) }, new Date(n.published_at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })),
      monogram(n.source, n.kind),
      h("span", { class: "nw-rsrc ellipsis" }, n.source),
      h("span", { class: "nw-rtitle ellipsis" }, ext(n.url, n.title)),
      top ? h("a", { class: "nw-rlink ellipsis", href: marketHref(top.market_id), title: top.title }, h("span", { class: "ellipsis" }, top.title), h("b", null, pct(top.prob))) : h("span", { class: "dim small" }, "—"),
      h("span", { class: "dim small mono" }, n.links?.length > 1 ? `+${n.links.length - 1}` : ""));
  }

  function paintRail() {
    // Most-covered markets in the current view.
    const agg = new Map();
    visible().forEach((n) => (n.links || []).forEach((l) => {
      const a = agg.get(l.market_id) || { ...l, n: 0, latest: 0 };
      a.n += 1; a.latest = Math.max(a.latest, n.published_at); agg.set(l.market_id, a);
    }));
    const top = [...agg.values()].filter((a) => !a.play_money).sort((a, b) => b.n - a.n || b.latest - a.latest).slice(0, 8);
    const maxN = Math.max(1, ...top.map((a) => a.n));
    const statusOrder = { live: 0, delayed: 1, stale: 2, error: 3, unavailable: 4 };
    const srcs = [...sources].sort((a, b) => (statusOrder[a.status] ?? 5) - (statusOrder[b.status] ?? 5) || b.count - a.count);
    rail.replaceChildren(
      h("section", { class: "panel" }, h("div", { class: "panel-h" }, h("h2", null, "Most-covered markets"), h("div", { class: "right dim small" }, "in this view")),
        top.length ? h("div", { class: "nw-cov" }, top.map((a) => h("a", { class: "nw-covrow", href: marketHref(a.market_id) },
          h("div", { class: "row", style: { justifyContent: "space-between", gap: "8px" } }, h("span", { class: "ellipsis" }, a.title), h("b", { class: "mono" }, pct(a.prob))),
          h("div", { class: "nw-covbar" }, h("i", { style: { width: `${(a.n / maxN) * 100}%` } }), h("span", null, `${a.n} article${a.n > 1 ? "s" : ""} · ${ago(a.latest)}`)))))
          : h("div", { class: "panel-b dim small" }, "No linked real-money markets in this view."),
        h("div", { class: "panel-f" }, "Coverage counts relevance links, not impact.")),
      h("section", { class: "panel" }, h("div", { class: "panel-h" }, h("h2", null, "Feeds"), h("div", { class: "right" },
        f.feed ? h("button", { class: "linkbtn", type: "button", onclick: () => { f.feed = ""; paint(); } }, "Show all") : h("span", { class: "dim small" }, "click to filter"))),
        h("div", { class: "nw-feeds" }, srcs.map((s) => h("button", { type: "button", class: `nw-feed ${f.feed === s.source ? "on" : ""}`, title: s.error ? `Error: ${s.error}` : `Fetched ${s.age_s != null ? ago(Date.now() / 1000 - s.age_s) : "—"}`,
          onclick: () => { f.feed = f.feed === s.source ? "" : s.source; paint(); } },
          h("span", { class: `dot ${s.status === "live" ? "live" : s.status === "delayed" || s.status === "stale" ? "warn" : "bad"}` }),
          h("span", { class: "ellipsis" }, s.source), s.kind === "official" ? h("span", { class: "chip accent" }, "OFF") : null,
          h("span", { class: "mono dim small" }, compact(s.count)))))));
  }

  mount(root,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "News wire"),
      h("div", { class: "sub" }, "Official releases (Fed, SEC, CFTC, White House) and major outlets, linked to markets by relevance. Headlines open the original source."))),
    stats,
    h("section", { class: "panel nw-controls" },
      h("div", { class: "nw-bar" }, h("div", { class: "scr-search" }, h("span", { class: "sico", "aria-hidden": "true" }), q), srcSeg, linkedSw, h("span", { class: "grow" }), viewSeg),
      topicBar),
    h("div", { class: "grid g-main" },
      h("div", { class: "col", style: { gap: "0" } }, newPill, list,
        h("div", { class: "nw-foot" }, "Relevance is a matching score, not a claim of impact. ± CUE badges are keyword heuristics; whether a cue favours YES depends on the question.")),
      rail));
  // Keep the sticky group headers and rail just under the sticky controls, whatever their height.
  const controls = root.querySelector(".nw-controls");
  const ro = new ResizeObserver(() => root.style.setProperty("--nwc", `${Math.round(controls.getBoundingClientRect().height) - 1}px`));
  ro.observe(controls);
  load(true);
  const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, 90000);
  return () => { clearInterval(t); ctl?.abort(); ro.disconnect(); };
}

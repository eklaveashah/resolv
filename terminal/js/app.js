// Shell: navigation, hash router, live status strip, command palette, keyboard shortcuts.
import { api, h, marketHref, mount, pct, store, venueChip } from "./core.js";
import * as overview from "./views/overview.js";
import * as markets from "./views/markets.js";
import * as market from "./views/market.js";
import * as news from "./views/news.js";
import * as graph from "./views/graph.js";
import * as events from "./views/events.js";
import * as calendar from "./views/calendar.js";
import * as cross from "./views/cross.js";
import * as research from "./views/research.js";
import * as portfolio from "./views/portfolio.js";
import * as watchlist from "./views/watchlist.js";
import * as model from "./views/model.js";
import * as status from "./views/status.js";

const NAV = [
  ["Terminal", [
    ["overview", "Overview", "#/", "g o"],
    ["markets", "Screener", "#/markets", "g m"],
    ["watchlist", "Watchlist", "#/watchlist", "g w"],
  ]],
  ["Intelligence", [
    ["news", "News wire", "#/news", "g n"],
    ["graph", "Evidence graph", "#/graph", "g y"],
    ["events", "Events", "#/events", "g e"],
    ["calendar", "Catalysts", "#/calendar", "g c"],
    ["cross", "Cross-market", "#/cross", "g x"],
    ["research", "Research analyst", "#/research", "g r"],
  ]],
  ["Quant", [
    ["portfolio", "Paper portfolio", "#/portfolio", "g p"],
    ["model", "Model & validation", "#/model", "g v"],
    ["status", "Data sources", "#/status", "g s"],
  ]],
];

const NAV_FLAT = NAV.flatMap(([, items]) => items);

const ROUTES = [
  [/^#?\/?$/, overview, "overview"],
  [/^#\/markets$/, markets, "markets"],
  [/^#\/m\/(.+)$/, market, "markets"],
  [/^#\/news$/, news, "news"],
  [/^#\/graph$/, graph, "graph"],
  [/^#\/events$/, events, "events"],
  [/^#\/e\/(.+)$/, events, "events"],
  [/^#\/calendar$/, calendar, "calendar"],
  [/^#\/cross$/, cross, "cross"],
  [/^#\/research$/, research, "research"],
  [/^#\/portfolio$/, portfolio, "portfolio"],
  [/^#\/watchlist$/, watchlist, "watchlist"],
  [/^#\/model$/, model, "model"],
  [/^#\/status$/, status, "status"],
];

const root = document.getElementById("app");
let cleanup = null;
let navLinks = {};
const ctx = { health: null, onHealth: new Set() };

function shell() {
  const search = h("button", { class: "search-trigger", type: "button", onclick: openPalette, "aria-label": "Search markets, news and commands" },
    h("span", { class: "grow", style: { textAlign: "left" } }, "Search markets, news, commands…"), h("kbd", null, "Ctrl K"));
  const strip = h("div", { class: "status-strip", id: "strip", "aria-live": "polite" });
  const clock = h("span", { class: "clock", id: "clock" });
  const nav = h("nav", { class: "nav", "aria-label": "Primary" });
  for (const [group, items] of NAV) {
    nav.append(h("div", { class: "nav-group" }, group));
    for (const [key, label, href, keys] of items) {
      const idx = NAV_FLAT.findIndex((x) => x[0] === key);
      const a = h("a", { href, title: `Shortcut: ${keys}` }, h("span", null, label), h("span", { class: "badge", hidden: true }), h("kbd", null, idx < 9 ? String(idx + 1) : keys));
      navLinks[key] = a;
      nav.append(a);
    }
  }
  const main = h("main", { class: "main", id: "main", tabindex: "-1" });
  mount(root, h("div", { class: "shell" },
    h("header", { class: "top" },
      h("a", { class: "brand", href: "#/", "aria-label": "Resolv overview" }, h("span", { class: "logo" }, "resolv", h("i")), h("span", { class: "tb-tag" }, "terminal")),
      search, strip, clock),
    nav, main));
  setInterval(() => { clock.textContent = new Date().toUTCString().slice(17, 25) + " UTC"; }, 1000);
}

// Sidebar badges: how many markets you watch, and how many cross-market rows are worth a look.
function setBadge(key, n, warn) {
  const b = navLinks[key]?.querySelector(".badge");
  if (!b) return;
  b.hidden = !n;
  b.textContent = n > 99 ? "99+" : String(n || "");
  b.classList.toggle("warn", !!warn);
}
async function pollBadges() {
  try { const w = await api("/api/watchlist"); setBadge("watchlist", w.items.length); } catch { /* ignore */ }
  try {
    const c = await api("/api/crossmarket");
    const n = [...c.cross_venue, ...c.exclusive_groups, ...c.ladders].filter((r) => r.classification === "inconsistent_after_costs_candidate").length;
    setBadge("cross", n, n > 0);
  } catch { /* ignore */ }
}

async function pollHealth() {
  try {
    const d = await api("/api/health");
    ctx.health = d;
    const strip = document.getElementById("strip");
    const newsLive = (d.news || []).filter((s) => s.status === "live").length;
    strip.replaceChildren(
      ...d.venues.map((v) => h("span", { class: "src-pill", title: `${v.source}: ${v.status}, ${v.count} markets${v.error ? " — " + v.error : ""}` },
        h("span", { class: `dot ${v.status}` }), h("span", { class: "lbl" }, v.source === "polymarket" ? "POLY" : v.source.toUpperCase()))),
      h("span", { class: "src-pill", title: `${newsLive} of ${(d.news || []).length} news feeds live` },
        h("span", { class: `dot ${newsLive ? "live" : "unavailable"}` }), h("span", { class: "lbl" }, `NEWS ${newsLive}/${(d.news || []).length}`)),
    );
    ctx.onHealth.forEach((fn) => fn(d));
  } catch {
    const strip = document.getElementById("strip");
    strip.replaceChildren(h("span", { class: "src-pill" }, h("span", { class: "dot stale" }), "SERVICE UNREACHABLE"));
  }
}

function route() {
  const hash = location.hash || "#/";
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  const main = document.getElementById("main");
  for (const [re, view, key] of ROUTES) {
    const m = hash.match(re);
    if (m) {
      Object.values(navLinks).forEach((a) => a.classList.remove("active"));
      navLinks[key]?.classList.add("active");
      const page = h("div", { class: "page" });
      mount(main, page);
      main.scrollTop = 0;
      const params = m.slice(1).map(decodeURIComponent);
      const r = view.render(page, params, ctx);
      if (typeof r === "function") cleanup = r;
      return;
    }
  }
  mount(main, h("div", { class: "page" }, h("div", { class: "empty" }, h("b", null, "Page not found"), h("a", { href: "#/" }, "Back to overview"))));
}

// ---- command palette ------------------------------------------------------------------------
const overlay = h("div", { class: "overlay", role: "dialog", "aria-modal": "true", "aria-label": "Command palette" });
const palInput = h("input", { placeholder: "Search markets, news, events — or type a command", "aria-label": "Search", autocomplete: "off" });
const palList = h("div", { class: "pal-list", role: "listbox" });
overlay.append(h("div", { class: "palette" }, palInput, palList));
overlay.addEventListener("click", (e) => { if (e.target === overlay) closePalette(); });
let palItems = [], palIdx = 0, palTimer = null, palCtl = null;

const COMMANDS = NAV.flatMap(([, items]) => items.map(([, label, href, keys]) => ({ kind: "cmd", label: `Go to ${label}`, href, keys })))
  .concat([{ kind: "cmd", label: "Ask the research analyst", href: "#/research", keys: "g r" }]);

function openPalette() {
  if (!overlay.isConnected) document.body.append(overlay);
  overlay.classList.add("open");
  palInput.value = "";
  renderPal(COMMANDS.map((c) => ({ ...c })), []);
  palInput.focus();
}
function closePalette() { overlay.classList.remove("open"); }

function renderPal(cmds, groups) {
  palItems = [];
  palList.replaceChildren();
  const add = (sec, items) => {
    if (!items.length) return;
    palList.append(h("div", { class: "pal-sec" }, sec));
    for (const it of items) {
      const i = palItems.length;
      const row = h("div", { class: "pal-item", role: "option", onclick: () => go(i), onmousemove: () => sel(i) },
        it.chip || null, h("span", { class: "grow" }, it.label), it.right ? h("span", { class: "dim mono small" }, it.right) : null,
        it.keys ? h("kbd", null, it.keys) : null);
      palItems.push({ ...it, row });
      palList.append(row);
    }
  };
  for (const [sec, items] of groups) add(sec, items);
  add("Commands", cmds);
  if (!palItems.length) palList.append(h("div", { class: "empty" }, "No matches"));
  sel(0);
}
function sel(i) {
  palIdx = Math.max(0, Math.min(palItems.length - 1, i));
  palItems.forEach((it, j) => it.row.classList.toggle("on", j === palIdx));
  palItems[palIdx]?.row.scrollIntoView({ block: "nearest" });
}
function go(i) {
  const it = palItems[i];
  if (!it) return;
  closePalette();
  if (it.external) window.open(it.href, "_blank", "noopener,noreferrer");
  else location.hash = it.href;
}
palInput.addEventListener("input", () => {
  const q = palInput.value.trim();
  clearTimeout(palTimer);
  const cmds = COMMANDS.filter((c) => !q || c.label.toLowerCase().includes(q.toLowerCase()));
  if (q.length < 2) { renderPal(cmds, []); return; }
  palTimer = setTimeout(async () => {
    palCtl?.abort(); palCtl = new AbortController();
    try {
      const d = await api(`/api/search?q=${encodeURIComponent(q)}&limit=10`, { signal: palCtl.signal });
      renderPal(cmds, [
        ["Markets", d.markets.map((m) => ({ label: m.title, href: marketHref(m.id), chip: venueChip(m.venue), right: pct(m.prob) }))],
        ["Events", (d.events || []).map((e) => ({ label: e.title, href: `#/e/${encodeURIComponent(e.id)}`, right: `${e.n_articles} art.` }))],
        ["News", (d.news || []).map((n) => ({ label: n.title, href: n.url, external: true, right: n.source }))],
      ]);
    } catch (e) { if (e.name !== "AbortError") renderPal(cmds, []); }
  }, 140);
});
palInput.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { e.preventDefault(); sel(palIdx + 1); }
  else if (e.key === "ArrowUp") { e.preventDefault(); sel(palIdx - 1); }
  else if (e.key === "Enter") { e.preventDefault(); go(palIdx); }
  else if (e.key === "Escape") closePalette();
});

// ---- keyboard shortcuts --------------------------------------------------------------------
let gPending = 0;
document.addEventListener("keydown", (e) => {
  const tag = (e.target.tagName || "").toLowerCase();
  const typing = tag === "input" || tag === "textarea" || tag === "select" || e.target.isContentEditable;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); overlay.classList.contains("open") ? closePalette() : openPalette(); return; }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "/") { e.preventDefault(); openPalette(); return; }
  if (e.key === "Escape") { closePalette(); return; }
  if (/^[1-9]$/.test(e.key) && NAV_FLAT[Number(e.key) - 1]) { location.hash = NAV_FLAT[Number(e.key) - 1][2]; return; }
  if (e.key === "g") { gPending = Date.now(); return; }
  if (Date.now() - gPending < 900) {
    const item = NAV.flatMap(([, i]) => i).find(([, , , keys]) => keys === `g ${e.key}`);
    if (item) { location.hash = item[2]; gPending = 0; }
  }
});

store.get("visited", false) || store.set("visited", true);
shell();
window.addEventListener("hashchange", route);
route();
pollHealth();
setInterval(pollHealth, 20000);
setTimeout(pollBadges, 1500);
setInterval(pollBadges, 60000);
window.addEventListener("hashchange", () => setTimeout(pollBadges, 800));

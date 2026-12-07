// Core helpers: safe DOM construction, formatting, API client, local state.
// All external text is inserted as text nodes (via h()); no HTML-string sinks are used anywhere.

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "href") el.setAttribute("href", safeHref(v));
      else if (k === "dataset") Object.assign(el.dataset, v);
      else el.setAttribute(k, v === true ? "" : String(v));
    }
  }
  append(el, kids);
  return el;
}

function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

export function safeHref(u) {
  const s = String(u || "");
  if (s.startsWith("#") || s.startsWith("/")) return s;
  try {
    const url = new URL(s);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "#";
  } catch { return "#"; }
}

export const ext = (href, ...kids) => h("a", { href, target: "_blank", rel: "noopener noreferrer" }, ...kids);

export function mount(root, ...kids) { root.replaceChildren(); append(root, kids); return root; }

// ---- formatting --------------------------------------------------------------------------
export const pct = (p, d = 1) => (p == null ? "—" : `${(p * 100).toFixed(p < 0.01 && p > 0 ? 2 : d)}%`);
export const cents = (p) => (p == null ? "—" : `${(p * 100).toFixed(1)}¢`);
export function pts(d, digits = 1) {
  if (d == null) return "—";
  const v = d * 100;
  return `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(digits)}`;
}
export const dirClass = (d, eps = 0.0005) => (d == null ? "flat" : d > eps ? "up" : d < -eps ? "down" : "flat");
export function compact(n, cur = "") {
  if (n == null || isNaN(n)) return "—";
  const a = Math.abs(n);
  const s = a >= 1e9 ? (n / 1e9).toFixed(1) + "B" : a >= 1e6 ? (n / 1e6).toFixed(1) + "M" : a >= 1e3 ? (n / 1e3).toFixed(1) + "K" : n.toFixed(0);
  return cur + s;
}
export function money(n) {
  if (n == null || isNaN(n)) return "—";
  if (Math.abs(n) < 0.5) n = 0;
  const s = Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: 0 });
  return (n < 0 ? "−$" : "$") + s;
}
export function ago(t) {
  if (!t) return "—";
  const s = Date.now() / 1000 - t;
  if (s < 0) return "just now";
  if (s < 60) return `${Math.round(s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
export function until(t) {
  if (!t) return "—";
  const s = t - Date.now() / 1000;
  if (s < 0) return "closed";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 86400 * 60) return `${Math.round(s / 86400)}d`;
  if (s < 86400 * 730) return `${Math.round(s / 86400 / 30)}mo`;
  return `${(s / 86400 / 365).toFixed(1)}y`;
}
export function dt(t, opts = {}) {
  if (!t) return "—";
  return new Date(t * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", ...opts });
}
export const day = (t) => new Date(t * 1000).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

// ---- small components ---------------------------------------------------------------------
export const venueChip = (v) => h("span", { class: `chip ${v}` }, v === "polymarket" ? "POLY" : v === "kalshi" ? "KALSHI" : "MANIFOLD");
export function freshChip(m) {
  const f = m.freshness || "unavailable";
  return h("span", { class: `chip ${f}`, title: m.fetched_at ? `Last fetched ${dt(m.fetched_at, { second: "2-digit" })}` : "" },
    f === "live" ? "LIVE" : f.toUpperCase());
}
export const playChip = () => h("span", { class: "chip ghost", title: "Manifold uses play money (mana). Not real-money odds." }, "PLAY $");
export const chg = (d) => h("span", { class: `chg ${dirClass(d)}` }, pts(d));
export function probBar(p) {
  const b = h("div", { class: "bar" }, h("i", { style: { width: `${Math.max(0, Math.min(1, p || 0)) * 100}%` } }));
  return b;
}
export const empty = (title, body) => h("div", { class: "empty" }, h("b", null, title), body || "");
export const errorBox = (msg) => h("div", { class: "err", role: "alert" }, msg);
export const skeleton = (n = 6) => h("div", { class: "panel-b col" }, Array.from({ length: n }, (_, i) =>
  h("div", { class: "sk", style: { width: `${60 + ((i * 37) % 40)}%` } })));

export function panel(title, body, { right, foot, id, cls } = {}) {
  return h("section", { class: `panel ${cls || ""}`, id },
    h("div", { class: "panel-h" }, h("h2", null, title), right ? h("div", { class: "right" }, right) : null),
    body, foot ? h("div", { class: "panel-f" }, foot) : null);
}

let toastTimer;
export function toast(msg) {
  let t = document.querySelector(".toast");
  if (!t) { t = h("div", { class: "toast", role: "status" }); document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2200);
}

// ---- API ----------------------------------------------------------------------------------
export class ApiError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

export async function api(path, { method = "GET", body, signal } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method, signal, cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new ApiError("Cannot reach the Resolv service. Is the server running?", 0);
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) {
    const d = data && (data.detail || data.error);
    const msg = typeof d === "string" ? d : Array.isArray(d) ? d.map((x) => x.msg).join("; ") : `Request failed (${res.status})`;
    throw new ApiError(msg, res.status);
  }
  return data;
}

export const qs = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v == null || v === "" || v === false) continue;
    if (Array.isArray(v)) v.forEach((x) => p.append(k, x));
    else p.set(k, v);
  }
  const s = p.toString();
  return s ? `?${s}` : "";
};

// ---- local prefs (saved filters, recent questions) ----------------------------------------
export const store = {
  get(k, d) { try { const v = localStorage.getItem(`resolv:${k}`); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`resolv:${k}`, JSON.stringify(v)); } catch { /* quota */ } },
};

export function marketHref(id) { return `#/m/${encodeURIComponent(id)}`; }

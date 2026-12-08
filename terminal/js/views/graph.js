// Evidence graph — the live board as a picture (restored from the Prototype terminal, rebuilt on live data).
// Marks: ring = contract (arc = price), hexagon = event family, square = headline, diamond = name.
// Edges: dashed = relevance link (no weight), solid = family membership, dotted = shared name, teal = cross-venue pair.
import { api, ago, compact, dt, errorBox, ext, h, marketHref, mount, pct, pts, dirClass, venueChip } from "../core.js";

export const TOPIC_COLORS = {
  Economics: "#4fd1c5", Politics: "#e879a8", Crypto: "#f2c94c", "Tech & AI": "#b58cff", Finance: "#6fa8ff",
  Geopolitics: "#ff8f6b", Sports: "#8bd450", Culture: "#d9a26b", "Climate & Weather": "#5ec8e5", Science: "#9ed6c8", Other: "#77808c",
};
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const tcol = (t) => TOPIC_COLORS[t] || TOPIC_COLORS.Other;
const R_RIM = 1000;

export function render(root) {
  const S = {
    data: null, nodes: [], byId: new Map(), edges: [], adj: new Map(), layout: "orbit",
    cam: { k: 1, x: 0, y: 0 }, goal: null, fitK: 1, sel: null, hover: null, q: "", hiddenKinds: new Set(), topic: null,
    legendClosed: (() => { try { return localStorage.getItem("resolv:gx-legend") !== "open"; } catch { return true; } })(),
    pulses: [], animUntil: 0, fly: null, tour: null, drag: null, W: 0, H: 0,
  };
  const ctl = new AbortController();

  // ---------- DOM ----------
  const canvas = h("canvas", { class: "gx-canvas", tabindex: "0", "aria-label": "Evidence graph of the live board. Use the inspector for details." });
  const tip = h("div", { class: "tip" });
  const mini = h("canvas", { class: "gx-mini", width: 132, height: 132, "aria-label": "Minimap" });
  const legend = h("div", { class: "gx-legend" });
  const counters = h("div", { class: "gx-counters" });
  const inspector = h("aside", { class: "gx-inspector", "aria-live": "polite" });
  const zSlider = h("input", { type: "range", min: 0, max: 1000, value: 0, class: "gx-zslider", "aria-label": "Zoom" });
  const zPct = h("span", { class: "gx-zpct mono" }, "100%");
  const focusBtn = h("button", { class: "btn sm", type: "button", disabled: true, title: "Frame the selected mark and its connections", onclick: () => S.sel && focusNode(S.sel) }, "Focus");
  zSlider.addEventListener("input", () => {
    const rel = Math.exp(Math.log(K_MIN) + (Number(zSlider.value) / 1000) * (Math.log(K_MAX) - Math.log(K_MIN)));
    zoomAt((S.fitK * rel) / (S.goal || S.cam).k);
  });
  const hud = h("div", { class: "gx-zoom" },
    h("button", { class: "btn sm", type: "button", "aria-label": "Zoom out", title: "Zoom out (−)", onclick: () => zoomBy(1 / 1.5) }, "−"),
    zSlider,
    h("button", { class: "btn sm", type: "button", "aria-label": "Zoom in", title: "Zoom in (+)", onclick: () => zoomBy(1.5) }, "+"),
    zPct,
    h("button", { class: "btn sm", type: "button", title: "Show the whole board (F)", onclick: () => fit(true) }, "Fit"),
    focusBtn);
  const hint = h("div", { class: "gx-hint", role: "note" },
    h("span", null, "Drag or two-finger scroll to move · Pinch or ⌘ + scroll to zoom · Double-click to zoom in · Click a mark for details · F to fit"),
    h("button", { type: "button", "aria-label": "Dismiss", onclick: () => { hideHint(true); } }, "×"));
  function hideHint(forever) {
    if (forever) { try { localStorage.setItem("resolv:gx-hint", "1"); } catch { /* ignore */ } }
    if (forever || S.hintSeen) hint.classList.add("gone");
    S.hintSeen = true;
  }
  try { if (localStorage.getItem("resolv:gx-hint")) hint.classList.add("gone"); } catch { /* ignore */ }
  function updateHud() {
    if (!S.fitK) return;
    const rel = S.cam.k / S.fitK;
    zPct.textContent = `${Math.round(rel * 100)}%`;
    if (document.activeElement !== zSlider) zSlider.value = String(Math.round(((Math.log(rel) - Math.log(K_MIN)) / (Math.log(K_MAX) - Math.log(K_MIN))) * 1000));
  }
  const stage = h("div", { class: "gx-stage" }, canvas, tip, legend, mini, hud, hint);
  const search = h("input", { class: "inp", type: "search", placeholder: "Search the graph…", style: { width: "220px" }, "aria-label": "Search the graph" });
  const qCount = h("span", { class: "dim small mono" });
  search.addEventListener("input", () => {
    S.q = search.value.trim().toLowerCase();
    const m = S.q ? S.nodes.filter((n) => isVisible(n) && matches(n)) : [];
    qCount.textContent = S.q ? `${m.length} match${m.length === 1 ? "" : "es"}${m.length ? " · Enter to show" : ""}` : "";
    draw();
  });
  search.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const m = S.nodes.filter((n) => isVisible(n) && matches(n));
      if (m.length === 1) { select(m[0], false); focusNode(m[0]); } else if (m.length) fitNodes(m, 6);
    } else if (e.key === "Escape") { search.value = ""; S.q = ""; qCount.textContent = ""; draw(); }
  });
  const layoutSeg = h("div", { class: "seg", role: "group", "aria-label": "Layout" }, [["orbit", "Orbit"], ["constellation", "Constellation"]].map(([k, l]) =>
    h("button", { type: "button", class: k === S.layout ? "on" : "", onclick: (e) => { setLayout(k); layoutSeg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === e.target)); } }, l)));
  const tourBtn = h("button", { class: "btn", type: "button", onclick: () => tourStep() }, "Tour ▸");
  const traceBtn = h("button", { class: "btn", type: "button", onclick: () => trace(), disabled: true, title: "Animate a headline's links to the contracts it is matched to" }, "Trace links");
  const asOf = h("span", { class: "dim small mono" });

  mount(root,
    h("div", { class: "page-head", style: { marginBottom: "10px" } }, h("div", null, h("h1", null, "Evidence graph"),
      h("div", { class: "sub" }, "The live board as a picture: contracts, the event families they belong to, the headlines matched to them and the names they share. Nothing here is modelled; links are relevance, not weight.")),
      h("div", { class: "row", style: { marginLeft: "auto" } }, asOf)),
    h("div", { class: "gx-toolbar" }, layoutSeg, search, qCount, h("span", { class: "grow" }), tourBtn, traceBtn),
    counters,
    h("div", { class: "gx-wrap" }, stage, inspector));
  paintInspector();

  // ---------- data ----------
  async function load(keep) {
    try {
      const d = await api("/api/graph", { signal: ctl.signal });
      const prevSel = S.sel?.id;
      S.data = d;
      S.nodes = d.nodes.map((n) => ({ ...n }));
      S.byId = new Map(S.nodes.map((n) => [n.id, n]));
      S.edges = d.edges.filter((e) => S.byId.has(e.s) && S.byId.has(e.t)).map((e) => ({ ...e, a: S.byId.get(e.s), b: S.byId.get(e.t) }));
      S.adj = new Map();
      for (const e of S.edges) {
        (S.adj.get(e.s) || S.adj.set(e.s, []).get(e.s)).push(e);
        (S.adj.get(e.t) || S.adj.set(e.t, []).get(e.t)).push(e);
      }
      asOf.textContent = `board as of ${new Date(d.as_of * 1000).toLocaleTimeString()} · refreshes every 60 s`;
      const c = d.counts;
      const cnt = (k, v, cls) => h("span", { class: `gx-count ${cls || ""}` }, h("b", null, String(v)), k);
      counters.replaceChildren(cnt("contracts", c.contracts), cnt("events", c.events), cnt("headlines", c.headlines),
        cnt("links", c.links), cnt("names", c.names), cnt("cross-venue", c.pairs), cnt("crossed books", c.crossed, c.crossed ? "warn" : ""));
      paintLegend();
      layoutOrbit();
      if (S.layout === "constellation") layoutForce();
      if (!keep) fit(false);
      S.sel = prevSel ? S.byId.get(prevSel) || null : null;
      S.tour = null; tourBtn.textContent = "Tour ▸";
      paintInspector(); draw();
    } catch (e) {
      if (e.name !== "AbortError") inspector.replaceChildren(h("div", { class: "panel-b" }, errorBox(e.message)));
    }
  }

  // ---------- layouts ----------
  function layoutOrbit() {
    const contracts = S.nodes.filter((n) => n.kind === "contract");
    const topics = [...new Set(contracts.map((n) => n.topic))].sort((a, b) =>
      contracts.filter((n) => n.topic === b).length - contracts.filter((n) => n.topic === a).length);
    const fam = S.data.families;
    const order = [];
    for (const t of topics) {
      const inT = contracts.filter((n) => n.topic === t);
      const byEv = new Map();
      inT.forEach((n) => { const k = n.event && fam[n.event] ? n.event : `solo:${n.id}`; (byEv.get(k) || byEv.set(k, []).get(k)).push(n); });
      const groups = [...byEv.entries()].sort((a, b) => b[1].length - a[1].length);
      for (const [ev, ms] of groups) {
        const f = fam[ev];
        if (f && (f.type === "ladder" || f.type === "ladders")) { const ix = new Map(f.points.map((p, i) => [p.id, i])); ms.sort((a, b) => (ix.get(a.id) ?? 1e9) - (ix.get(b.id) ?? 1e9)); }
        else ms.sort((a, b) => (b.prob || 0) - (a.prob || 0));
        order.push({ gap: 1.6 }, ...ms.map((n) => ({ n })));
      }
      order.push({ gap: 3.2, topicEnd: t });
    }
    const units = order.reduce((s, o) => s + (o.gap || 1), 0);
    let u = 0;
    S.sectors = [];
    let tStart = 0, cur = topics[0];
    for (const o of order) {
      if (o.n) { o.n.a = (u / units) * Math.PI * 2 - Math.PI / 2; o.n.x = Math.cos(o.n.a) * R_RIM; o.n.y = Math.sin(o.n.a) * R_RIM; u += 1; }
      else { u += o.gap; if (o.topicEnd) { S.sectors.push({ topic: o.topicEnd, a0: (tStart / units) * Math.PI * 2 - Math.PI / 2, a1: ((u - o.gap) / units) * Math.PI * 2 - Math.PI / 2 }); tStart = u; cur = o.topicEnd; } }
    }
    const meanAngle = (ns) => { let sx = 0, sy = 0; ns.forEach((m) => { sx += Math.cos(m.a); sy += Math.sin(m.a); }); return Math.atan2(sy, sx); };
    const neighbors = (n, kinds) => (S.adj.get(n.id) || []).map((e) => (e.a === n ? e.b : e.a)).filter((m) => kinds.includes(m.kind) && m.a != null);
    for (const n of S.nodes.filter((n) => n.kind === "event")) {
      const ms = neighbors(n, ["contract"]);
      n.a = ms.length ? meanAngle(ms) : 0; n.x = Math.cos(n.a) * 800; n.y = Math.sin(n.a) * 800;
    }
    placeRing(S.nodes.filter((n) => n.kind === "name"), 470, (n) => neighbors(n, ["contract"]), meanAngle, 0.07);
    const hls = S.nodes.filter((n) => n.kind === "headline");
    // Recency rings: newest third innermost, oldest third outermost.
    const byAge = [...hls].sort((a, b) => (b.ts || 0) - (a.ts || 0));
    const third = Math.ceil(byAge.length / 3) || 1;
    [[byAge.slice(0, third), 150], [byAge.slice(third, 2 * third), 260], [byAge.slice(2 * third), 360]].forEach(([ring, r]) =>
      placeRing(ring, r, (n) => neighbors(n, ["contract"]), meanAngle, 0.09 * 260 / r));
  }

  function placeRing(ns, r, nbrs, meanAngle, minGap, radii) {
    ns.forEach((n) => { const m = nbrs(n); n.a = m.length ? meanAngle(m) : Math.random() * 6.28; });
    ns.sort((a, b) => a.a - b.a);
    // relax angular overlap (few passes)
    for (let pass = 0; pass < 40; pass++) {
      let moved = false;
      for (let i = 0; i < ns.length; i++) {
        const a = ns[i], b = ns[(i + 1) % ns.length];
        let d = b.a - a.a; if (i === ns.length - 1) d += Math.PI * 2;
        const need = radii ? minGap / 2 : minGap;
        if (d < need && ns.length > 1) { const push = (need - d) / 2; a.a -= push; b.a += push; moved = true; }
      }
      if (!moved) break;
    }
    ns.forEach((n, i) => { const rr = radii ? radii[i % radii.length] : r; n.x = Math.cos(n.a) * rr; n.y = Math.sin(n.a) * rr; });
  }

  function layoutForce() {
    const N = S.nodes;
    const home = new Map((S.sectors || []).map((s) => { const a = (s.a0 + s.a1) / 2; return [s.topic, { x: Math.cos(a) * 650, y: Math.sin(a) * 650 }]; }));
    N.forEach((n) => { if (!n.pinned) { n.x *= 0.7; n.y *= 0.7; } n.vx = 0; n.vy = 0; });
    const L = { member: 55, link: 230, name: 260, pair: 160 };
    for (let it = 0; it < 260; it++) {
      const alpha = 1 - it / 260;
      for (let i = 0; i < N.length; i++) {
        const a = N[i];
        for (let j = i + 1; j < N.length; j++) {
          const b = N[j];
          let dx = a.x - b.x, dy = a.y - b.y; let d2 = dx * dx + dy * dy + 0.01;
          if (d2 > 250000) continue;
          const f = (1800 / d2) * alpha; dx *= f; dy *= f;
          a.vx += dx; a.vy += dy; b.vx -= dx; b.vy -= dy;
        }
      }
      for (const e of S.edges) {
        const dx = e.b.x - e.a.x, dy = e.b.y - e.a.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
        const k = ((d - (L[e.kind] || 200)) / d) * 0.04 * alpha;
        e.a.vx += dx * k; e.a.vy += dy * k; e.b.vx -= dx * k; e.b.vy -= dy * k;
      }
      for (const n of N) {
        const hm = (n.kind === "contract" || n.kind === "event") && home.get(n.topic);
        if (hm) { n.vx += (hm.x - n.x) * 0.012 * alpha; n.vy += (hm.y - n.y) * 0.012 * alpha; }
        else { n.vx -= n.x * 0.004 * alpha; n.vy -= n.y * 0.004 * alpha; }
        if (!n.pinned) { n.x += Math.max(-40, Math.min(40, n.vx)); n.y += Math.max(-40, Math.min(40, n.vy)); }
        n.vx *= 0.55; n.vy *= 0.55;
      }
    }
  }

  function setLayout(k) {
    S.layout = k;
    S.nodes.forEach((n) => { n.pinned = false; });
    layoutOrbit();
    if (k === "constellation") layoutForce();
    fit(true);
  }

  // ---------- camera ----------
  function size() {
    const r = stage.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    S.W = r.width; S.H = r.height;
    canvas.width = r.width * dpr; canvas.height = r.height * dpr;
    canvas.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  const visibleNodes = () => S.nodes.filter(isVisible);
  function bounds(ns, pad = S.layout === "orbit" ? 310 : 80) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    ns.forEach((n) => { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y); });
    return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
  }
  // Zoom is expressed relative to the fitted view (100% = whole board on screen).
  const K_MIN = 0.6, K_MAX = 24;
  const clampK = (k) => Math.max(S.fitK * K_MIN, Math.min(S.fitK * K_MAX, k));
  function fit(animate) {
    const ns = visibleNodes();
    if (!ns.length || !S.W) return;
    const b = bounds(ns);
    S.fitK = Math.min(S.W / (b.x1 - b.x0), S.H / (b.y1 - b.y0));
    const target = { k: S.fitK, x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
    if (animate) flyTo(target); else { S.cam = { ...target }; S.goal = { ...target }; draw(); }
  }
  function fitNodes(ns, maxRel = 6) {
    ns = ns.filter(Boolean);
    if (!ns.length || !S.W) return;
    const b = bounds(ns, 70);
    const k = clampK(Math.min(S.W / (b.x1 - b.x0), S.H / (b.y1 - b.y0), S.fitK * maxRel));
    flyTo({ k, x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });
  }
  function flyTo(t, ms = 600) {
    S.goal = { k: t.k, x: t.x, y: t.y };
    S.fly = { from: { ...S.cam }, to: { ...S.goal }, t0: performance.now(), ms };
    kick(ms + 50);
  }
  const neighborsOf = (n) => (S.adj.get(n.id) || []).map((e) => (e.a === n ? e.b : e.a)).filter(isVisible);
  function focusNode(n) { fitNodes([n, ...neighborsOf(n)], n.kind === "contract" ? 7 : 5); }
  // Smooth zoom toward a screen point: the world point under (cx, cy) stays put.
  function zoomAt(f, cx = S.W / 2, cy = S.H / 2, smooth = true) {
    const base = S.goal || S.cam;
    const k = clampK(base.k * f);
    const wx = base.x + (cx - S.W / 2) / base.k, wy = base.y + (cy - S.H / 2) / base.k;
    S.fly = null;
    S.goal = { k, x: wx - (cx - S.W / 2) / k, y: wy - (cy - S.H / 2) / k, anchor: { cx, cy, wx, wy } };
    if (!smooth) S.cam = { k: S.goal.k, x: S.goal.x, y: S.goal.y };
    kick(500);
  }
  const zoomBy = (f) => zoomAt(f);
  function panBy(dx, dy) {
    S.fly = null;
    const wx = dx / S.cam.k, wy = dy / S.cam.k;
    S.cam = { ...S.cam, x: S.cam.x + wx, y: S.cam.y + wy };
    const g0 = S.goal || S.cam;
    S.goal = { k: g0.k, x: g0.x + wx, y: g0.y + wy };
    draw();
  }
  const toScreen = (n) => [(n.x - S.cam.x) * S.cam.k + S.W / 2, (n.y - S.cam.y) * S.cam.k + S.H / 2];

  // ---------- visibility & highlight ----------
  function isVisible(n) {
    if (S.hiddenKinds.has(n.kind)) return false;
    if (S.topic && (n.kind === "contract" || n.kind === "event") && n.topic !== S.topic) return false;
    if (S.topic && n.kind === "headline") return (S.adj.get(n.id) || []).some((e) => e.kind === "link" && (e.a === n ? e.b : e.a).topic === S.topic);
    return true;
  }
  function focusSet() {
    const f = S.sel || S.hover;
    if (!f) return null;
    const set = new Set([f.id]);
    for (const e of S.adj.get(f.id) || []) {
      const o = e.a === f ? e.b : e.a; set.add(o.id);
      if (f.kind === "event" && e.kind === "member") for (const e2 of S.adj.get(o.id) || []) if (e2.kind === "pair") set.add((e2.a === o ? e2.b : e2.a).id);
    }
    return set;
  }
  const matches = (n) => !S.q || (n.label || "").toLowerCase().includes(S.q) || (n.title || "").toLowerCase().includes(S.q);

  // ---------- drawing ----------
  let raf = 0;
  function kick(ms) { S.animUntil = Math.max(S.animUntil, performance.now() + ms); if (!raf) raf = requestAnimationFrame(frame); }
  function frame(now) {
    raf = 0;
    let moving = false;
    if (S.fly) {
      const t = Math.min(1, (now - S.fly.t0) / S.fly.ms), e = 1 - Math.pow(1 - t, 3);
      const { from, to } = S.fly;
      S.cam = { k: from.k * Math.pow(to.k / from.k, e), x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e };
      if (t >= 1) S.fly = null;
      moving = true;
    } else if (S.goal) {
      const g0 = S.goal, c = S.cam;
      const k = c.k * Math.pow(g0.k / c.k, 0.3);
      let x, y;
      if (g0.anchor) { const a = g0.anchor; x = a.wx - (a.cx - S.W / 2) / k; y = a.wy - (a.cy - S.H / 2) / k; }
      else { x = c.x + (g0.x - c.x) * 0.3; y = c.y + (g0.y - c.y) * 0.3; }
      const done = Math.abs(Math.log(g0.k / k)) < 0.002 && Math.abs(g0.x - x) * k < 0.5 && Math.abs(g0.y - y) * k < 0.5;
      S.cam = done ? { k: g0.k, x: g0.x, y: g0.y } : { k, x, y };
      moving = !done;
    }
    draw(now);
    // draw() may already have scheduled the next frame (via kick); never run two loops at once.
    if (!raf && (moving || now < S.animUntil || S.pulses.length)) raf = requestAnimationFrame(frame);
  }

  function draw(now = performance.now()) {
    if (!S.W || !S.nodes.length) return;
    const g = canvas.getContext("2d");
    g.clearRect(0, 0, S.W, S.H);
    const k = S.cam.k, rel = k / S.fitK, anyQ = !!S.q;
    // Focus fades in and out (~200 ms) instead of snapping: everything outside it recedes.
    const fs = focusSet();
    if (fs) S.fadeSet = fs;
    const dt = Math.min(64, now - (S.lastDraw || now)); S.lastDraw = now;
    const target = fs ? 1 : 0;
    S.fade = (S.fade || 0) + (target - (S.fade || 0)) * Math.min(1, dt / 70);
    if (Math.abs(target - S.fade) > 0.01) kick(80); else S.fade = target;
    const focus = S.fade > 0.01 ? S.fadeSet : null;
    const dim = 1 - 0.9 * S.fade;
    const alphaOf = (n) => (focus ? (focus.has(n.id) ? 1 : dim) : anyQ ? (matches(n) ? 1 : 0.12) : 1);
    const inFocus = (n) => !!(focus && focus.has(n.id));
    g.save();
    g.translate(S.W / 2, S.H / 2); g.scale(k, k); g.translate(-S.cam.x, -S.cam.y);

    // ---- orbit backdrop: a soft core, faint guide rings and topic sectors ----
    if (S.layout === "orbit") {
      const core = g.createRadialGradient(0, 0, 0, 0, 0, 420);
      core.addColorStop(0, "rgba(77,139,224,.12)"); core.addColorStop(1, "rgba(77,139,224,0)");
      g.fillStyle = core; g.beginPath(); g.arc(0, 0, 420, 0, 7); g.fill();
      g.lineWidth = 1 / k;
      for (const r of [150, 260, 360, 470, 800]) { g.strokeStyle = "rgba(255,255,255,.035)"; g.beginPath(); g.arc(0, 0, r, 0, 7); g.stroke(); }
      g.strokeStyle = "rgba(255,255,255,.07)"; g.beginPath(); g.arc(0, 0, R_RIM, 0, 7); g.stroke();
      const counts = {};
      for (const n of S.nodes) if (n.kind === "contract") counts[n.topic] = (counts[n.topic] || 0) + 1;
      for (const s2 of S.sectors || []) {
        if (S.topic && s2.topic !== S.topic) continue;
        const span = Math.max(0.01, s2.a1 - s2.a0);
        g.globalAlpha = focus ? dim * 0.8 + 0.2 * (1 - S.fade) : 0.7;
        g.strokeStyle = tcol(s2.topic); g.lineWidth = 3 / k; g.lineCap = "round";
        g.beginPath(); g.arc(0, 0, R_RIM + 128, s2.a0 + 0.006, s2.a0 + span - 0.006); g.stroke(); g.lineCap = "butt";
        if (span > 0.18) {
          const am = s2.a0 + span / 2, lr = R_RIM + 160 + 12 / k;
          g.save(); g.translate(Math.cos(am) * lr, Math.sin(am) * lr);
          g.fillStyle = tcol(s2.topic); g.font = `600 ${12.5 / k}px ${css("--sans")}`; g.textAlign = "center"; g.textBaseline = "middle";
          g.fillText(s2.topic, 0, 0);
          g.fillStyle = "rgba(154,164,174,.8)"; g.font = `500 ${10.5 / k}px ${css("--mono")}`;
          g.fillText(String(counts[s2.topic] || 0), 0, 15 / k);
          g.restore();
        }
      }
      g.globalAlpha = 1;
      // ring guides: what each layer is (only when looking at the whole board)
      if (!focus && rel < 1.9) {
        const guide = [[150, "Newest headlines"], [360, "Older headlines"], [470, "Shared names"], [800, "Event families"], [R_RIM, "Contracts · bar = price"]];
        g.font = `500 ${10 / k}px ${css("--mono")}`; g.textAlign = "center"; g.textBaseline = "middle";
        for (const [r, t] of guide) {
          const y = r + 9 / k, w = g.measureText(t.toUpperCase()).width + 12 / k;
          g.fillStyle = "rgba(7,9,11,.82)"; g.fillRect(-w / 2, y - 7 / k, w, 14 / k);
          g.fillStyle = "rgba(154,164,174,.55)"; g.fillText(t.toUpperCase(), 0, y);
        }
        g.textAlign = "left"; g.textBaseline = "alphabetic";
      }
    }

    // ---- edges ----
    const pairPath = (e) => {
      // In orbit, cross-venue pairs travel just outside the rim instead of cutting through the core.
      const R = R_RIM + 52;
      let a0 = Math.atan2(e.a.y, e.a.x), a1 = Math.atan2(e.b.y, e.b.x);
      let d = a1 - a0; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
      g.moveTo(e.a.x, e.a.y); g.lineTo(Math.cos(a0) * R, Math.sin(a0) * R);
      g.arc(0, 0, R, a0, a0 + d, d < 0); g.lineTo(e.b.x, e.b.y);
      return a0 + d / 2;
    };
    for (const e of S.edges) {
      if (!isVisible(e.a) || !isVisible(e.b)) continue;
      if (S.hiddenKinds.has("pair") && e.kind === "pair") continue;
      const both = inFocus(e.a) && inFocus(e.b);
      let al;
      if (e.kind === "link" || e.kind === "name") {
        if (!both) continue;                                  // relevance and name links appear only in focus
        al = S.fade * (e.kind === "link" ? 0.9 : 0.65);
      } else if (e.kind === "member") al = focus ? (both ? 0.75 : 0.3 * dim) : (anyQ ? 0.12 : 0.32);
      else al = focus ? (both ? 0.95 : 0.35 * dim) : (anyQ ? 0.15 : 0.6);
      if (al < 0.01) continue;
      g.globalAlpha = al;
      g.lineWidth = (e.kind === "pair" ? 1.5 : e.kind === "link" ? 0.8 + 2.4 * (e.score || 0) : e.kind === "member" ? 0.9 : 1) / k;
      g.setLineDash(e.kind === "link" ? [6 / k, 5 / k] : e.kind === "name" ? [1.5 / k, 4 / k] : []);
      g.strokeStyle = e.kind === "member" ? tcol(e.a.topic) : e.kind === "pair" ? css("--model") : e.kind === "name" ? "#a9b3bd" : "#c9d3dd";
      g.beginPath();
      let mid = null;
      if (e.kind === "pair" && S.layout === "orbit" && e.a.a != null && e.b.a != null) mid = pairPath(e);
      else {
        g.moveTo(e.a.x, e.a.y);
        if (S.layout === "orbit" && e.kind !== "member") g.quadraticCurveTo((e.a.x + e.b.x) * 0.3, (e.a.y + e.b.y) * 0.3, e.b.x, e.b.y);
        else g.lineTo(e.b.x, e.b.y);
      }
      g.stroke();
      if (e.kind === "pair" && (both || rel > 2.2)) {
        g.setLineDash([]); g.fillStyle = css("--model"); g.font = `600 ${11 / k}px ${css("--mono")}`; g.textAlign = "center";
        const [tx, ty] = mid != null ? [Math.cos(mid) * (R_RIM + 52 + 14 / k), Math.sin(mid) * (R_RIM + 52 + 14 / k)] : [(e.a.x + e.b.x) / 2, (e.a.y + e.b.y) / 2];
        g.fillText(`Δ${(e.gap * 100).toFixed(1)}¢`, tx, ty); g.textAlign = "left";
      }
    }
    g.setLineDash([]); g.globalAlpha = 1;

    // ---- pulses (headline → contract) ----
    S.pulses = S.pulses.filter((p) => now - p.t0 < p.ms);
    for (const p of S.pulses) {
      const t = ((now - p.t0) % 1400) / 1400;
      const e = p.e, cx = S.layout === "orbit" ? (e.a.x + e.b.x) * 0.3 : (e.a.x + e.b.x) / 2, cy = S.layout === "orbit" ? (e.a.y + e.b.y) * 0.3 : (e.a.y + e.b.y) / 2;
      const [from, to] = e.a.kind === "headline" ? [e.a, e.b] : [e.b, e.a];
      const x = (1 - t) * (1 - t) * from.x + 2 * (1 - t) * t * cx + t * t * to.x, y = (1 - t) * (1 - t) * from.y + 2 * (1 - t) * t * cy + t * t * to.y;
      g.fillStyle = css("--news"); g.shadowColor = css("--news"); g.shadowBlur = 12;
      g.beginPath(); g.arc(x, y, 4.5 / Math.sqrt(k), 0, 7); g.fill(); g.shadowBlur = 0;
      if (t > 0.9) { g.strokeStyle = css("--news"); g.lineWidth = 2 / k; g.beginPath(); g.arc(to.x, to.y, 16 + (t - 0.9) * 120, 0, 7); g.stroke(); }
    }

    // ---- price bars outside the rim (orbit): thin, soft, coloured by topic ----
    if (S.layout === "orbit") {
      g.lineCap = "round";
      for (const n of S.nodes) {
        if (n.kind !== "contract" || !isVisible(n)) continue;
        g.globalAlpha = alphaOf(n) * (inFocus(n) ? 0.95 : 0.5);
        g.strokeStyle = tcol(n.topic); g.lineWidth = Math.max(1.6, 2.2 / Math.sqrt(k));
        const r0 = R_RIM + 18, r1 = r0 + Math.max(3, (n.prob || 0) * 90);
        g.beginPath(); g.moveTo(Math.cos(n.a) * r0, Math.sin(n.a) * r0); g.lineTo(Math.cos(n.a) * r1, Math.sin(n.a) * r1); g.stroke();
      }
      g.lineCap = "butt"; g.globalAlpha = 1;
    }

    // ---- nodes ----
    for (const n of S.nodes) {
      if (!isVisible(n)) continue;
      g.globalAlpha = alphaOf(n);
      const hi = S.sel === n || S.hover === n;
      if (n.kind === "contract") drawRing(g, n, k, hi, now);
      else if (n.kind === "event") drawHex(g, n, k, hi);
      else if (n.kind === "headline") drawSquare(g, n, k, hi);
      else if (n.kind === "name") drawDiamond(g, n, k, hi);
    }
    if (S.sel && isVisible(S.sel)) {
      // a slow breathing halo on the selection, so it is easy to find again
      const r = (S.sel.r || 10) + 9 + Math.sin(now / 420) * 2.5;
      g.globalAlpha = 0.55; g.strokeStyle = css("--accent"); g.lineWidth = 1.4 / k;
      g.beginPath(); g.arc(S.sel.x, S.sel.y, r, 0, 7); g.stroke();
      kick(120);
    }
    g.globalAlpha = 1;
    g.restore();
    drawLabels(focus);
    drawMini();
    updateHud();
  }

  // Screen-space labels, placed by priority with collision avoidance, so they never pile up.
  function drawLabels(focus) {
    const g = canvas.getContext("2d");
    const rel = S.cam.k / S.fitK;
    const cands = [];
    for (const n of S.nodes) {
      if (!isVisible(n)) continue;
      const inFocus = focus ? focus.has(n.id) : true;
      const isMatch = S.q && matches(n);
      if (S.q && !isMatch && !(focus && focus.has(n.id))) continue;
      if (focus && !inFocus) continue;
      let p;
      if (n === S.sel) p = 1000; else if (n === S.hover) p = 950;
      else if (focus && inFocus) p = 600;
      else if (isMatch) p = 500;
      else if (n.kind === "event") { if (rel < 1.15) continue; p = 300 + n.n; }
      else if (n.kind === "name") { if (rel < 1.6) continue; p = 220 + n.n_headlines + n.n_contracts; }
      else if (n.kind === "headline") { if (rel < 2.2) continue; p = 200 + (S.adj.get(n.id) || []).length; }
      else { if (rel < 3.2) continue; p = 100 + Math.log10(1 + (n.vol || 0)); }
      const [sx, sy] = toScreen(n);
      if (sx < -40 || sy < -20 || sx > S.W + 40 || sy > S.H + 20) continue;
      cands.push({ n, p, sx, sy });
    }
    cands.sort((a, b) => b.p - a.p);
    // Overlays (legend, minimap, zoom bar, hint) are obstacles: labels never hide under them.
    const sr = stage.getBoundingClientRect();
    const placed = [legend, mini, hud, hint].filter((el) => !el.classList.contains("gone") && el.offsetParent).map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left - sr.left - 4, y: r.top - sr.top - 4, w: r.width + 8, h: r.height + 8 };
    });
    const overlaps = (r) => placed.some((q) => r.x < q.x + q.w && r.x + r.w > q.x && r.y < q.y + q.h && r.y + r.h > q.y);
    let drawn = 0;
    for (const c of cands) {
      if (drawn >= 140) break;
      const n = c.n, big = c.p >= 950;
      g.font = `${n.kind === "event" || big ? 600 : 500} ${big ? 12.5 : 11.5}px ${css("--sans")}`;
      let txt = n.kind === "contract" ? `${n.label} · ${Math.round((n.prob || 0) * 100)}¢` : n.label || "";
      const max = big ? 90 : 54;
      if (txt.length > max) txt = txt.slice(0, max - 1) + "…";
      const w = g.measureText(txt).width + 12, hgt = big ? 20 : 18, off = Math.max(10, (n.r || 9) * S.cam.k) + 6;
      let r = { x: c.sx + off, y: c.sy - hgt / 2, w, h: hgt };
      if (r.x + w > S.W - 4 || overlaps(r)) { const l = { x: c.sx - off - w, y: r.y, w, h: hgt }; if (l.x > 4 && !overlaps(l)) r = l; else if (!big) continue; }
      placed.push(r); drawn++;
      g.fillStyle = big ? "rgba(18,22,27,.95)" : "rgba(7,9,11,.78)";
      g.strokeStyle = big ? css("--accent-line") : "rgba(255,255,255,.06)"; g.lineWidth = 1;
      g.beginPath(); g.roundRect(r.x, r.y, r.w, r.h, 4); g.fill(); g.stroke();
      g.fillStyle = n.kind === "headline" ? "#c9d3dd" : "#e9ebee"; g.textBaseline = "middle";
      g.fillText(txt, r.x + 6, r.y + r.h / 2 + 0.5); g.textBaseline = "alphabetic";
    }
  }

  function drawRing(g, n, k, hi) {
    // sized to the rim spacing (~16 units per contract) so neighbouring rings never overlap
    const r = 6 + Math.min(1.8, Math.log10(1 + (n.vol || 0)) * 0.3);
    n.r = r;
    const col = n.play ? css("--entity") : tcol(n.topic);
    if (k * r < 5 && !hi) {
      // level of detail: far away, a contract is a calm dot in its topic colour
      g.fillStyle = col; g.beginPath(); g.arc(n.x, n.y, r * 0.55, 0, 7); g.fill();
    } else {
      g.fillStyle = css("--bg-2"); g.beginPath(); g.arc(n.x, n.y, r, 0, 7); g.fill();
      g.lineWidth = 2.4; g.strokeStyle = "rgba(255,255,255,.09)"; g.beginPath(); g.arc(n.x, n.y, r - 1.5, 0, 7); g.stroke();
      g.strokeStyle = col; g.lineCap = "round";
      g.beginPath(); g.arc(n.x, n.y, r - 1.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0.01, n.prob || 0)); g.stroke(); g.lineCap = "butt";
      if (k * r > 13) {
        g.fillStyle = "#e9ebee"; g.font = `600 ${Math.max(6, r * 0.78)}px ${css("--mono")}`; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText(String(Math.round((n.prob || 0) * 100)), n.x, n.y + 0.5); g.textAlign = "left"; g.textBaseline = "alphabetic";
      }
    }
    const fam = n.event && S.data.families[n.event];
    if (fam && fam.status === "crossed" && fam.checks.some((c) => c.harder === n.id || c.easier === n.id)) {
      g.strokeStyle = css("--warn"); g.lineWidth = 1.6; g.setLineDash([3, 2]); g.beginPath(); g.arc(n.x, n.y, r + 4, 0, 7); g.stroke(); g.setLineDash([]);
    }
    if (hi) { g.strokeStyle = css("--accent"); g.lineWidth = 2 / k + 1; g.beginPath(); g.arc(n.x, n.y, r + 5, 0, 7); g.stroke(); }
  }
  function drawHex(g, n, k, hi) {
    const r = 14 + Math.min(8, n.n * 0.6); n.r = r;
    g.beginPath();
    for (let i = 0; i < 6; i++) { const a = Math.PI / 6 + (i * Math.PI) / 3; i ? g.lineTo(n.x + r * Math.cos(a), n.y + r * Math.sin(a)) : g.moveTo(n.x + r * Math.cos(a), n.y + r * Math.sin(a)); }
    g.closePath(); g.fillStyle = css("--bg-1"); g.fill();
    g.lineWidth = hi ? 2.6 : 1.8; g.strokeStyle = n.status === "crossed" ? css("--warn") : tcol(n.topic); g.stroke();
    g.fillStyle = n.status === "crossed" ? css("--warn") : "#e9ebee"; g.font = `600 ${r * 0.72}px ${css("--mono")}`; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(String(n.n), n.x, n.y + 0.5); g.textAlign = "left"; g.textBaseline = "alphabetic";
    if (hi) { g.strokeStyle = css("--accent"); g.lineWidth = 1.5; g.beginPath(); g.arc(n.x, n.y, r + 6, 0, 7); g.stroke(); }
  }
  function drawSquare(g, n, k, hi) {
    const links = (S.adj.get(n.id) || []).filter((e) => e.kind === "link").length;
    const s2 = 5 + Math.min(6, links) * 0.9; n.r = s2 + 2;
    const col = n.official ? css("--warn") : css("--news");
    g.shadowColor = col; g.shadowBlur = hi ? 18 : 8;
    g.fillStyle = col;
    g.beginPath(); g.roundRect(n.x - s2, n.y - s2, s2 * 2, s2 * 2, Math.min(3, s2 * 0.35)); g.fill();
    g.shadowBlur = 0;
    if (hi) { g.strokeStyle = css("--accent"); g.lineWidth = 2 / k + 0.8; g.beginPath(); g.roundRect(n.x - s2 - 5, n.y - s2 - 5, s2 * 2 + 10, s2 * 2 + 10, 4); g.stroke(); }
  }
  function drawDiamond(g, n, k, hi) {
    const s = 9; n.r = s;
    g.beginPath(); g.moveTo(n.x, n.y - s); g.lineTo(n.x + s, n.y); g.lineTo(n.x, n.y + s); g.lineTo(n.x - s, n.y); g.closePath();
    g.fillStyle = css("--bg-3"); g.fill(); g.lineWidth = hi ? 2.4 : 1.4; g.strokeStyle = hi ? css("--accent") : "#a9b3bd"; g.stroke();
  }

  function drawMini() {
    const m = mini.getContext("2d"), W = 132, H = 132;
    m.clearRect(0, 0, W, H);
    const ns = S.nodes; if (!ns.length) return;
    const b = bounds(ns), sc = Math.min(W / (b.x1 - b.x0), H / (b.y1 - b.y0));
    const X = (x) => (x - (b.x0 + b.x1) / 2) * sc + W / 2, Y = (y) => (y - (b.y0 + b.y1) / 2) * sc + H / 2;
    for (const n of ns) {
      if (!isVisible(n)) continue;
      m.fillStyle = n.kind === "contract" ? tcol(n.topic) : n.kind === "headline" ? css("--news") : n.kind === "event" ? "#e9ebee" : "#a9b3bd";
      m.fillRect(X(n.x) - 1, Y(n.y) - 1, 2, 2);
    }
    const vw = S.W / S.cam.k, vh = S.H / S.cam.k;
    m.strokeStyle = css("--accent"); m.lineWidth = 1;
    m.strokeRect(X(S.cam.x - vw / 2), Y(S.cam.y - vh / 2), vw * sc, vh * sc);
    mini._map = { b, sc };
  }
  mini.addEventListener("click", (e) => {
    if (!mini._map) return;
    const r = mini.getBoundingClientRect(), { b, sc } = mini._map;
    flyTo({ k: S.cam.k, x: (e.clientX - r.left - 66) / sc + (b.x0 + b.x1) / 2, y: (e.clientY - r.top - 66) / sc + (b.y0 + b.y1) / 2 }, 350);
  });

  // ---------- interaction ----------
  function hit(px, py) {
    let best = null, bd = Infinity;
    for (const n of S.nodes) {
      if (!isVisible(n)) continue;
      const [sx, sy] = toScreen(n);
      const d = Math.hypot(sx - px, sy - py), rad = Math.max(8, (n.r || 9) * S.cam.k) + 4;
      if (d < rad && d < bd) { bd = d; best = n; }
    }
    return best;
  }
  const local = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  // Trackpads send two-finger scrolls as wheel events and pinches as ctrl+wheel. Scroll pans,
  // pinch (or ⌘/Ctrl + scroll) zooms; a notched mouse wheel zooms.
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const [px, py] = local(e);
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? S.H : 1;
    const dx = e.deltaX * unit, dy = e.deltaY * unit;
    const pinch = e.ctrlKey || e.metaKey;
    const notched = !pinch && e.deltaX === 0 && (e.deltaMode !== 0 || (Math.abs(e.deltaY) >= 40 && Number.isInteger(e.deltaY)));
    if (pinch) zoomAt(Math.exp(-dy * 0.011), px, py, false);
    else if (notched || S.wheelZooms) zoomAt(Math.exp(-Math.sign(dy) * Math.min(Math.abs(dy), 120) * 0.0028), px, py, true);
    else panBy(dx, dy);
    hideHint();
  }, { passive: false });

  const pointers = new Map();
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    canvas.focus({ preventScroll: true });
    const [px, py] = local(e);
    pointers.set(e.pointerId, { px, py });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      S.pinch = { d: Math.hypot(a.px - b.px, a.py - b.py) }; S.drag = null; return;
    }
    const n = hit(px, py);
    S.drag = { px, py, lx: px, ly: py, node: S.layout === "constellation" ? n : null, moved: false };
  });
  canvas.addEventListener("pointermove", (e) => {
    const [px, py] = local(e);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { px, py });
    if (S.pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()], d = Math.hypot(a.px - b.px, a.py - b.py);
      zoomAt(d / (S.pinch.d || d), (a.px + b.px) / 2, (a.py + b.py) / 2, false); S.pinch.d = d; return;
    }
    if (S.drag) {
      const ddx = px - S.drag.lx, ddy = py - S.drag.ly;
      S.drag.lx = px; S.drag.ly = py;
      if (!S.drag.moved && Math.abs(px - S.drag.px) + Math.abs(py - S.drag.py) > 4) { S.drag.moved = true; tip.style.display = "none"; hideHint(); }
      if (!S.drag.moved) return;
      canvas.style.cursor = "grabbing";
      if (S.drag.node) { S.drag.node.x += ddx / S.cam.k; S.drag.node.y += ddy / S.cam.k; S.drag.node.pinned = true; draw(); }
      else panBy(-ddx, -ddy);
      return;
    }
    const n = hit(px, py);
    if (n !== S.hover) { S.hover = n; draw(); }
    canvas.style.cursor = n ? "pointer" : "grab";
    if (n) {
      tip.replaceChildren(tipText(n));
      tip.style.display = "block"; tip.style.left = `${Math.min(px + 14, S.W - 300)}px`; tip.style.top = `${Math.max(4, py - 40)}px`;
    } else tip.style.display = "none";
  });
  const endPointer = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) S.pinch = null;
    if (!S.drag) return;
    const d = S.drag; S.drag = null;
    canvas.style.cursor = "grab";
    if (d.moved || e.type === "pointercancel") return;
    const [px, py] = local(e);
    select(hit(px, py), false);
  };
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("pointerleave", () => { if (S.hover && !S.drag) { S.hover = null; tip.style.display = "none"; draw(); } });
  canvas.addEventListener("dblclick", (e) => {
    const [px, py] = local(e), n = hit(px, py);
    if (n) { select(n, false); focusNode(n); }
    else zoomAt(e.shiftKey ? 0.5 : 2, px, py, true);
  });
  canvas.addEventListener("keydown", (e) => {
    const step = 90;
    if (e.key === "+" || e.key === "=") zoomBy(1.5);
    else if (e.key === "-" || e.key === "_") zoomBy(1 / 1.5);
    else if (e.key === "ArrowLeft") panBy(-step, 0);
    else if (e.key === "ArrowRight") panBy(step, 0);
    else if (e.key === "ArrowUp") panBy(0, -step);
    else if (e.key === "ArrowDown") panBy(0, step);
    else if (e.key.toLowerCase() === "f" || e.key === "0") fit(true);
    else if (e.key === "Escape") { select(null); S.tour = null; tourBtn.textContent = "Tour ▸"; }
    else return;
    e.preventDefault();
  });
  function tipText(n) {
    if (n.kind === "contract") return `${n.label} · ${pct(n.prob)}${n.move != null ? ` (${pts(n.move)} 24h)` : ""} · ${n.venue}`;
    if (n.kind === "event") return `${n.label} · ${n.n} contracts · ${n.family}${n.status === "crossed" ? " · CROSSED" : ""}`;
    if (n.kind === "headline") return `${n.label} — ${n.source}, ${ago(n.ts)}`;
    return `${n.label} · ${n.n_headlines} headlines · ${n.n_contracts} contracts`;
  }

  function select(n, fly = true) {
    S.sel = n || null;
    traceBtn.disabled = !(n && n.kind === "headline");
    focusBtn.disabled = !n;
    if (n && fly) focusNode(n);
    paintInspector(); draw();
  }

  function trace() {
    if (!S.sel || S.sel.kind !== "headline") return;
    const es = (S.adj.get(S.sel.id) || []).filter((e) => e.kind === "link");
    const t0 = performance.now();
    S.pulses = es.map((e, i) => ({ e, t0: t0 + i * 120, ms: 4200 }));
    kick(4600);
  }

  // ---------- tour ----------
  function tourStops() {
    const fam = S.data.families;
    const evs = S.nodes.filter((n) => n.kind === "event");
    const crossed = evs.filter((n) => fam[n.id]?.status === "crossed");
    const largest = evs.filter((n) => !crossed.includes(n)).sort((a, b) => b.n - a.n).slice(0, 5);
    const names = S.nodes.filter((n) => n.kind === "name").sort((a, b) => (b.n_headlines + b.n_contracts) - (a.n_headlines + a.n_contracts)).slice(0, 4);
    const pairs = S.edges.filter((e) => e.kind === "pair").sort((a, b) => b.gap - a.gap).slice(0, 3).map((e) => e.a);
    return [...crossed, ...largest, ...names, ...pairs];
  }
  function tourStep() {
    if (!S.data) return;
    if (!S.tour) S.tour = { stops: tourStops(), i: -1 };
    S.tour.i += 1;
    if (S.tour.i >= S.tour.stops.length) { S.tour = null; tourBtn.textContent = "Tour ▸"; select(null); fit(true); return; }
    tourBtn.textContent = `Tour ${S.tour.i + 1}/${S.tour.stops.length} ▸`;
    select(S.tour.stops[S.tour.i]);
  }

  // ---------- legend ----------
  function paintLegend() {
    const kinds = [["contract", "Contracts", "dot or ring in topic colour; ring arc and outer bar = price"], ["event", "Events", "hexagon: venue's family"], ["headline", "Headlines", "square: blue = outlet, gold = official; bigger = more links; inner rings = newer"],
      ["name", "Names", "diamond: shared entity"], ["pair", "Cross-venue", "teal arc outside the rim: unverified pair"]];
    const row = (on, label, hint, onclick, swatch) => h("button", { type: "button", class: `gx-leg ${on ? "" : "off"}`, onclick, "aria-pressed": String(on), title: hint || label },
      swatch, h("span", null, label));
    const toggle = h("button", { type: "button", class: "gx-leg-toggle", "aria-expanded": String(!S.legendClosed),
      onclick: () => { S.legendClosed = !S.legendClosed; try { localStorage.setItem("resolv:gx-legend", S.legendClosed ? "closed" : "open"); } catch { /* ignore */ } paintLegend(); draw(); } },
      S.legendClosed ? "Legend ▸" : "Legend ▾");
    if (S.legendClosed) { legend.replaceChildren(toggle); return; }
    legend.replaceChildren(toggle,
      h("div", { class: "tiny dim upper" }, "Marks"),
      ...kinds.map(([k, l, hint]) => row(!S.hiddenKinds.has(k), l, hint, () => { S.hiddenKinds.has(k) ? S.hiddenKinds.delete(k) : S.hiddenKinds.add(k); paintLegend(); draw(); },
        h("i", { class: `gx-sw ${k}` }))),
      h("div", { class: "tiny dim upper", style: { marginTop: "6px" } }, "Topics · click to isolate"),
      ...(S.data?.topics || []).map((t) => row(!S.topic || S.topic === t, t, "", () => { S.topic = S.topic === t ? null : t; paintLegend(); fit(true); },
        h("i", { class: "gx-sw", style: { background: tcol(t) } }))));
  }

  // ---------- inspector ----------
  function linksOf(n, kind) { return (S.adj.get(n.id) || []).filter((e) => e.kind === kind).map((e) => ({ e, o: e.a === n ? e.b : e.a })); }
  const nodeBtn = (o, extra) => h("button", { type: "button", class: "gx-item", onclick: () => select(o) },
    o.kind === "contract" ? venueChip(o.venue) : h("i", { class: `gx-sw ${o.kind}` }), h("span", { class: "ellipsis" }, o.label), extra || null);

  function paintInspector() {
    const n = S.sel;
    const body = [];
    if (!S.data) { inspector.replaceChildren(h("div", { class: "panel-b dim" }, "Building the board…")); return; }
    if (!n) {
      const fam = S.data.families;
      const crossed = S.nodes.filter((x) => x.kind === "event" && fam[x.id]?.status === "crossed");
      const big = S.nodes.filter((x) => x.kind === "event").sort((a, b) => b.n - a.n).slice(0, 6);
      const hot = S.nodes.filter((x) => x.kind === "headline").map((x) => [x, linksOf(x, "link").length]).sort((a, b) => b[1] - a[1]).slice(0, 6);
      body.push(h("h3", null, "The board"),
        h("p", { class: "small muted" }, S.data.note),
        h("p", { class: "small muted" }, "Click a mark to inspect it; double-click it (or press ", h("b", null, "Focus"), ") to frame it with its connections. Drag or two-finger scroll to move, pinch or ⌘ + scroll to zoom, double-click empty space to zoom in. ", h("b", null, "F"), " fits, arrows move, ", h("b", null, "Esc"), " clears."),
        crossed.length ? h("div", { class: "gx-sec" }, h("div", { class: "tiny upper", style: { color: "var(--warn)" } }, `Crossed books (${crossed.length})`), ...crossed.map((x) => nodeBtn(x))) : null,
        h("div", { class: "gx-sec" }, h("div", { class: "tiny dim upper" }, "Largest families"), ...big.map((x) => nodeBtn(x, h("span", { class: "dim mono small" }, String(x.n))))),
        h("div", { class: "gx-sec" }, h("div", { class: "tiny dim upper" }, "Most-linked headlines"), ...hot.map(([x, c]) => nodeBtn(x, h("span", { class: "dim mono small" }, String(c))))));
    } else if (n.kind === "contract") {
      const fam = n.event ? S.data.families[n.event] : null;
      const evNode = n.event && S.byId.get(n.event);
      const hl = linksOf(n, "link").sort((a, b) => b.e.score - a.e.score);
      const names = linksOf(n, "name"), pairs = linksOf(n, "pair");
      body.push(h("div", { class: "row wrap" }, venueChip(n.venue), h("span", { class: "chip ghost", style: { color: tcol(n.topic), borderColor: tcol(n.topic) } }, n.topic),
        n.play ? h("span", { class: "chip ghost" }, "PLAY $") : null),
        h("h3", null, n.title),
        h("div", { class: "row", style: { gap: "16px", alignItems: "baseline" } }, h("span", { class: "bigprob", style: { fontSize: "28px" } }, pct(n.prob)),
          h("span", { class: `chg ${dirClass(n.move)}` }, n.move == null ? "" : `${pts(n.move)} 24h`)),
        h("dl", { class: "kv" }, h("dt", null, "Bid / ask"), h("dd", null, `${pct(n.bid)} / ${pct(n.ask)}`), h("dt", null, "24h volume"), h("dd", null, compact(n.vol)),
          h("dt", null, "Fetched"), h("dd", null, dt(n.fetched_at, { second: "2-digit" }))),
        h("a", { class: "btn sm", href: marketHref(n.id) }, "Open market →"),
        evNode ? h("div", { class: "gx-sec" }, h("div", { class: "tiny dim upper" }, "Family"), nodeBtn(evNode, h("span", { class: "dim small" }, fam?.type || ""))) : null,
        pairs.length ? h("div", { class: "gx-sec" }, h("div", { class: "tiny upper", style: { color: "var(--model)" } }, "Cross-venue pair (unverified)"),
          ...pairs.map(({ e, o }) => nodeBtn(o, h("span", { class: "mono small" }, `${pct(o.prob)} · Δ${(e.gap * 100).toFixed(1)}`)))) : null,
        h("div", { class: "gx-sec" }, h("div", { class: "tiny dim upper" }, `Linked headlines (${hl.length}) · relevance, not weight`),
          ...(hl.length ? hl.map(({ e, o }) => h("div", null, nodeBtn(o, h("span", { class: "score" }, e.score.toFixed(2))), h("div", { class: "reasons", style: { paddingLeft: "24px" } }, (e.reasons || []).join(" · "))))
            : [h("div", { class: "dim small" }, "None in the current 72-hour window.")])),
        names.length ? h("div", { class: "gx-sec" }, h("div", { class: "tiny dim upper" }, "Names"), h("div", { class: "row wrap" }, ...names.map(({ o }) => h("button", { type: "button", class: "chip ghost", onclick: () => select(o) }, o.label)))) : null);
    } else if (n.kind === "event") {
      body.push(...familyPane(n));
    } else if (n.kind === "headline") {
      const cs = linksOf(n, "link").sort((a, b) => b.e.score - a.e.score);
      body.push(h("div", { class: "row wrap" }, h("span", { class: n.official ? "chip accent" : "chip ghost" }, n.official ? "OFFICIAL" : "OUTLET"), h("span", { class: "dim small" }, n.source)),
        h("h3", null, n.label),
        h("div", { class: "dim small mono" }, `${dt(n.ts)} · ${ago(n.ts)}`),
        h("div", { class: "row" }, ext(n.url, h("span", { class: "btn sm" }, "Read at source ↗")), h("button", { class: "btn sm", type: "button", onclick: trace }, "Trace links")),
        h("div", { class: "gx-sec" }, h("div", { class: "tiny dim upper" }, `Matched contracts (${cs.length})`),
          ...cs.map(({ e, o }) => h("div", null, nodeBtn(o, h("span", { class: "mono small" }, `${pct(o.prob)} · ${e.score.toFixed(2)}`)), h("div", { class: "reasons", style: { paddingLeft: "24px" } }, (e.reasons || []).join(" · "))))),
        h("p", { class: "small dim" }, "Matched by shared entities, wording and topic. Whether this article moved any price is not established here."));
    } else if (n.kind === "name") {
      const hs = linksOf(n, "name").filter((x) => x.o.kind === "headline"), cs = linksOf(n, "name").filter((x) => x.o.kind === "contract");
      body.push(h("div", { class: "chip ghost" }, "NAME"), h("h3", null, n.label),
        h("p", { class: "small muted" }, "A dictionary entity that appears in both a headline and a contract on this board. A reading aid with no weight."),
        h("div", { class: "gx-sec" }, h("div", { class: "tiny dim upper" }, `Headlines (${hs.length})`), ...hs.slice(0, 12).map(({ o }) => nodeBtn(o))),
        h("div", { class: "gx-sec" }, h("div", { class: "tiny dim upper" }, `Contracts (${cs.length})`), ...cs.slice(0, 16).map(({ o }) => nodeBtn(o, h("span", { class: "mono small" }, pct(o.prob))))));
    }
    if (n) body.unshift(h("button", { class: "btn sm ghost", type: "button", onclick: () => select(null), style: { alignSelf: "flex-start" } }, "← Board"));
    inspector.replaceChildren(h("div", { class: "panel-b col" }, body));
  }

  function familyPane(n) {
    const f = S.data.families[n.id];
    const label = { ladder: "LADDER", ladders: `${f.ladders?.length || 0} LADDERS`, set: f.exclusive ? "EXCLUSIVE SET" : "SET" }[f.type] || f.type.toUpperCase();
    const out = [h("div", { class: "row wrap" }, venueChip(n.venue), h("span", { class: "chip ghost" }, label),
      f.status === "crossed" ? h("span", { class: "chip warn" }, "CROSSED BOOK") : f.status === "soft" ? h("span", { class: "chip ghost" }, "SOFT ORDER") : f.status === "ordered" ? h("span", { class: "chip live" }, "ORDERED") : null),
      h("h3", null, n.label)];
    if (f.type === "ladder") out.push(...ladderBlock(f, n, null));
    else if (f.type === "ladders") {
      const subs = [...f.ladders].sort((a, b) => (b.status === "crossed") - (a.status === "crossed"));
      subs.forEach((sub) => out.push(h("div", { class: "gx-sec" }, ...ladderBlock(sub, n, sub.template))));
      out.push(h("p", { class: "small dim" }, "This venue event holds several questions (for example one ladder per player); each is analysed on its own."));
    } else {
      out.push(barsFor(f.points, f, n));
      if (f.sum_mid != null) out.push(h("dl", { class: "kv" }, h("dt", null, "Σ midpoints"), h("dd", null, f.sum_mid.toFixed(3)),
        h("dt", null, "Σ asks (buy every outcome)"), h("dd", null, f.sum_ask == null ? "—" : f.sum_ask.toFixed(3)),
        h("dt", null, "Σ bids"), h("dd", null, f.sum_bid == null ? "—" : f.sum_bid.toFixed(3))),
        f.note ? h("p", { class: "small dim" }, f.note) : null);
    }
    return out;
  }

  function barsFor(points, f, n) {
    return h("div", { class: "gx-bars" }, points.slice(0, 24).map((p) => {
      const node = S.byId.get(p.id);
      const label = f.type === "ladder" ? `${f.direction === "above" ? "≥" : "≤"} ${fmtX(p.x)}` : (p.label || "").slice(0, 28);
      const crossed = f.checks?.some((c) => c.kind === "crossed" && (c.harder === p.id || c.easier === p.id));
      return h("button", { type: "button", class: "gx-bar", onclick: () => node && select(node), title: `${pct(p.prob)} (bid ${pct(p.bid)}, ask ${pct(p.ask)})` },
        h("span", { class: "ellipsis" }, label),
        h("span", { class: "gx-track" },
          h("i", { class: "fill", style: { width: `${(p.prob || 0) * 100}%`, background: crossed ? "var(--warn)" : tcol(n.topic) } }),
          p.bid != null && p.ask != null ? h("i", { class: "whisker", style: { left: `${p.bid * 100}%`, width: `${Math.max(0.6, (p.ask - p.bid) * 100)}%` } }) : null,
          f.type === "ladder" ? h("i", { class: "fit", style: { left: `${p.fit * 100}%` } }) : null),
        h("span", { class: "mono small r" }, pct(p.prob)));
    }));
  }

  function ladderBlock(f, n, title) {
    const q = f.quantiles;
    const fq = (x) => x.value != null ? fmtX(x.value) : x.span ? `${fmtX(x.span[0])}–${fmtX(x.span[1])}` : `${x.bound} ${fmtX(x.x)}`;
    const out = [];
    if (title) out.push(h("div", { class: "row" }, h("span", { class: "small", style: { fontWeight: 600 } }, title),
      f.status === "crossed" ? h("span", { class: "chip warn" }, "CROSSED") : null));
    out.push(barsFor(f.points, f, n),
      h("dl", { class: "kv" },
        h("dt", null, "Implied median"), h("dd", null, fq(q.q50)),
        h("dt", null, "25% – 75%"), h("dd", null, `${fq(q.q25)} – ${fq(q.q75)}`),
        h("dt", null, "10% – 90%"), h("dd", null, `${fq(q.q10)} – ${fq(q.q90)}`)));
    if (!title) out.push(h("p", { class: "small dim" }, "Read off a monotone curve fitted to the midpoints (teal ticks), not the raw prices, which can be out of order. ‘below/above X’ means the point lies outside the strikes listed."));
    if (f.checks.length) out.push(...f.checks.slice(0, 4).map((c) => h("div", { class: "small", style: { color: c.kind === "crossed" ? "var(--warn)" : "var(--fg-2)" } },
      `${c.kind === "crossed" ? "Crossed" : "Soft"}: ${c.detail}`)));
    if (f.checks.length && !title) out.push(h("p", { class: "small dim" }, "A harder target can never be worth more than an easier one. Crossed means the book itself contradicts that; soft means only displayed prices disagree, which the spread can explain. A candidate to review, not risk-free."));
    return out;
  }
  const fmtX = (x) => (Math.abs(x) >= 1e9 ? `${(x / 1e9).toFixed(2)}B` : Math.abs(x) >= 1e6 ? `${(x / 1e6).toFixed(2)}M` : Math.abs(x) >= 1e4 ? x.toLocaleString(undefined, { maximumFractionDigits: 0 }) : String(+x.toFixed(3)));

  // ---------- lifecycle ----------
  const ro = new ResizeObserver(() => { const first = !S.W; size(); if (first) fit(false); draw(); });
  ro.observe(stage);
  load(false);
  const timer = setInterval(() => { if (document.visibilityState === "visible" && !S.drag) load(true); }, 60000);
  return () => {
    ctl.abort(); clearInterval(timer); ro.disconnect(); cancelAnimationFrame(raf);
  };
}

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
    cam: { k: 1, x: 0, y: 0 }, fitK: 1, sel: null, hover: null, q: "", hiddenKinds: new Set(), topic: null,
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
  const stage = h("div", { class: "gx-stage" }, canvas, tip, legend, mini, h("div", { class: "gx-zoom" },
    h("button", { class: "btn sm", type: "button", "aria-label": "Zoom in", onclick: () => zoomBy(1.4) }, "+"),
    h("button", { class: "btn sm", type: "button", "aria-label": "Zoom out", onclick: () => zoomBy(1 / 1.4) }, "−"),
    h("button", { class: "btn sm", type: "button", onclick: () => fit(true) }, "Fit")));
  const search = h("input", { class: "inp", type: "search", placeholder: "Search the graph…", style: { width: "220px" }, "aria-label": "Search the graph" });
  search.addEventListener("input", () => { S.q = search.value.trim().toLowerCase(); draw(); });
  const layoutSeg = h("div", { class: "seg", role: "group", "aria-label": "Layout" }, [["orbit", "Orbit"], ["constellation", "Constellation"]].map(([k, l]) =>
    h("button", { type: "button", class: k === S.layout ? "on" : "", onclick: (e) => { setLayout(k); layoutSeg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === e.target)); } }, l)));
  const tourBtn = h("button", { class: "btn", type: "button", onclick: () => tourStep() }, "Tour ▸");
  const traceBtn = h("button", { class: "btn", type: "button", onclick: () => trace(), disabled: true, title: "Animate a headline's links to the contracts it is matched to" }, "Trace links");
  const asOf = h("span", { class: "dim small mono" });

  mount(root,
    h("div", { class: "page-head", style: { marginBottom: "10px" } }, h("div", null, h("h1", null, "Evidence graph"),
      h("div", { class: "sub" }, "The live board as a picture: contracts, the event families they belong to, the headlines matched to them and the names they share. Nothing here is modelled; links are relevance, not weight.")),
      h("div", { class: "row", style: { marginLeft: "auto" } }, asOf)),
    h("div", { class: "gx-toolbar" }, layoutSeg, search, tourBtn, traceBtn, h("span", { class: "grow" }), counters),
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
    placeRing(hls, 260, (n) => neighbors(n, ["contract"]), meanAngle, 0.055, [150, 260, 360]);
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
  function bounds(ns) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    ns.forEach((n) => { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y); });
    const pad = S.layout === "orbit" ? 250 : 80;
    return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
  }
  function fit(animate) {
    const ns = visibleNodes();
    if (!ns.length || !S.W) return;
    const b = bounds(ns);
    const k = Math.min(S.W / (b.x1 - b.x0), S.H / (b.y1 - b.y0));
    S.fitK = k;
    const target = { k, x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
    animate ? flyTo(target) : (S.cam = target, draw());
  }
  function flyTo(t, ms = 650) {
    S.fly = { from: { ...S.cam }, to: t, t0: performance.now(), ms };
    kick(ms + 50);
  }
  function focusNode(n, kMin = 2.2) {
    flyTo({ k: Math.max(S.cam.k, S.fitK * kMin), x: n.x, y: n.y });
  }
  function zoomBy(f, cx = S.W / 2, cy = S.H / 2) {
    const k = Math.max(S.fitK * 0.9, Math.min(S.fitK * 16, S.cam.k * f));
    const wx = S.cam.x + (cx - S.W / 2) / S.cam.k, wy = S.cam.y + (cy - S.H / 2) / S.cam.k;
    S.cam = { k, x: wx - (cx - S.W / 2) / k, y: wy - (cy - S.H / 2) / k };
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
    if (S.fly) {
      const t = Math.min(1, (now - S.fly.t0) / S.fly.ms), e = 1 - Math.pow(1 - t, 3);
      const { from, to } = S.fly;
      S.cam = { k: from.k * Math.pow(to.k / from.k, e), x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e };
      if (t >= 1) S.fly = null;
    }
    draw(now);
    if (now < S.animUntil || S.fly || S.pulses.length) raf = requestAnimationFrame(frame);
  }

  function draw(now = performance.now()) {
    if (!S.W || !S.nodes.length) return;
    const g = canvas.getContext("2d");
    g.clearRect(0, 0, S.W, S.H);
    const k = S.cam.k, focus = focusSet(), anyQ = !!S.q;
    const alphaOf = (n) => (focus ? (focus.has(n.id) ? 1 : 0.1) : anyQ ? (matches(n) ? 1 : 0.1) : 1);
    g.save();
    g.translate(S.W / 2, S.H / 2); g.scale(k, k); g.translate(-S.cam.x, -S.cam.y);
    // orbit decorations
    if (S.layout === "orbit") {
      g.lineWidth = 1 / k;
      [150, 260, 360, 470, 800, R_RIM].forEach((r, i) => { g.strokeStyle = i === 5 ? "rgba(255,255,255,.06)" : "rgba(255,255,255,.025)"; g.beginPath(); g.arc(0, 0, r, 0, 7); g.stroke(); });
      for (const s of S.sectors || []) {
        if (S.topic && s.topic !== S.topic) continue;
        g.strokeStyle = tcol(s.topic); g.globalAlpha = 0.55; g.lineWidth = 4 / Math.sqrt(k);
        g.beginPath(); g.arc(0, 0, R_RIM + 128, s.a0, Math.max(s.a0 + 0.01, s.a1)); g.stroke(); g.globalAlpha = 1;
        const am = (s.a0 + s.a1) / 2, lx = Math.cos(am) * (R_RIM + 158), ly = Math.sin(am) * (R_RIM + 158);
        g.fillStyle = tcol(s.topic); g.font = `600 ${13 / Math.sqrt(k)}px ${css("--mono")}`; g.textAlign = "center"; g.textBaseline = "middle";
        if (s.a1 - s.a0 > 0.12) g.fillText(s.topic.toUpperCase(), lx, ly);
      }
      g.textAlign = "left"; g.textBaseline = "alphabetic";
      g.fillStyle = "rgba(77,139,224,.07)"; g.beginPath(); g.arc(0, 0, 370, 0, 7); g.fill();
    }
    // edges
    for (const e of S.edges) {
      if (!isVisible(e.a) || !isVisible(e.b)) continue;
      if (S.hiddenKinds.has("pair") && e.kind === "pair") continue;
      const al = Math.min(alphaOf(e.a), alphaOf(e.b));
      const strong = focus && al === 1;
      // Relevance links and name edges recede until something is focused, so the board stays legible.
      g.globalAlpha = al * (e.kind === "member" ? 0.5 : e.kind === "link" ? (strong ? 0.9 : focus ? 0 : 0.07) : e.kind === "pair" ? 0.95 : (strong ? 0.7 : focus ? 0 : 0.1));
      g.lineWidth = (e.kind === "pair" ? 1.8 : e.kind === "link" ? 0.6 + 2.2 * (e.score || 0) : 0.8) / k;
      g.setLineDash(e.kind === "link" ? [6 / k, 5 / k] : e.kind === "name" ? [1.5 / k, 4 / k] : []);
      g.strokeStyle = e.kind === "member" ? tcol(e.a.topic) : e.kind === "pair" ? css("--model") : e.kind === "name" ? css("--entity") : "#b9c3cc";
      g.beginPath(); g.moveTo(e.a.x, e.a.y);
      if (S.layout === "orbit" && e.kind !== "member") g.quadraticCurveTo((e.a.x + e.b.x) * 0.3, (e.a.y + e.b.y) * 0.3, e.b.x, e.b.y);
      else g.lineTo(e.b.x, e.b.y);
      g.stroke();
      if (e.kind === "pair" && k > 0.5 && al === 1) {
        g.setLineDash([]); g.fillStyle = css("--model"); g.font = `600 ${11 / k}px ${css("--mono")}`;
        g.fillText(`Δ${(e.gap * 100).toFixed(1)}`, (e.a.x + e.b.x) / 2 + 4 / k, (e.a.y + e.b.y) / 2 - 4 / k);
      }
    }
    g.setLineDash([]); g.globalAlpha = 1;
    // pulses (headline → contract)
    const tnow = now;
    S.pulses = S.pulses.filter((p) => tnow - p.t0 < p.ms);
    for (const p of S.pulses) {
      const t = ((tnow - p.t0) % 1400) / 1400;
      const e = p.e, cx = S.layout === "orbit" ? (e.a.x + e.b.x) * 0.3 : (e.a.x + e.b.x) / 2, cy = S.layout === "orbit" ? (e.a.y + e.b.y) * 0.3 : (e.a.y + e.b.y) / 2;
      const [from, to] = e.a.kind === "headline" ? [e.a, e.b] : [e.b, e.a];
      const x = (1 - t) * (1 - t) * from.x + 2 * (1 - t) * t * cx + t * t * to.x, y = (1 - t) * (1 - t) * from.y + 2 * (1 - t) * t * cy + t * t * to.y;
      g.fillStyle = css("--news"); g.shadowColor = css("--news"); g.shadowBlur = 12;
      g.beginPath(); g.arc(x, y, 4.5 / Math.sqrt(k), 0, 7); g.fill(); g.shadowBlur = 0;
      if (t > 0.9) { g.strokeStyle = css("--news"); g.lineWidth = 2 / k; g.beginPath(); g.arc(to.x, to.y, 16 + (t - 0.9) * 120, 0, 7); g.stroke(); }
    }
    // price bars outside the rim (orbit)
    if (S.layout === "orbit") {
      for (const n of S.nodes) {
        if (n.kind !== "contract" || !isVisible(n)) continue;
        g.globalAlpha = alphaOf(n) * 0.85; g.strokeStyle = tcol(n.topic); g.lineWidth = 3.2;
        const r0 = R_RIM + 18, r1 = r0 + Math.max(2, (n.prob || 0) * 92);
        g.beginPath(); g.moveTo(Math.cos(n.a) * r0, Math.sin(n.a) * r0); g.lineTo(Math.cos(n.a) * r1, Math.sin(n.a) * r1); g.stroke();
      }
      g.globalAlpha = 1;
    }
    // nodes
    const labelK = 1.1;
    for (const n of S.nodes) {
      if (!isVisible(n)) continue;
      const al = alphaOf(n); g.globalAlpha = al;
      const sel = S.sel === n, hov = S.hover === n;
      if (n.kind === "contract") drawRing(g, n, k, sel || hov);
      else if (n.kind === "event") drawHex(g, n, k, sel || hov);
      else if (n.kind === "headline") drawSquare(g, n, k, sel || hov);
      else if (n.kind === "name") drawDiamond(g, n, k, sel || hov);
      // Contracts sit shoulder to shoulder on the rim: label them only when hovered, selected or zoomed far in.
      const showLabel = sel || hov || (n.kind !== "contract" && ((al === 1 && focus) || k > labelK * S.fitK * 2.2 || (S.q && matches(n) && al === 1)))
        || k > S.fitK * 5;
      if (showLabel) {
        g.fillStyle = n.kind === "headline" ? "#d7dde4" : "#e9ebee"; g.font = `${n.kind === "event" ? 600 : 500} ${11.5 / k}px ${css("--sans")}`;
        const txt = (n.label || "").length > 64 ? n.label.slice(0, 63) + "…" : n.label;
        g.fillText(txt, n.x + 14 / Math.sqrt(k) + 6, n.y + 4 / k);
      }
    }
    g.globalAlpha = 1;
    g.restore();
    drawMini();
  }

  function drawRing(g, n, k, hi) {
    const r = 9 + Math.min(6, Math.log10(1 + (n.vol || 0)) * 0.9);
    n.r = r;
    g.fillStyle = css("--bg-2"); g.beginPath(); g.arc(n.x, n.y, r, 0, 7); g.fill();
    g.lineWidth = 2.4; g.strokeStyle = "rgba(255,255,255,.09)"; g.beginPath(); g.arc(n.x, n.y, r - 1.5, 0, 7); g.stroke();
    g.strokeStyle = n.play ? css("--entity") : tcol(n.topic);
    g.beginPath(); g.arc(n.x, n.y, r - 1.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (n.prob || 0)); g.stroke();
    const fam = n.event && S.data.families[n.event];
    if (fam && fam.status === "crossed" && fam.checks.some((c) => c.harder === n.id || c.easier === n.id)) {
      g.strokeStyle = css("--warn"); g.lineWidth = 1.6; g.setLineDash([3, 2]); g.beginPath(); g.arc(n.x, n.y, r + 4, 0, 7); g.stroke(); g.setLineDash([]);
    }
    if (hi) { g.strokeStyle = css("--accent"); g.lineWidth = 2 / k + 1; g.beginPath(); g.arc(n.x, n.y, r + 6, 0, 7); g.stroke(); }
    if (k * r > 13) {
      g.fillStyle = "#e9ebee"; g.font = `600 ${Math.max(6, r * 0.78)}px ${css("--mono")}`; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(String(Math.round((n.prob || 0) * 100)), n.x, n.y + 0.5); g.textAlign = "left"; g.textBaseline = "alphabetic";
    }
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
    const s = 8; n.r = s + 2;
    g.fillStyle = css("--news"); g.globalAlpha *= 0.95;
    g.fillRect(n.x - s, n.y - s, s * 2, s * 2);
    if (n.official) { g.strokeStyle = css("--warn"); g.lineWidth = 1.6; g.strokeRect(n.x - s - 2.5, n.y - s - 2.5, s * 2 + 5, s * 2 + 5); }
    if (hi) { g.strokeStyle = css("--accent"); g.lineWidth = 2; g.strokeRect(n.x - s - 5, n.y - s - 5, s * 2 + 10, s * 2 + 10); }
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
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); const r = canvas.getBoundingClientRect(); zoomBy(Math.exp(-e.deltaY * 0.0016), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  canvas.addEventListener("mousedown", (e) => {
    const r = canvas.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    const n = hit(px, py);
    S.drag = { px, py, cam: { ...S.cam }, node: S.layout === "constellation" ? n : null, moved: false };
  });
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  function onMove(e) {
    const r = canvas.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    if (S.drag) {
      const dx = px - S.drag.px, dy = py - S.drag.py;
      if (Math.abs(dx) + Math.abs(dy) > 3) S.drag.moved = true;
      if (S.drag.node) { S.drag.node.x += (e.movementX || 0) / S.cam.k; S.drag.node.y += (e.movementY || 0) / S.cam.k; S.drag.node.pinned = true; }
      else S.cam = { ...S.drag.cam, x: S.drag.cam.x - dx / S.cam.k, y: S.drag.cam.y - dy / S.cam.k };
      draw(); return;
    }
    if (px < 0 || py < 0 || px > S.W || py > S.H) { if (S.hover) { S.hover = null; tip.style.display = "none"; draw(); } return; }
    const n = hit(px, py);
    if (n !== S.hover) { S.hover = n; draw(); }
    canvas.style.cursor = n ? "pointer" : "grab";
    if (n) {
      tip.replaceChildren(tipText(n));
      tip.style.display = "block"; tip.style.left = `${Math.min(px + 14, S.W - 300)}px`; tip.style.top = `${Math.max(4, py - 40)}px`;
    } else tip.style.display = "none";
  }
  function onUp(e) {
    if (!S.drag) return;
    const d = S.drag; S.drag = null;
    if (d.moved) return;
    const r = canvas.getBoundingClientRect();
    const n = hit(e.clientX - r.left, e.clientY - r.top);
    select(n, false);
  }
  canvas.addEventListener("dblclick", (e) => {
    const r = canvas.getBoundingClientRect(), n = hit(e.clientX - r.left, e.clientY - r.top);
    if (n) { select(n, false); focusNode(n, 3.5); } else { select(null); fit(true); }
  });
  canvas.addEventListener("keydown", (e) => {
    if (e.key === "+" || e.key === "=") zoomBy(1.4);
    else if (e.key === "-") zoomBy(1 / 1.4);
    else if (e.key.toLowerCase() === "f") { select(null); fit(true); }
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
    const kinds = [["contract", "Contracts", "ring: arc = price"], ["event", "Events", "hexagon: venue's family"], ["headline", "Headlines", "square: gold frame = official"],
      ["name", "Names", "diamond: shared entity"], ["pair", "Cross-venue", "teal: unverified pair"]];
    const row = (on, label, hint, onclick, swatch) => h("button", { type: "button", class: `gx-leg ${on ? "" : "off"}`, onclick, "aria-pressed": String(on), title: hint || label },
      swatch, h("span", null, label));
    const toggle = h("button", { type: "button", class: "gx-leg-toggle", "aria-expanded": String(!S.legendClosed),
      onclick: () => { S.legendClosed = !S.legendClosed; paintLegend(); } }, S.legendClosed ? "Legend ▸" : "Legend ▾");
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
        h("p", { class: "small muted" }, "Click any mark to inspect it, double-click to fly to it, scroll to zoom, drag to pan. ", h("b", null, "F"), " fits, ", h("b", null, "Esc"), " clears."),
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
    window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp);
  };
}

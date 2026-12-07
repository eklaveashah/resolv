// Canvas probability chart with crosshair, hover tooltip and news annotations.
// Points: [{t, p}] (epoch s, prob). Markers: [{t, title, source, url}].
import { dt, pct } from "./core.js";

const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

export function probChart(wrap, { points, markers = [], model = null, onMarker } = {}) {
  const canvas = document.createElement("canvas");
  const tip = document.createElement("div");
  tip.className = "tip";
  wrap.replaceChildren(canvas, tip);
  canvas.setAttribute("role", "img");
  const last = points.length ? points[points.length - 1] : null;
  canvas.setAttribute("aria-label", last ? `Probability history, latest ${pct(last.p)}` : "No price history");
  let W = 0, H = 0, hover = null, geom = null;

  function size() {
    const r = wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    W = Math.max(200, r.width); H = Math.max(120, r.height);
    canvas.width = W * dpr; canvas.height = H * dpr;
    canvas.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function draw() {
    const g = canvas.getContext("2d");
    g.clearRect(0, 0, W, H);
    const L = 8, R = W - 52, T = 12, B = H - 24;
    if (points.length < 2) {
      g.fillStyle = css("--fg-3"); g.font = `12px ${css("--sans")}`;
      g.fillText("Not enough price history to chart.", L + 8, H / 2);
      return;
    }
    const t0 = points[0].t, t1 = points[points.length - 1].t;
    let lo = Math.min(...points.map((p) => p.p)), hi = Math.max(...points.map((p) => p.p));
    if (model) { lo = Math.min(lo, model.lo ?? model.p); hi = Math.max(hi, model.hi ?? model.p); }
    const pad = Math.max(0.02, (hi - lo) * 0.12);
    lo = Math.max(0, lo - pad); hi = Math.min(1, hi + pad);
    const X = (t) => L + ((t - t0) / Math.max(1, t1 - t0)) * (R - L);
    const Y = (p) => B - ((p - lo) / Math.max(1e-6, hi - lo)) * (B - T);
    geom = { X, Y, t0, t1, L, R, T, B };

    // grid + y labels
    g.strokeStyle = css("--line"); g.lineWidth = 1; g.fillStyle = css("--fg-3"); g.font = `10.5px ${css("--mono")}`;
    const step = niceStep(hi - lo);
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) {
      const y = Math.round(Y(v)) + 0.5;
      g.beginPath(); g.moveTo(L, y); g.lineTo(R, y); g.stroke();
      g.fillText(`${(v * 100).toFixed(step < 0.01 ? 1 : 0)}%`, R + 6, y + 3);
    }
    // x labels
    const span = t1 - t0, nx = Math.max(2, Math.floor((R - L) / 110));
    for (let i = 0; i <= nx; i++) {
      const t = t0 + (span * i) / nx;
      const lbl = span < 2 * 86400 ? new Date(t * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
        : new Date(t * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
      const x = X(t);
      g.fillText(lbl, Math.min(Math.max(L, x - 18), R - 40), H - 7);
    }
    // model band
    if (model && model.lo != null) {
      g.fillStyle = "rgba(94,230,208,.08)";
      g.fillRect(L, Y(model.hi), R - L, Y(model.lo) - Y(model.hi));
    }
    if (model) {
      g.setLineDash([4, 4]); g.strokeStyle = css("--model");
      g.beginPath(); g.moveTo(L, Y(model.p)); g.lineTo(R, Y(model.p)); g.stroke(); g.setLineDash([]);
      g.fillStyle = css("--model"); g.fillText("model", L + 4, Y(model.p) - 4);
    }
    // area + line
    const up = points[points.length - 1].p >= points[0].p;
    const col = up ? css("--up") : css("--down");
    g.beginPath();
    points.forEach((p, i) => (i ? g.lineTo(X(p.t), Y(p.p)) : g.moveTo(X(p.t), Y(p.p))));
    g.strokeStyle = col; g.lineWidth = 1.6; g.stroke();
    g.lineTo(X(t1), B); g.lineTo(X(t0), B); g.closePath();
    g.fillStyle = up ? "rgba(61,220,151,.07)" : "rgba(255,107,125,.07)"; g.fill();
    // last value tag
    const ly = Y(last.p);
    g.fillStyle = col; g.fillRect(R + 2, ly - 8, 48, 16);
    g.fillStyle = "#07090b"; g.font = `600 10.5px ${css("--mono")}`; g.fillText(pct(last.p), R + 6, ly + 4);
    // news markers
    g.font = `10px ${css("--mono")}`;
    markers.forEach((m) => {
      if (m.t < t0 || m.t > t1) return;
      const x = X(m.t);
      g.strokeStyle = "rgba(77,139,224,.55)"; g.setLineDash([2, 3]);
      g.beginPath(); g.moveTo(x, T); g.lineTo(x, B); g.stroke(); g.setLineDash([]);
      g.fillStyle = css("--news");
      g.beginPath(); g.moveTo(x, B + 1); g.lineTo(x - 4, B + 7); g.lineTo(x + 4, B + 7); g.closePath(); g.fill();
    });
    // crosshair
    if (hover) {
      g.strokeStyle = css("--line-2");
      g.beginPath(); g.moveTo(hover.x, T); g.lineTo(hover.x, B); g.stroke();
      g.fillStyle = css("--fg"); g.beginPath(); g.arc(X(hover.pt.t), Y(hover.pt.p), 3, 0, 7); g.fill();
    }
  }

  function nearestMarker(x) {
    if (!geom) return null;
    let best = null;
    for (const m of markers) {
      if (m.t < geom.t0 || m.t > geom.t1) continue;
      const d = Math.abs(geom.X(m.t) - x);
      if (d < 6 && (!best || d < best.d)) best = { d, m };
    }
    return best && best.m;
  }

  canvas.addEventListener("mousemove", (e) => {
    if (!geom || points.length < 2) return;
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const t = geom.t0 + ((x - geom.L) / (geom.R - geom.L)) * (geom.t1 - geom.t0);
    let lo = 0, hi = points.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (points[mid].t < t) lo = mid + 1; else hi = mid; }
    const pt = points[Math.max(0, Math.min(points.length - 1, lo))];
    hover = { x: Math.max(geom.L, Math.min(geom.R, x)), pt };
    const mk = nearestMarker(x);
    tip.replaceChildren();
    tip.append(`${pct(pt.p)}  ·  ${dt(pt.t)}`);
    if (mk) { const d = document.createElement("div"); d.className = "t2"; d.textContent = `▲ ${mk.title} — ${mk.source}`; tip.append(d); }
    tip.style.display = "block";
    tip.style.left = `${Math.min(x + 12, W - 240)}px`; tip.style.top = `${Math.max(0, y - 34)}px`;
    canvas.style.cursor = mk ? "pointer" : "crosshair";
    draw();
  });
  canvas.addEventListener("mouseleave", () => { hover = null; tip.style.display = "none"; draw(); });
  canvas.addEventListener("click", (e) => {
    const r = canvas.getBoundingClientRect();
    const mk = nearestMarker(e.clientX - r.left);
    if (mk && onMarker) onMarker(mk);
  });
  const ro = new ResizeObserver(() => { size(); draw(); });
  ro.observe(wrap);
  size(); draw();
  return { destroy: () => ro.disconnect() };
}

function niceStep(range) {
  const raw = range / 5;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / pow;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * pow;
}

// Tiny inline sparkline (SVG) for tables.
export function spark(points, w = 80, h = 22) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", w); svg.setAttribute("height", h); svg.setAttribute("aria-hidden", "true");
  if (!points || points.length < 2) return svg;
  const ps = points.map((p) => p.p);
  const lo = Math.min(...ps), hi = Math.max(...ps), t0 = points[0].t, t1 = points[points.length - 1].t;
  const d = points.map((p, i) => `${i ? "L" : "M"}${((p.t - t0) / Math.max(1, t1 - t0) * (w - 2) + 1).toFixed(1)},${(h - 2 - ((p.p - lo) / Math.max(1e-6, hi - lo)) * (h - 4)).toFixed(1)}`).join("");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", d); path.setAttribute("fill", "none"); path.setAttribute("stroke-width", "1.3");
  path.setAttribute("stroke", ps[ps.length - 1] >= ps[0] ? "#3ddc97" : "#ff6b7d");
  svg.appendChild(path);
  return svg;
}

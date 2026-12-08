// Research analyst: questions answered from retrieved market data, news and model output, with citations.
// Layout: a centred composer home (greeting, composer, scope row, cards of markets moving with the news),
// which turns into a single-column conversation with the composer docked at the bottom.
import { api, dt, errorBox, ext, h, marketHref, mount, store, toast, venueChip, pct, pts, dirClass, until } from "../core.js";
import { spark } from "../chart.js";

const SUGGEST = [
  "Why has the Fed December decision market moved?",
  "What upcoming events could affect the 2028 Democratic nomination?",
  "Which markets are related to Bitcoin above $100,000?",
  "Is the market price materially different from the model estimate?",
];
const GREETINGS = ["What shall we look into?", "What's the market missing?", "Which price should we question?"];

// Conversation survives navigating away and back (in memory for this tab only).
const session = { turns: [], ctx: null };

// Minimal markdown → DOM (headings, bullets, bold, [n] citations). Text only; never HTML.
function md(text, onCite) {
  const root = h("div", { class: "md" });
  let ul = null;
  const inline = (s) => {
    const out = [];
    const re = /(\*\*[^*]+\*\*|\[\d+\])/g;
    let last = 0, m;
    while ((m = re.exec(s))) {
      if (m.index > last) out.push(s.slice(last, m.index));
      const tok = m[0];
      if (tok.startsWith("**")) out.push(h("b", null, tok.slice(2, -2)));
      else { const n = Number(tok.slice(1, -1)); out.push(h("span", { class: "cite", role: "button", tabindex: "0", onclick: () => onCite(n), title: `Source ${n}` }, String(n))); }
      last = m.index + tok.length;
    }
    if (last < s.length) out.push(s.slice(last));
    return out;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (/^\s*[-*] /.test(line)) {
      if (!ul) { ul = h("ul"); root.append(ul); }
      ul.append(h("li", null, inline(line.replace(/^\s*[-*] /, ""))));
      continue;
    }
    ul = null;
    if (!line.trim()) continue;
    const hm = line.match(/^#{1,4}\s+(.*)$/);
    root.append(hm ? h("h3", null, inline(hm[1])) : h("p", null, inline(line)));
  }
  return root;
}

const orb = (cls = "") => h("span", { class: `ra-orb ${cls}`, "aria-hidden": "true" }, h("i"));

export function render(root) {
  let busy = false;
  let analystMode = "extractive";
  try { const c = JSON.parse(sessionStorage.getItem("resolv:ask") || "null"); sessionStorage.removeItem("resolv:ask"); if (c) session.ctx = c; } catch { /* ignore */ }

  // ---- composer -------------------------------------------------------------------------
  const ta = h("textarea", { class: "ra-input", rows: 1, maxlength: 500, "aria-label": "Question",
    placeholder: "Ask why a market moved, what's coming up, what's related…" });
  const grow = () => { ta.style.height = "auto"; ta.style.height = `${Math.min(220, ta.scrollHeight)}px`; paintSend(); };
  ta.addEventListener("input", grow);
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
  const send = h("button", { class: "ra-send", type: "button", "aria-label": "Send question", title: "Send (Enter)", onclick: () => submit() }, h("span", { class: "arr", "aria-hidden": "true" }, "↑"));
  const paintSend = () => { send.disabled = busy || ta.value.trim().length < 3; };
  const ctxSlot = h("div", { class: "ra-ctxslot" });
  const plus = h("button", { class: "ra-icon", type: "button", "aria-label": "Attach a market", title: "Attach a market as context", onclick: (e) => { e.stopPropagation(); togglePicker(plus); } }, "+");
  const composer = h("div", { class: "ra-composer", onclick: (e) => { if (e.target === composer) ta.focus(); } },
    ta, h("div", { class: "ra-tools" }, plus, ctxSlot, h("span", { class: "grow" }), send));

  // ---- scope row (under composer) ---------------------------------------------------------
  const scopeBtn = h("button", { class: "ra-scope", type: "button", onclick: (e) => { e.stopPropagation(); togglePicker(scopeBtn); } });
  const modeEl = h("span", { class: "ra-mode", title: "Every answer is built from live quotes, price history, linked news, catalysts and the model card" });
  const paintMode = () => modeEl.replaceChildren(h("b", null, analystMode === "llm" ? "Claude" : "Extractive"),
    h("span", null, analystMode === "llm" ? "Sourced" : "Facts only"));
  const scopeRow = h("div", { class: "ra-under" }, scopeBtn, h("span", { class: "grow" }),
    modeEl);
  function paintCtx() {
    const c = session.ctx;
    scopeBtn.replaceChildren(h("span", { class: "dim" }, "Market"), h("span", { class: "v ellipsis" }, c ? c.title : "Any — found from your question"), h("span", { class: "chev" }, "⌄"));
    ctxSlot.replaceChildren(c ? h("span", { class: "ra-ctx" }, h("span", { class: "ellipsis" }, c.title),
      h("button", { type: "button", "aria-label": "Remove market context", onclick: (e) => { e.stopPropagation(); session.ctx = null; paintCtx(); } }, "×")) : "");
  }
  api("/api/health").then((d) => { analystMode = d.analyst_mode || "extractive"; paintMode(); }).catch(() => {});
  paintMode();

  // ---- market picker popover ----------------------------------------------------------------
  let picker = null;
  function closePicker() { picker?.remove(); picker = null; document.removeEventListener("click", outside); }
  function outside(e) { if (picker && !picker.contains(e.target)) closePicker(); }
  function togglePicker(anchor) {
    if (picker) { closePicker(); return; }
    const inp = h("input", { class: "inp", type: "search", placeholder: "Search markets to attach…", "aria-label": "Search markets" });
    const list = h("div", { class: "ra-plist" });
    let ctl, tmr;
    const row = (m) => h("button", { type: "button", class: "ra-prow", onclick: () => { session.ctx = { market_id: m.id, title: m.title }; paintCtx(); closePicker(); ta.focus(); } },
      venueChip(m.venue), h("span", { class: "ellipsis" }, m.title), h("span", { class: "mono small" }, pct(m.prob)));
    async function search() {
      ctl?.abort(); ctl = new AbortController();
      const q = inp.value.trim();
      try {
        const d = await api(`/api/markets?${new URLSearchParams({ q, limit: "7", include_play_money: "false", one_per_event: q ? "false" : "true", sort: "volume_24h" })}`, { signal: ctl.signal });
        list.replaceChildren(...(d.items.length ? d.items.map(row) : [h("div", { class: "dim small", style: { padding: "8px" } }, "No matching markets")]));
      } catch (e) { if (e.name !== "AbortError") list.replaceChildren(errorBox(e.message)); }
    }
    inp.addEventListener("input", () => { clearTimeout(tmr); tmr = setTimeout(search, 220); });
    inp.addEventListener("keydown", (e) => { if (e.key === "Escape") closePicker(); if (e.key === "Enter") list.querySelector("button")?.click(); });
    picker = h("div", { class: "ra-picker", role: "dialog", "aria-label": "Attach a market" },
      h("div", { class: "ra-ph" }, "Attach a market", h("span", { class: "dim small" }, "The analyst will answer about it")),
      inp, list,
      session.ctx ? h("button", { type: "button", class: "ra-prow clear", onclick: () => { session.ctx = null; paintCtx(); closePicker(); } }, "× Remove attached market") : null);
    anchor.closest(".ra-dock, .ra-home-inner").append(picker);
    const a = anchor.getBoundingClientRect(), base = picker.parentElement.getBoundingClientRect();
    picker.style.left = `${Math.max(0, a.left - base.left)}px`;
    if (anchor === plus && picker.parentElement.classList.contains("ra-dock")) picker.style.bottom = `${base.bottom - a.top + 8}px`; else picker.style.top = `${a.bottom - base.top + 6}px`;
    search(); inp.focus();
    setTimeout(() => document.addEventListener("click", outside), 0);
  }

  // ---- home -------------------------------------------------------------------------------
  const cards = h("div", { class: "ra-cards" }, [0, 1, 2].map(() => h("div", { class: "ra-card sk-card" })));
  const recentQs = store.get("questions", []);
  const home = h("div", { class: "ra-home" }, h("div", { class: "ra-home-inner" },
    h("h1", { class: "ra-greet" }, orb("lg"), GREETINGS[new Date().getDate() % GREETINGS.length]),
    composer, scopeRow,
    h("div", { class: "ra-sec" }, h("span", null, "Moving with the news"), h("a", { href: "#/markets" }, "View all")),
    cards,
    h("div", { class: "ra-sec" }, h("span", null, recentQs.length ? "Recent questions" : "Try asking")),
    h("div", { class: "ra-list" }, (recentQs.length ? recentQs.slice(0, 5) : SUGGEST).map((s) =>
      h("button", { type: "button", onclick: () => { ta.value = s; submit(); } }, h("span", { class: "ellipsis" }, s), h("span", { class: "go" }, "↗"))))));

  api("/api/markets?has_news=true&sort=move&min_volume_24h=5000&include_play_money=false&one_per_event=true&limit=3").then(async (d) => {
    if (!d.items.length) { cards.replaceChildren(h("div", { class: "dim small" }, "No market with linked news is moving right now.")); return; }
    cards.replaceChildren(...d.items.map((m) => {
      const prev = h("div", { class: "ra-prev" },
        h("div", { class: "row", style: { justifyContent: "space-between" } }, h("span", { class: "row", style: { gap: "6px" } }, venueChip(m.venue),
          m.news_count ? h("span", { class: "chip info" }, `${m.news_count} NEWS`) : null), h("span", { class: `chg ${dirClass(m.move_24h)}` }, `${pts(m.move_24h)} pts`)),
        h("div", { class: "big" }, pct(m.prob)), h("div", { class: "sp" }));
      api(`/api/markets/${encodeURIComponent(m.id)}/history?range=1w`).then((hd) => prev.querySelector(".sp").append(spark(hd.points, 220, 34))).catch(() => {});
      return h("button", { type: "button", class: "ra-card", title: `Ask why “${m.title}” moved`, onclick: () => {
        session.ctx = { market_id: m.id, title: m.title }; paintCtx(); ta.value = "Why has this market moved, and what upcoming events could affect it?"; submit(); } },
        prev, h("div", { class: "ra-cap" }, h("span", { class: "ellipsis" }, m.title), h("span", { class: "dim", title: "Time to close" }, until(m.close_time))));
    }));
  }).catch(() => cards.replaceChildren());

  // ---- conversation -------------------------------------------------------------------------
  const thread = h("div", { class: "ra-thread" });
  const dock = h("div", { class: "ra-dock" });
  const convo = h("div", { class: "ra-convo" },
    h("div", { class: "ra-bar" }, h("button", { class: "btn ghost sm", type: "button", onclick: () => { session.turns = []; session.ctx = null; paintCtx(); layout(); } }, "+ New question"),
      h("span", { class: "dim small" }, "Every claim carries a numbered source. Not investment advice.")),
    thread, dock);

  function turnEl(t) {
    const user = h("div", { class: "ra-user" }, h("div", { class: "bubble" }, t.question),
      t.ctx ? h("div", { class: "ra-uctx" }, "about ", h("a", { href: marketHref(t.ctx.market_id) }, t.ctx.title)) : null);
    const ans = h("div", { class: "ra-ans" }, orb(), h("div", { class: "body" },
      h("div", { class: "ra-think" }, h("span", null, "Reading quotes, history, news and catalysts"), h("i"), h("i"), h("i"))));
    if (t.error) ans.querySelector(".body").replaceChildren(errorBox(t.error));
    else if (t.r) fillAnswer(ans.querySelector(".body"), t.r);
    t.el = ans;
    return h("div", { class: "ra-turn" }, user, ans);
  }

  function fillAnswer(body, r) {
    const srcRows = r.sources.map((s) => h("div", { class: "ra-src" },
      h("span", { class: "n" }, String(s.n)), h("span", { class: "k" }, s.kind),
      h("span", { class: "t ellipsis" }, s.url ? ext(s.url, s.title) : s.title),
      h("span", { class: "d" }, [s.ts ? dt(s.ts) : null, s.detail].filter(Boolean).join(" · "))));
    const srcBox = h("details", { class: "ra-sources" }, h("summary", null, `Sources (${r.sources.length})`,
      h("span", { class: "kinds" }, [...new Set(r.sources.map((s) => s.kind))].join(" · "))), h("div", null, srcRows));
    const onCite = (n) => {
      const el = srcRows[n - 1]; if (!el) return;
      srcBox.open = true; srcRows.forEach((x) => x.classList.remove("hl"));
      el.classList.add("hl"); el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    };
    const text = r.answer;
    body.replaceChildren(
      md(r.answer, onCite),
      r.estimates.length ? h("div", { class: "note info" }, h("b", null, "Estimates (not facts): "), r.estimates.join(" ")) : null,
      r.limitations.length ? h("div", { class: "note" }, h("b", null, "Limitations: "), r.limitations.join(" ")) : null,
      r.sources.length ? srcBox : null,
      h("div", { class: "ra-acts" },
        h("button", { type: "button", title: "Copy answer", onclick: () => navigator.clipboard?.writeText(text).then(() => toast("Answer copied"), () => toast("Copy failed")) }, "Copy"),
        h("span", { class: "dim" }, r.mode === "llm" ? "Claude over retrieved sources" : "Extractive · no language model"),
        r.generated_at ? h("span", { class: "dim" }, `· ${new Date(r.generated_at * 1000).toLocaleTimeString()}`) : null));
  }

  async function submit() {
    const question = ta.value.trim();
    if (question.length < 3 || busy) return;
    busy = true; ta.value = ""; grow();
    const t = { question, ctx: session.ctx };
    session.turns.push(t);
    layout();  // may render the new turn itself when the thread was empty
    if (!t.el) thread.append(turnEl(t));
    t.el.closest(".ra-turn").scrollIntoView({ block: "start", behavior: "smooth" });
    try {
      t.r = await api("/api/analyst", { method: "POST", body: { question, market_id: t.ctx?.market_id || null } });
      fillAnswer(t.el.querySelector(".body"), t.r);
      const hist = store.get("questions", []);
      store.set("questions", [question, ...hist.filter((x) => x !== question)].slice(0, 8));
    } catch (e) {
      t.error = e.message;
      t.el.querySelector(".body").replaceChildren(errorBox(e.message));
    } finally { busy = false; paintSend(); ta.focus(); }
  }

  function layout() {
    closePicker();
    if (session.turns.length) {
      if (!dock.contains(composer)) dock.replaceChildren(composer, scopeRow);
      ta.placeholder = "Ask a follow-up…";
      mount(root, convo);
      if (!thread.children.length) thread.replaceChildren(...session.turns.map(turnEl));
    } else {
      thread.replaceChildren();
      const inner = home.firstChild;
      if (!inner.contains(composer)) inner.insertBefore(scopeRow, inner.children[1]), inner.insertBefore(composer, scopeRow);
      ta.placeholder = "Ask why a market moved, what's coming up, what's related…";
      mount(root, home);
    }
  }

  paintCtx(); paintSend();
  layout();
  if (session.turns.length) thread.lastElementChild?.scrollIntoView({ block: "end" });
  ta.focus();
  return () => closePicker();
}

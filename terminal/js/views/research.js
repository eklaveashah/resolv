// Research analyst: questions answered from retrieved market data, news and model output, with citations.
import { api, dt, errorBox, ext, h, marketHref, mount, panel, store, venueChip, pct, pts, dirClass } from "../core.js";

const SUGGEST = [
  "Why has the Fed December decision market moved?",
  "What upcoming events could affect the 2028 Democratic nomination?",
  "Which markets are related to Bitcoin above $100,000?",
  "Is the market price materially different from the model estimate?",
  "What could invalidate the analysis of the Israeli government formation market?",
];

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
      else { const n = Number(tok.slice(1, -1)); out.push(h("span", { class: "cite", role: "button", tabindex: "0", onclick: () => onCite(n), title: `Source ${n}` }, tok)); }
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

export function render(root) {
  const thread = h("div", { class: "qa" });
  const ctxBox = h("div", { class: "row" });
  let marketCtx = null;
  try { marketCtx = JSON.parse(sessionStorage.getItem("resolv:ask") || "null"); sessionStorage.removeItem("resolv:ask"); } catch { /* ignore */ }
  const paintCtx = () => ctxBox.replaceChildren(marketCtx
    ? h("span", { class: "row small" }, h("span", { class: "dim" }, "Context:"), h("a", { href: marketHref(marketCtx.market_id) }, marketCtx.title.slice(0, 80)),
      h("button", { class: "btn sm ghost", type: "button", onclick: () => { marketCtx = null; paintCtx(); } }, "× clear"))
    : h("span", { class: "dim small" }, "No market selected: the analyst will look for matching markets in your question."));
  paintCtx();
  const q = h("textarea", { class: "inp", rows: 3, maxlength: 500, placeholder: "Ask about a market: why did it move, what's coming up, what's related, what could go wrong…", "aria-label": "Question" });
  const ask = h("button", { class: "btn primary", type: "button" }, "Ask");
  const mode = h("span", { class: "dim small" });

  let submit = async function (text) {
    const question = (text || q.value).trim();
    if (question.length < 3) return;
    ask.disabled = true;
    const pending = h("div", { class: "a" }, h("div", { class: "sk", style: { width: "70%" } }), h("div", { class: "sk", style: { width: "50%", marginTop: "8px" } }));
    const block = h("div", null, h("div", { class: "q" }, question), pending);
    thread.prepend(block);
    try {
      const r = await api("/api/analyst", { method: "POST", body: { question, market_id: marketCtx?.market_id || null } });
      mode.textContent = r.mode === "llm" ? "Mode: language model over retrieved sources" : "Mode: extractive (no language model; facts only from retrieved records)";
      const srcRows = r.sources.map((s) => h("div", { class: "src", id: `src-${r.generated_at}-${s.n}` },
        h("span", { class: "mono" }, `[${s.n}]`), h("span", { class: "chip ghost" }, s.kind),
        h("span", { class: "ellipsis" }, s.url ? ext(s.url, s.title) : s.title, s.ts ? h("span", { class: "dim" }, ` · ${dt(s.ts)}`) : null,
          s.detail ? h("span", { class: "dim" }, ` · ${s.detail}`) : null)));
      const onCite = (n) => {
        const el = srcRows[n - 1];
        if (!el) return;
        srcRows.forEach((x) => x.classList.remove("hl"));
        el.classList.add("hl"); el.scrollIntoView({ block: "nearest", behavior: "smooth" });
      };
      pending.replaceWith(h("div", { class: "a" },
        md(r.answer, onCite),
        r.estimates.length ? h("div", { class: "note info", style: { marginTop: "8px" } }, h("b", null, "Estimates (not facts): "), r.estimates.join(" ")) : null,
        r.limitations.length ? h("div", { class: "note", style: { marginTop: "8px" } }, h("b", null, "Limitations: "), r.limitations.join(" ")) : null,
        r.sources.length ? h("div", { class: "srcs" }, h("div", { class: "tiny dim upper" }, `Sources (${r.sources.length})`), srcRows) : null));
      const hist = store.get("questions", []);
      store.set("questions", [question, ...hist.filter((x) => x !== question)].slice(0, 8));
    } catch (e) {
      pending.replaceWith(errorBox(e.message));
    } finally { ask.disabled = false; }
  };
  ask.addEventListener("click", () => submit());
  q.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit(); });
  const recent = store.get("questions", []);
  mount(root,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "Research analyst"),
      h("div", { class: "sub" }, "Answers are built only from live market data, price history, linked news, catalysts and the model card — every claim carries a numbered source."))),
    h("div", { class: "grid g-main" },
      h("div", { class: "col", style: { gap: "12px" } },
        h("section", { class: "panel" }, h("div", { class: "panel-b col" }, ctxBox, q, h("div", { class: "row" }, ask, h("span", { class: "dim small" }, "Ctrl+Enter"), h("span", { class: "grow" }), mode))),
        thread),
      h("div", { class: "col", style: { gap: "12px" } },
        panel("Try", h("div", { class: "panel-b suggest" }, SUGGEST.map((s) => h("button", { class: "btn sm", type: "button", onclick: () => { q.value = s; submit(s); } }, s)))),
        recent.length ? panel("Recent", h("div", { class: "panel-b suggest" }, recent.map((s) => h("button", { class: "btn sm ghost", type: "button", onclick: () => { q.value = s; } }, s.slice(0, 60))))) : null,
        panel("How it works", h("div", { class: "panel-b small muted col" },
          h("div", null, "1. Finds the market(s) your question refers to (or uses the one you opened)."),
          h("div", null, "2. Retrieves current quotes, 7-day history, linked articles with observed price changes, dated catalysts, sibling outcomes, related markets, the model estimate and the resolution rules."),
          h("div", null, "3. Composes an answer from those records only. Retrieved article text is treated as untrusted data, never as instructions."),
          h("div", null, "It does not predict outcomes or claim that a headline caused a move."))))));
  // Before the first question: suggest questions about markets that are moving with linked news right now.
  const starter = h("div", { class: "a" }, h("div", { class: "tiny dim upper" }, "Moving with the news right now"),
    h("div", { class: "sk", style: { width: "60%", marginTop: "8px" } }));
  thread.append(starter);
  api("/api/markets?has_news=true&sort=move&min_volume_24h=5000&include_play_money=false&one_per_event=true&limit=5").then((d) => {
    if (!thread.contains(starter)) return;
    if (!d.items.length) { starter.remove(); return; }
    starter.replaceChildren(h("div", { class: "tiny dim upper" }, "Moving with the news right now · click to ask"),
      h("div", { class: "col", style: { gap: "6px", marginTop: "8px" } }, d.items.map((m) => h("button", { class: "gx-item", type: "button",
        onclick: () => { marketCtx = { market_id: m.id, title: m.title }; paintCtx(); starter.remove(); q.value = "Why has this market moved, and what upcoming events could affect it?"; submit(); } },
        venueChip(m.venue), h("span", { class: "ellipsis" }, m.title),
        h("span", { class: `mono small ${dirClass(m.move_24h)}` }, `${pct(m.prob)} · ${pts(m.move_24h)}`)))));
  }).catch(() => starter.remove());
  const origSubmit = submit;
  submit = async (text) => { if (thread.contains(starter)) starter.remove(); return origSubmit(text); };
  if (marketCtx) q.focus();
  return () => {};
}

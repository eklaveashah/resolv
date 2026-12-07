// News wire: every ingested article, filterable, with its linked markets.
import { api, empty, errorBox, h, mount, qs, skeleton } from "../core.js";
import { newsItem } from "./common.js";

const TOPICS = ["", "Economics", "Politics", "Geopolitics", "Crypto", "Finance", "Tech & AI", "Sports", "Climate & Weather", "Culture"];

export function render(root) {
  const f = { q: "", topic: "", linked_only: true, source: "" };
  let ctl = null;
  const list = h("div", null, skeleton(10));
  const count = h("span", { class: "dim small mono" });
  const q = h("input", { class: "inp", type: "search", placeholder: "Filter headlines…", style: { width: "240px" }, "aria-label": "Filter headlines" });
  q.addEventListener("keydown", (e) => { if (e.key === "Enter") { f.q = q.value; load(); } });
  q.addEventListener("change", () => { f.q = q.value; load(); });
  const topic = h("select", { class: "inp", "aria-label": "Topic", onchange: (e) => { f.topic = e.target.value; load(); } }, TOPICS.map((t) => h("option", { value: t }, t || "All topics")));
  const src = h("select", { class: "inp", "aria-label": "Source type", onchange: (e) => { f.source = e.target.value; load(); } },
    h("option", { value: "" }, "All sources"), h("option", { value: "official" }, "Official only"), h("option", { value: "outlet" }, "Outlets only"));
  const linked = h("label", { class: "check" }, h("input", { type: "checkbox", checked: true, onchange: (e) => { f.linked_only = e.target.checked; load(); } }), "Linked to a market");

  async function load() {
    ctl?.abort(); ctl = new AbortController();
    try {
      const d = await api(`/api/news${qs({ limit: 200, q: f.q, topic: f.topic, linked_only: f.linked_only ? "true" : null, source: f.source })}`, { signal: ctl.signal });
      const live = d.sources.filter((s) => s.status === "live").length;
      count.textContent = `${d.items.length} articles · ${live}/${d.sources.length} feeds live · refreshed every 3 min`;
      list.replaceChildren(...(d.items.length ? d.items.map((n) => newsItem(n)) : [empty("No articles match", "Clear the filters or wait for the next refresh.")]));
    } catch (e) { if (e.name !== "AbortError") list.replaceChildren(h("div", { class: "panel-b" }, errorBox(e.message))); }
  }
  mount(root,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "News wire"),
      h("div", { class: "sub" }, "Headlines and summaries from official sources (Fed, SEC, CFTC, White House) and major outlets, linked to markets by relevance. Links open the original source."))),
    h("section", { class: "panel" },
      h("div", { class: "filters" }, h("label", { class: "f" }, "Search", q), h("label", { class: "f" }, "Topic", topic), h("label", { class: "f" }, "Source", src), linked),
      h("div", { class: "panel-h" }, count), list,
      h("div", { class: "panel-f" }, "Relevance is a matching score, not a claim of impact. ± CUE badges are keyword heuristics; whether a cue favours YES depends on the question.")));
  load();
  const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, 90000);
  return () => { clearInterval(t); ctl?.abort(); };
}

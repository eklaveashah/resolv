// Event explorer: clusters of articles about one development, with timeline and affected markets.
import { api, ago, dt, empty, errorBox, ext, h, mount, panel, skeleton, qs } from "../core.js";
import { linkRow, newsItem } from "./common.js";

const TOPICS = ["", "Economics", "Politics", "Geopolitics", "Crypto", "Finance", "Tech & AI", "Sports"];

export function render(root, params) {
  return params && params[0] ? detail(root, params[0]) : list(root);
}

function list(root) {
  let topic = "";
  const ctl = new AbortController();
  const body = h("div", null, skeleton(8));
  const sel = h("select", { class: "inp", "aria-label": "Topic", onchange: (e) => { topic = e.target.value; load(); } }, TOPICS.map((t) => h("option", { value: t }, t || "All topics")));
  async function load() {
    try {
      const d = await api(`/api/events${qs({ limit: 60, topic })}`, { signal: ctl.signal });
      body.replaceChildren(...(d.items.length ? d.items.map((e) => h("div", { class: "news-item" },
        h("div", { class: "row" }, h("a", { class: "h grow", href: `#/e/${encodeURIComponent(e.id)}` }, e.title),
          e.official ? h("span", { class: "chip accent" }, "OFFICIAL") : null,
          h("span", { class: "chip ghost", title: "Importance: sources, article count, recency and linked-market volume" }, `IMP ${e.importance.toFixed(2)}`)),
        h("div", { class: "meta" }, h("span", null, `${e.n_articles} articles · ${e.sources.join(", ")}`),
          h("span", { class: "mono", title: `${dt(e.first_seen)} → ${dt(e.last_seen)}` }, `${ago(e.first_seen)} → ${ago(e.last_seen)}`),
          ...e.topics.map((t) => h("span", { class: "dim" }, t))),
        e.markets.length ? h("div", { class: "links" }, e.markets.slice(0, 4).map(linkRow)) : null)) : [empty("No events in the current window")]));
    } catch (e) { if (e.name !== "AbortError") body.replaceChildren(h("div", { class: "panel-b" }, errorBox(e.message))); }
  }
  mount(root,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "Events"),
      h("div", { class: "sub" }, "Articles grouped into real-world developments (same story within 48h), ranked by importance."))),
    h("section", { class: "panel" }, h("div", { class: "filters" }, h("label", { class: "f" }, "Topic", sel)), body));
  load();
  return () => ctl.abort();
}

function detail(root, id) {
  const ctl = new AbortController();
  mount(root, skeleton(8));
  api(`/api/events/${encodeURIComponent(id)}`, { signal: ctl.signal }).then((e) => {
    mount(root,
      h("div", { class: "crumbs" }, h("a", { href: "#/events" }, "Events"), " / event"),
      h("div", { class: "page-head" }, h("div", null, h("h1", null, e.title),
        h("div", { class: "sub" }, `${e.n_articles} articles from ${e.sources.join(", ")} · first seen ${dt(e.first_seen)} · importance ${e.importance.toFixed(2)}`))),
      h("div", { class: "grid g-main" },
        panel("Timeline", h("div", null, e.timeline.map((n) => newsItem(n, { showLinks: false })))),
        h("div", { class: "col", style: { gap: "12px" } },
          panel(`Markets this may concern (${e.markets.length})`, h("div", { class: "panel-b col", style: { gap: "4px" } },
            e.markets.length ? e.markets.map(linkRow) : empty("No linked markets")),
            { foot: "Linked by relevance. Whether and how the event affects each market is not established here." }),
          panel("Entities & topics", h("div", { class: "panel-b row wrap" }, [...e.entities.map((x) => h("span", { class: "chip ghost" }, x)), ...e.topics.map((t) => h("span", { class: "chip info" }, t))])))));
  }).catch((err) => {
    if (err.name !== "AbortError") mount(root, h("div", { class: "crumbs" }, h("a", { href: "#/events" }, "Events")), errorBox(err.message));
  });
  return () => ctl.abort();
}

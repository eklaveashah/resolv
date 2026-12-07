// Watchlist: markets you follow, refreshed every 30s, with linked-news counts.
import { api, empty, errorBox, h, mount, skeleton, toast, ago } from "../core.js";
import { marketTable } from "./common.js";

export function render(root) {
  const ctl = new AbortController();
  const body = h("div", { class: "panel-b flush" }, skeleton(6));
  const meta = h("span", { class: "dim small mono" });
  async function load() {
    try {
      const d = await api("/api/watchlist", { signal: ctl.signal });
      const live = d.items.filter((w) => w.market).map((w) => ({ ...w.market }));
      const gone = d.items.filter((w) => !w.market);
      meta.textContent = `${d.items.length} watched · refreshed ${new Date().toLocaleTimeString()}`;
      body.replaceChildren(
        live.length ? marketTable(live, { cols: ["venue", "title", "prob", "bid", "ask", "move", "vol24", "close", "fresh"] })
          : empty("Your watchlist is empty", h("span", null, "Press ☆ Watch on any market. Find one with the ", h("a", { href: "#/markets" }, "screener"), " or Ctrl K.")),
        ...gone.map((w) => h("div", { class: "row panel-b small" }, h("span", { class: "chip bad" }, "NOT LISTED"), h("span", { class: "mono" }, w.market_id),
          h("span", { class: "dim" }, `added ${ago(w.added_at)} — closed, resolved, or below the activity threshold`),
          h("button", { class: "btn sm ghost", type: "button", onclick: async () => { await api(`/api/watchlist/${encodeURIComponent(w.market_id)}`, { method: "DELETE" }); toast("Removed"); load(); } }, "Remove"))));
    } catch (e) { if (e.name !== "AbortError") body.replaceChildren(h("div", { class: "panel-b" }, errorBox(e.message))); }
  }
  mount(root,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "Watchlist"), h("div", { class: "sub" }, "Watched Kalshi markets are refreshed in the fast quote loop every minute."))),
    h("section", { class: "panel" }, h("div", { class: "panel-h" }, meta), body));
  load();
  const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, 30000);
  return () => { clearInterval(t); ctl.abort(); };
}

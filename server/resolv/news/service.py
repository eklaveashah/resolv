"""NewsService: ingest feeds → normalize → dedupe → cluster into events → link to markets.

Also builds the catalyst calendar from real data only: market close times and the
Federal Reserve's published FOMC meeting calendar.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
from collections import Counter
from datetime import datetime, timezone
from typing import Awaitable, Callable

from ..http import fetch, get_json
from ..schema import Market, SourceHealth
from ..store import Store
from . import nlp
from .match import Matcher, cluster, observed_move
from .parse import clean_text, item_id, parse_feed, safe_url
from .sources import FEEDS, GDELT_QUERIES, GDELT_URL

log = logging.getLogger("resolv.news")

WINDOW_S = 72 * 3600
MAX_ITEMS = 1500
FOMC_URL = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"
MONTHS = {m: i for i, m in enumerate(["january", "february", "march", "april", "may", "june", "july", "august",
                                       "september", "october", "november", "december"], 1)}


def parse_fomc(html: str) -> list[dict]:
    """Extract meeting (year, month, end day) from the Fed calendar page. Decision day = last day."""
    out = []
    parts = re.split(r'<h4><a id="\d+">(\d{4}) FOMC Meetings</a></h4>', html)
    for k in range(1, len(parts) - 1, 2):
        year = int(parts[k])
        body = parts[k + 1]
        for mon, days in re.findall(r'fomc-meeting__month[^>]*><strong>([^<]+)</strong></div>\s*'
                                    r'<div class="fomc-meeting__date[^>]*>([^<]+)</div>', body):
            mon = mon.strip().lower().split("/")[-1]
            d = re.findall(r"\d+", days)
            if mon not in MONTHS or not d:
                continue
            notation = "*" in days  # Fed marks meetings with a Summary of Economic Projections
            try:
                dt = datetime(year, MONTHS[mon], int(d[-1]), 18, 0, tzinfo=timezone.utc)  # statement ~2pm ET
            except ValueError:
                continue
            out.append({"t": dt.timestamp(), "label": f"FOMC decision ({days.strip().rstrip('*')} {mon.title()} {year})",
                        "sep": notation})
    return out


class NewsService:
    def __init__(self, store: Store, markets_provider: Callable[[], list[Market]],
                 history_provider: Callable[[str], Awaitable[list[dict]]] | None = None,
                 market_lookup: Callable[[str], Market | None] | None = None):
        self.store = store
        self.markets_provider = markets_provider
        self.market_lookup = market_lookup
        self.history_provider = history_provider
        self._items: dict[str, dict] = {}
        self._links: dict[str, list[dict]] = {}
        self._by_market: dict[str, list[tuple[float, str]]] = {}
        self._events: list[dict] = []
        self._health: dict[str, dict] = {}
        self._fomc: list[dict] = []
        self._fomc_at = 0.0
        self._gdelt_i = 0
        self._lock = asyncio.Lock()
        self._restore()

    # ---- persistence ----------------------------------------------------------------
    def _restore(self) -> None:
        hit = self.store.kv_get("news_items")
        if hit:
            items, _ = hit
            for it in items:
                self._items[it["id"]] = it
            for k, v in (self.store.kv_get("news_health") or ({}, 0))[0].items():
                self._health[k] = v
        hit = self.store.kv_get("fomc")
        if hit:
            value, _stored_at = hit
            if isinstance(value, list) and len(value) == 2 and isinstance(value[0], list):
                self._fomc, self._fomc_at = value[0], float(value[1])

    # ---- ingestion ------------------------------------------------------------------
    async def _fetch_feed(self, feed) -> list[dict]:
        t0 = time.time()
        try:
            r = await fetch(feed.url, accept="application/rss+xml, application/atom+xml, application/xml, text/xml", retries=1)
            rows = parse_feed(r.content)
            now = time.time()
            out = []
            for row in rows:
                pub = row["published_at"]
                if pub and pub > now + 3600:
                    pub = now  # clock-skewed feeds
                out.append({"id": item_id(row["url"]), "title": row["title"], "summary": row["summary"],
                            "url": row["url"], "source": feed.name, "source_key": feed.key, "kind": feed.kind,
                            "topic_hint": feed.topic_hint, "published_at": pub, "fetched_at": now})
            self._health[feed.key] = {"source": feed.name, "fetched_at": now, "count": len(out), "error": None,
                                      "kind": feed.kind, "duration_ms": int((now - t0) * 1000)}
            return out
        except Exception as e:
            h = self._health.setdefault(feed.key, {"source": feed.name, "fetched_at": None, "count": 0, "kind": feed.kind})
            h["error"] = str(e)[:160]
            return []

    async def _fetch_gdelt(self) -> list[dict]:
        q = GDELT_QUERIES[self._gdelt_i % len(GDELT_QUERIES)]
        self._gdelt_i += 1
        try:
            d = await get_json(GDELT_URL, params={"query": q, "mode": "artlist", "format": "json", "maxrecords": 50,
                                                  "timespan": "24h", "sort": "datedesc"}, retries=0)
            now = time.time()
            out = []
            for a in (d.get("articles") or []) if isinstance(d, dict) else []:
                url = safe_url(a.get("url"))
                title = clean_text(a.get("title"), 300)
                if not url or not title:
                    continue
                pub = None
                sd = a.get("seendate")
                if isinstance(sd, str) and re.fullmatch(r"\d{8}T\d{6}Z", sd):
                    pub = datetime.strptime(sd, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc).timestamp()
                dom = clean_text(a.get("domain"), 80) or "GDELT"
                out.append({"id": item_id(url), "title": title, "summary": "", "url": url, "source": f"{dom} (via GDELT)",
                            "source_key": "gdelt", "kind": "aggregator", "topic_hint": None, "published_at": pub,
                            "fetched_at": now})
            self._health["gdelt"] = {"source": "GDELT", "fetched_at": now, "count": len(out), "error": None, "kind": "aggregator"}
            return out
        except Exception as e:
            h = self._health.setdefault("gdelt", {"source": "GDELT", "fetched_at": None, "count": 0, "kind": "aggregator"})
            h["error"] = str(e)[:160]
            return []

    async def _refresh_fomc(self) -> None:
        if time.time() - self._fomc_at < 86400 and self._fomc:
            return
        try:
            r = await fetch(FOMC_URL, accept="text/html", retries=1)
            meetings = parse_fomc(r.text)
            if meetings:
                self._fomc, self._fomc_at = meetings, time.time()
                self.store.kv_set("fomc", [self._fomc, self._fomc_at])
        except Exception as e:
            log.warning("fomc calendar fetch failed", extra={"status": str(e)[:120]})

    async def refresh(self) -> None:
        async with self._lock:
            results = await asyncio.gather(*(self._fetch_feed(f) for f in FEEDS), self._fetch_gdelt(),
                                           self._refresh_fomc())
            now = time.time()
            new = 0
            seen_titles = {self._title_key(it["title"]) for it in self._items.values()}
            for batch in results[:-1]:
                for it in batch or []:
                    if it["id"] in self._items:
                        continue
                    tk = self._title_key(it["title"])
                    if tk in seen_titles:
                        continue  # same headline syndicated under another URL
                    seen_titles.add(tk)
                    text = f"{it['title']}. {it['summary']}"
                    it["entities"] = nlp.entities(text)
                    it["topics"] = nlp.topics(it["entities"], it.pop("topic_hint", None))
                    it["direction"] = nlp.direction_hint(it["title"])
                    self._items[it["id"]] = it
                    new += 1
            cutoff = now - WINDOW_S
            keep = sorted((it for it in self._items.values() if (it.get("published_at") or it["fetched_at"]) >= cutoff),
                          key=lambda x: -(x.get("published_at") or x["fetched_at"]))[:MAX_ITEMS]
            self._items = {it["id"]: it for it in keep}
            self.store.kv_set("news_items", keep)
            self.store.kv_set("news_health", self._health)
            log.info("news refreshed", extra={"count": len(keep), "status": f"{new} new"})
        await asyncio.to_thread(self.relink)

    @staticmethod
    def _title_key(t: str) -> str:
        return " ".join(nlp.tokens(t))[:120]

    # ---- linking & clustering ---------------------------------------------------------
    def relink(self) -> None:
        items = list(self._items.values())
        markets = self.markets_provider()
        if not items:
            return
        t0 = time.time()
        if markets:
            matcher = Matcher(markets)
            self._links = matcher.link(items)
        by_market: dict[str, list[tuple[float, str]]] = {}
        for iid, links in self._links.items():
            for l in links:
                by_market.setdefault(l["market_id"], []).append((l["score"], iid))
        self._by_market = by_market
        self._events = self._build_events(items, {m.id: m for m in markets})
        log.info("news relinked", extra={"count": len(self._links), "duration_ms": int((time.time() - t0) * 1000)})

    def _build_events(self, items: list[dict], mk: dict[str, Market]) -> list[dict]:
        events = []
        now = time.time()
        for idxs in cluster(items):
            arts = sorted((items[i] for i in idxs), key=lambda x: (x.get("published_at") or x["fetched_at"]))
            sources = {a["source"] for a in arts}
            ent_c = Counter(e for a in arts for e in a.get("entities", []))
            link_agg: dict[str, dict] = {}
            for a in arts:
                for l in self._links.get(a["id"], []):
                    cur = link_agg.get(l["market_id"])
                    if cur is None or l["score"] > cur["score"]:
                        link_agg[l["market_id"]] = dict(l)
            first = arts[0].get("published_at") or arts[0]["fetched_at"]
            last = arts[-1].get("published_at") or arts[-1]["fetched_at"]
            vol = sum(((mk.get(mid).volume_24h or 0) if mk.get(mid) and mk[mid].currency == "USD" else 0) for mid in link_agg)
            recency = 0.5 ** ((now - last) / (12 * 3600))
            import math
            importance = (min(len(sources), 6) / 6 * 0.35 + min(len(arts), 10) / 10 * 0.2 + recency * 0.25
                          + min(math.log10(1 + vol) / 7, 1) * 0.2)
            official = any(a["kind"] == "official" for a in arts)
            if official:
                importance = min(1.0, importance + 0.1)
            # Representative headline: the article whose entities overlap most with the cluster's top entities.
            top_e = {e for e, _ in ent_c.most_common(4)}
            rep = max(arts, key=lambda a: (len(top_e & set(a.get("entities", []))), a["kind"] == "official", -len(a["title"])))
            eid = "ev-" + min(a["id"] for a in arts)
            events.append({
                "id": eid, "title": rep["title"], "importance": round(importance, 3), "first_seen": first,
                "last_seen": last, "n_articles": len(arts), "sources": sorted(sources), "official": official,
                "entities": [e for e, _ in ent_c.most_common(8)],
                "topics": sorted({t for a in arts for t in a.get("topics", [])}),
                "article_ids": [a["id"] for a in arts],
                "markets": sorted(link_agg.values(), key=lambda l: -l["score"])[:12],
            })
        events.sort(key=lambda e: -e["importance"])
        return events

    # ---- accessors ------------------------------------------------------------------
    def _lookup(self) -> Callable[[str], Market | None]:
        if self.market_lookup is not None:
            return self.market_lookup
        mk = {m.id: m for m in self.markets_provider()}
        return mk.get

    def _enrich_links(self, links: list[dict], published_at: float | None, lookup=None) -> list[dict]:
        out = []
        if not links:
            return out
        get = lookup or self._lookup()
        for l in links:
            m = get(l["market_id"])
            if not m:
                continue
            out.append({**l, "title": m.title, "venue": m.venue, "prob": m.prob,
                        "move_24h": round(m.prob - m.prev_prob_24h, 4) if (m.prob is not None and m.prev_prob_24h is not None) else None,
                        "category": m.category, "play_money": m.currency != "USD"})
        return out

    def _item_out(self, it: dict, with_links: bool = True) -> dict:
        d = {k: it.get(k) for k in ("id", "title", "summary", "url", "source", "kind", "published_at", "fetched_at",
                                     "entities", "topics", "direction")}
        if with_links:
            d["links"] = self._enrich_links(self._links.get(it["id"], []), it.get("published_at"))
        return d

    def items(self, limit: int = 50, market_id: str | None = None, q: str | None = None, topic: str | None = None,
              linked_only: bool = False, source: str | None = None) -> list[dict]:
        rows = sorted(self._items.values(), key=lambda x: -(x.get("published_at") or x["fetched_at"]))
        if q:
            terms = [t for t in q.lower().split() if t][:8]
            rows = [r for r in rows if all(t in (r["title"] + " " + r["summary"]).lower() for t in terms)]
        if topic:
            rows = [r for r in rows if topic in r.get("topics", [])]
        if source:
            rows = [r for r in rows if r.get("source_key") == source or r.get("kind") == source]
        if linked_only:
            rows = [r for r in rows if r["id"] in self._links]
        return [self._item_out(r) for r in rows[:limit]]

    def for_market(self, market_id: str, limit: int = 20) -> list[dict]:
        pairs = sorted(self._by_market.get(market_id, []), key=lambda x: -x[0])[:limit]
        out = []
        for score, iid in pairs:
            it = self._items.get(iid)
            if not it:
                continue
            link = next((l for l in self._links.get(iid, []) if l["market_id"] == market_id), None)
            d = self._item_out(it, with_links=False)
            d["relevance"] = score
            d["reasons"] = link["reasons"] if link else []
            out.append(d)
        out.sort(key=lambda d: -(d.get("published_at") or 0))
        return out

    async def for_market_with_moves(self, market_id: str, limit: int = 20) -> list[dict]:
        rows = self.for_market(market_id, limit)
        if rows and self.history_provider:
            try:
                hist = await self.history_provider(market_id)
            except Exception:
                hist = []
            for r in rows:
                r["observed_move"] = observed_move(hist, r.get("published_at"))
        return rows

    def market_counts(self) -> dict[str, int]:
        return {k: len(v) for k, v in self._by_market.items()}

    def events(self, limit: int = 50, topic: str | None = None) -> list[dict]:
        evs = self._events
        if topic:
            evs = [e for e in evs if topic in e["topics"]]
        out = []
        for e in evs[:limit]:
            d = {k: v for k, v in e.items() if k != "article_ids"}
            d["markets"] = self._enrich_links(e["markets"], e["first_seen"])
            d["headlines"] = [{"id": i, "title": self._items[i]["title"], "source": self._items[i]["source"],
                               "url": self._items[i]["url"], "published_at": self._items[i].get("published_at")}
                              for i in e["article_ids"][:5] if i in self._items]
            out.append(d)
        return out

    def search_events(self, q: str, limit: int = 5) -> list[dict]:
        terms = [t for t in q.lower().split() if t][:8]
        hits = [e for e in self._events if all(t in e["title"].lower() for t in terms)][:limit]
        return [{"id": e["id"], "title": e["title"], "n_articles": e["n_articles"], "importance": e["importance"]} for e in hits]

    def event(self, event_id: str) -> dict | None:
        e = next((x for x in self._events if x["id"] == event_id), None)
        if not e:
            return None
        d = {k: v for k, v in e.items() if k != "article_ids"}
        d["markets"] = self._enrich_links(e["markets"], e["first_seen"])
        d["timeline"] = [self._item_out(self._items[i], with_links=False) for i in e["article_ids"] if i in self._items]
        return d

    def catalysts(self, days: int = 14, limit: int = 120) -> list[dict]:
        now = time.time()
        end = now + days * 86400
        out = []
        for f in self._fomc:
            if now - 86400 <= f["t"] <= end:
                rel = [m.id for m in self.markets_provider() if m.close_time and abs(m.close_time - f["t"]) < 3 * 86400
                       and m.category == "Economics" and re.search(r"\b(fed|fomc|rate|rates)\b", m.title.lower())]
                out.append({"t": f["t"], "title": f["label"], "kind": "official_schedule", "source": "Federal Reserve",
                            "url": FOMC_URL, "market_ids": rel[:20], "volume_24h": None})
        groups: dict[str, dict] = {}
        for m in self.markets_provider():
            if not m.close_time or not (now < m.close_time <= end) or m.currency != "USD":
                continue
            if m.created_time and m.close_time - m.created_time < 4 * 86400:
                continue  # short-lived recurring markets (daily weather, single games) are not catalysts
            key = m.event_id or m.id
            g = groups.get(key)
            if g is None:
                g = groups[key] = {"t": m.close_time, "title": m.event_title or m.title, "kind": "market_close",
                                   "source": m.venue, "url": m.url, "market_ids": [], "volume_24h": 0.0, "category": m.category}
            g["t"] = min(g["t"], m.close_time)
            g["market_ids"].append(m.id)
            g["volume_24h"] += m.volume_24h or 0
        top = sorted(groups.values(), key=lambda g: -g["volume_24h"])[:limit]
        out.extend(top)
        out.sort(key=lambda c: c["t"])
        return out

    def health(self) -> list[dict]:
        now = time.time()
        out = []
        for key, h in sorted(self._health.items()):
            fa = h.get("fetched_at")
            if not fa:
                st = "unavailable"
            elif now - fa < 3 * 600:
                st = "live" if not h.get("error") else "delayed"
            else:
                st = "stale"
            out.append(SourceHealth(source=h.get("source", key), status=st, fetched_at=fa,
                                    age_s=round(now - fa, 1) if fa else None, count=h.get("count", 0),
                                    error=h.get("error")).model_dump() | {"key": key, "kind": h.get("kind")})
        return out

"""MarketService: the in-memory catalog of open markets across venues.

* Refreshes each venue on its own schedule; a venue failure never empties the
  catalog: the last good copy is kept and its health flips to stale/unavailable.
* Records price snapshots for liquid / watched markets so the terminal can show
  our own observed intraday history and measure moves around news.
* Price history and order books are fetched on demand and cached briefly.
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Awaitable, Callable

from ..config import settings
from ..http import FetchError
from ..schema import Market, PricePoint, SourceHealth
from ..store import Store
from . import kalshi, manifold, polymarket

log = logging.getLogger("resolv.markets")

VENUES: dict[str, dict] = {
    # full_every_s: full catalog crawl cadence. hot: quick quote refresh for the most active markets.
    "polymarket": {"fetch": lambda: polymarket.fetch_open(), "history": polymarket.history, "book": polymarket.orderbook,
                   "full_every_s": 0},
    "kalshi": {"fetch": lambda: kalshi.fetch_open(), "history": kalshi.history, "book": kalshi.orderbook,
               "full_every_s": 900, "hot": kalshi.quotes},
    "manifold": {"fetch": lambda: manifold.fetch_open(), "history": manifold.history, "book": None, "full_every_s": 0},
}
HOT_N = 1000
LISTENER_MIN_GAP_S = 240  # news re-linking is CPU-bound; at most every 4 minutes

SNAPSHOT_EVERY_S = 300
SNAPSHOT_TOP_N = 1500


class MarketService:
    def __init__(self, store: Store, venues: dict[str, dict] | None = None):
        self.store = store
        self.venues = venues or VENUES
        self._by_venue: dict[str, dict[str, Market]] = {v: {} for v in self.venues}
        self._health: dict[str, dict] = {v: {"fetched_at": None, "error": None, "count": 0} for v in self.venues}
        self._hist_cache: dict[tuple[str, str], tuple[float, list[PricePoint]]] = {}
        self._book_cache: dict[str, tuple[float, dict]] = {}
        self._last_snapshot = 0.0
        self._last_notify = 0.0
        self._lock = asyncio.Lock()
        self.listeners: list[Callable[[], Awaitable[None] | None]] = []

    # ---- catalog -------------------------------------------------------------------
    def all(self) -> list[Market]:
        out: list[Market] = []
        for d in self._by_venue.values():
            out.extend(d.values())
        return out

    def get(self, market_id: str) -> Market | None:
        venue = market_id.split(":", 1)[0]
        return self._by_venue.get(venue, {}).get(market_id)

    def event_markets(self, event_id: str) -> list[Market]:
        venue = event_id.split(":", 1)[0]
        return [m for m in self._by_venue.get(venue, {}).values() if m.event_id == event_id]

    def load(self, markets: list[Market], venue: str, fetched_at: float | None = None) -> None:
        """Replace a venue's catalog (used by refresh and by tests/offline fixtures)."""
        self._by_venue[venue] = {m.id: m for m in markets}
        self._health[venue] = {"fetched_at": fetched_at or time.time(), "error": None, "count": len(markets)}

    async def refresh_venue(self, venue: str) -> None:
        t0 = time.time()
        cfg = self.venues[venue]
        last_full = self._health[venue].get("full_at") or 0
        if cfg.get("full_every_s") and self._by_venue[venue] and t0 - last_full < cfg["full_every_s"] and cfg.get("hot"):
            await self._refresh_hot(venue)
            return
        try:
            markets = await self.venues[venue]["fetch"]()
            if not markets:
                raise FetchError("venue returned no markets")
            self.load(markets, venue, time.time())
            self._health[venue]["full_at"] = time.time()
            log.info("venue refreshed", extra={"source": venue, "count": len(markets),
                                               "duration_ms": int((time.time() - t0) * 1000)})
        except Exception as e:  # keep the last good catalog
            self._health[venue]["error"] = str(e)[:200]
            log.warning("venue refresh failed", extra={"source": venue, "status": str(e)[:120]})

    async def _refresh_hot(self, venue: str) -> None:
        cat = self._by_venue[venue]
        watched = {w["market_id"] for w in self.store.watchlist()}
        hot = sorted(cat.values(), key=lambda m: -(m.volume_24h or 0))[:HOT_N]
        ids = {m.id for m in hot} | {w for w in watched if w in cat}
        try:
            q = await self.venues[venue]["hot"]([cat[i].venue_id for i in ids])
            for i in ids:
                m = cat[i]
                upd = q.get(m.venue_id)
                if upd:
                    cat[i] = m.model_copy(update=upd)
            h = self._health[venue]
            h["fetched_at"], h["error"], h["hot_count"] = time.time(), None, len(q)
        except Exception as e:
            self._health[venue]["error"] = str(e)[:200]
            log.warning("hot refresh failed", extra={"source": venue, "status": str(e)[:120]})

    async def refresh(self) -> None:
        """Refresh every venue once (used at startup and in tests)."""
        await asyncio.gather(*(self.refresh_venue(v) for v in self.venues))
        self._maybe_snapshot()
        await self._notify(force=True)

    async def refresh_one(self, venue: str) -> None:
        """One venue's refresh; each venue runs this in its own background loop."""
        await self.refresh_venue(venue)
        self._maybe_snapshot()
        await self._notify()

    async def _notify(self, force: bool = False) -> None:
        now = time.time()
        if not force and now - self._last_notify < LISTENER_MIN_GAP_S:
            return
        self._last_notify = now
        for fn in self.listeners:
            try:
                r = fn()
                if asyncio.iscoroutine(r):
                    await r
            except Exception:
                log.exception("market listener failed")

    def _maybe_snapshot(self) -> None:
        now = time.time()
        if now - self._last_snapshot < SNAPSHOT_EVERY_S:
            return
        self._last_snapshot = now
        watched = {w["market_id"] for w in self.store.watchlist()}
        ranked = sorted((m for m in self.all() if m.prob is not None and m.currency == "USD"),
                        key=lambda m: -(m.volume_24h or 0))[:SNAPSHOT_TOP_N]
        ids = {m.id for m in ranked} | watched
        rows = []
        for mid in ids:
            m = self.get(mid)
            if m and m.prob is not None:
                rows.append((m.id, round(m.fetched_at or now), m.prob, m.bid, m.ask, m.volume))
        self.store.record_snapshots(rows)

    # ---- health --------------------------------------------------------------------
    def freshness(self, venue: str, now: float | None = None) -> str:
        now = now or time.time()
        h = self._health.get(venue) or {}
        fa = h.get("fetched_at")
        if not fa:
            return "unavailable"
        age = now - fa
        if age <= 2.5 * settings.market_refresh_s:
            return "live" if not h.get("error") else "delayed"
        if age <= settings.stale_after_s:
            return "delayed"
        return "stale"

    @staticmethod
    def market_freshness(m: Market, now: float | None = None) -> str:
        """Freshness of one market's quote, from its own fetch time."""
        if not m.fetched_at:
            return "unavailable"
        age = (now or time.time()) - m.fetched_at
        if age <= 2.5 * settings.market_refresh_s:
            return "live"
        if age <= 20 * 60:
            return "delayed"
        return "stale"

    def health(self) -> list[SourceHealth]:
        now = time.time()
        out = []
        for v, h in self._health.items():
            fa = h.get("fetched_at")
            out.append(SourceHealth(source=v, status=self.freshness(v, now), fetched_at=fa,
                                    age_s=round(now - fa, 1) if fa else None, count=len(self._by_venue.get(v, {})),
                                    error=h.get("error")))
        return out

    # ---- history & books -----------------------------------------------------------
    async def history(self, market: Market, range_s: float) -> tuple[list[PricePoint], str]:
        """Venue history when available; falls back to our own recorded snapshots."""
        now = time.time()
        key = (market.id, str(int(range_s)))
        hit = self._hist_cache.get(key)
        if hit and now - hit[0] < 120:
            return hit[1], "venue"
        fn = self.venues.get(market.venue, {}).get("history")
        if fn and market.history_key:
            try:
                start = max(now - range_s, (market.created_time or 0))
                pts = await fn(market.history_key, start, now)
                if pts:
                    if market.prob is not None and pts[-1].t < (market.fetched_at or now) - 60:
                        pts.append(PricePoint(t=market.fetched_at or now, p=market.prob))
                    self._hist_cache[key] = (now, pts)
                    if len(self._hist_cache) > 2000:
                        self._hist_cache.pop(next(iter(self._hist_cache)))
                    return pts, "venue"
            except Exception as e:
                log.warning("history fetch failed", extra={"source": market.venue, "status": str(e)[:120]})
        snaps = self.store.snapshots(market.id, since=now - range_s)
        return [PricePoint(t=s["ts"], p=s["prob"]) for s in snaps], "recorded"

    async def orderbook(self, market: Market) -> dict | None:
        fn = self.venues.get(market.venue, {}).get("book")
        if not fn:
            return None
        now = time.time()
        hit = self._book_cache.get(market.id)
        if hit and now - hit[0] < 15:
            return hit[1]
        key = market.history_key if market.venue == "polymarket" else market.venue_id
        if not key:
            return None
        book = await fn(key)
        book["fetched_at"] = now
        self._book_cache[market.id] = (now, book)
        return book

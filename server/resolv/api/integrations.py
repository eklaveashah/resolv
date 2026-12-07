"""Glue between the market catalog and the optional subsystems (news, forecasting).

Each subsystem is optional: if its module is missing or fails to initialise, the
API keeps serving markets and reports the subsystem as unavailable instead of
pretending it works.
"""
from __future__ import annotations

import logging
import re
import time

from ..schema import Market

log = logging.getLogger("resolv.integrations")

_div_cache: dict = {"ts": 0.0, "data": {}}
_STOP = {"will", "the", "a", "an", "of", "in", "on", "by", "to", "be", "before", "after", "for", "and", "or", "at",
         "is", "than", "more", "less", "2025", "2026", "2027", "who", "what", "which", "win", "next", "yes", "no"}


def attach(S, store) -> None:
    try:
        from ..forecast.model import load_model
        S.model = load_model()
        if S.model is None:
            log.warning("no forecast model artifact found")
    except Exception as e:
        S.model = None
        log.warning("forecast model unavailable", extra={"status": str(e)[:160]})
    try:
        from ..news.service import NewsService

        async def hist(market_id: str):
            m = S.markets.get(market_id)
            if not m:
                return []
            pts, _ = await S.markets.history(m, 7 * 86400)
            return [{"t": p.t, "p": p.p} for p in pts]

        S.news = NewsService(store, S.markets.all, hist, market_lookup=S.markets.get)
        S.markets.listeners.append(_relink(S))
    except Exception as e:
        S.news = None
        log.warning("news service unavailable", extra={"status": str(e)[:160]})


def _relink(S):
    import asyncio

    async def fn():
        if S.news is not None:
            await asyncio.to_thread(S.news.relink)
    return fn


def _tokens(s: str) -> set[str]:
    return {t for t in re.findall(r"[a-z0-9]+", s.lower()) if t not in _STOP and len(t) > 2}


def related_markets(S, m: Market, limit: int = 8) -> list[dict]:
    """Markets on other events/venues with overlapping question terms (Jaccard)."""
    from .app import market_out
    base = _tokens(f"{m.title} {m.event_title or ''}")
    if not base:
        return []
    scored = []
    for x in S.markets.all():
        if x.id == m.id or (m.event_id and x.event_id == m.event_id) or x.prob is None:
            continue
        tk = _tokens(f"{x.title} {x.event_title or ''}")
        if not tk:
            continue
        inter = len(base & tk)
        if inter < 2:
            continue
        j = inter / len(base | tk)
        if j >= 0.2:
            scored.append((j, x))
    scored.sort(key=lambda r: (-r[0], -(r[1].volume_24h or 0)))
    return [market_out(x, extra={"similarity": round(j, 3)}) for j, x in scored[:limit]]


def forecast_for(S, m: Market, history: list[dict] | None) -> dict | None:
    if S.model is None or m.prob is None:
        return None
    try:
        return S.model.predict(m, history or [], time.time())
    except Exception as e:
        log.warning("forecast failed", extra={"status": str(e)[:160]})
        return None


def cached_divergences(S) -> dict[str, float]:
    """Model divergence needs history per market, so it is only computed on demand
    (detail view) and cached there; the screener shows what has been computed."""
    return _div_cache["data"]


def note_divergence(market_id: str, div: float | None) -> None:
    if div is None:
        return
    _div_cache["data"][market_id] = div
    if len(_div_cache["data"]) > 5000:
        _div_cache["data"].pop(next(iter(_div_cache["data"])))

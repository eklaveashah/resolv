"""Manifold Markets public API (play money, "mana"). Shown with a PLAY MONEY label.

Included because it is open, well documented and covers questions the real-money
venues do not; its prices are a different kind of signal and are never mixed
into cross-venue arbitrage calculations.
"""
from __future__ import annotations

import time

from ..http import get_json
from ..schema import Market, PricePoint
from .common import clip_text, map_category, num, prob, ts

BASE = "https://api.manifold.markets/v0"
MIN_BETTORS = 20


def normalize(m: dict, fetched_at: float) -> Market | None:
    if m.get("outcomeType") != "BINARY" or m.get("isResolved"):
        return None
    # Skip thin/personal questions: require a minimum crowd.
    if (num(m.get("uniqueBettorCount")) or 0) < MIN_BETTORS:
        return None
    p = prob(m.get("probability"))
    slugs = m.get("groupSlugs") or []
    return Market(
        id=f"manifold:{m['id']}", venue="manifold", venue_id=m["id"], event_id=None,
        title=clip_text(m.get("question"), 300) or m["id"],
        category=map_category(*[s.replace("-", " ") for s in slugs[:6]], m.get("question")),
        url=m.get("url"), status="open", prob=p, prob_source="venue" if p is not None else None,
        volume=num(m.get("volume")), volume_24h=num(m.get("volume24Hours")),
        liquidity=num(m.get("totalLiquidity")), close_time=ts(m.get("closeTime")),
        created_time=ts(m.get("createdTime")), history_key=m["id"], fetched_at=fetched_at, currency="MANA",
    )


async def fetch_open(limit: int = 500) -> list[Market]:
    d = await get_json(f"{BASE}/search-markets", params={
        "sort": "24-hour-vol", "filter": "open", "contractType": "BINARY", "limit": limit})
    now = time.time()
    return [m for m in (normalize(x, now) for x in (d if isinstance(d, list) else [])) if m]


async def history(contract_id: str, start: float, end: float) -> list[PricePoint]:
    d = await get_json(f"{BASE}/bets", params={"contractId": contract_id, "limit": 1000, "order": "desc"})
    pts = []
    for b in d if isinstance(d, list) else []:
        t, p = ts(b.get("createdTime")), prob(b.get("probAfter"))
        if t is not None and p is not None and start <= t <= end:
            pts.append(PricePoint(t=t, p=p))
    pts.sort(key=lambda x: x.t)
    return pts

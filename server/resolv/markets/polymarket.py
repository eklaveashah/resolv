"""Polymarket public data: Gamma (metadata/prices) + CLOB (history, order book). No auth."""
from __future__ import annotations

import json
import time

from ..http import get_json
from ..schema import Market, PricePoint
from .common import choose_prob, clip_text, map_category, num, prob, ts

GAMMA = "https://gamma-api.polymarket.com"
CLOB = "https://clob.polymarket.com"


def _jl(v) -> list:
    if isinstance(v, list):
        return v
    if isinstance(v, str):
        try:
            r = json.loads(v)
            return r if isinstance(r, list) else []
        except ValueError:
            return []
    return []


def normalize_event(ev: dict, fetched_at: float) -> list[Market]:
    out: list[Market] = []
    tags = [t.get("label", "") for t in (ev.get("tags") or []) if isinstance(t, dict)]
    cat = map_category(*tags, ev.get("title"))
    mkts = [m for m in (ev.get("markets") or []) if m.get("active") and not m.get("closed")]
    multi = len(mkts) > 1
    slug = ev.get("slug")
    for m in mkts:
        outcomes = _jl(m.get("outcomes"))
        if [o.lower() for o in outcomes] != ["yes", "no"]:
            continue
        tokens = _jl(m.get("clobTokenIds"))
        prices = _jl(m.get("outcomePrices"))
        bid, ask, last = prob(m.get("bestBid")), prob(m.get("bestAsk")), prob(m.get("lastTradePrice"))
        if bid == 0:
            bid = None
        if ask is not None and ask >= 1:
            ask = None
        p, src = choose_prob(bid, ask, last)
        if p is None and prices:
            p, src = prob(prices[0]), "venue"
        chg = num(m.get("oneDayPriceChange"))
        outcome = m.get("groupItemTitle") if multi else None
        title = m.get("question") or ev.get("title") or ""
        out.append(Market(
            id=f"polymarket:{m['id']}", venue="polymarket", venue_id=str(m["id"]),
            event_id=f"polymarket:{ev.get('id')}", event_title=clip_text(ev.get("title"), 300),
            title=clip_text(title, 300) or str(m["id"]), outcome=clip_text(outcome, 120), category=cat,
            url=f"https://polymarket.com/event/{slug}" if slug else None, status="open",
            prob=p, prob_source=src, bid=bid, ask=ask, last=last,
            prev_prob_24h=(round(p - chg, 4) if (p is not None and chg is not None and 0 <= p - chg <= 1) else None),
            volume=num(m.get("volumeNum") or m.get("volume")), volume_24h=num(m.get("volume24hr")),
            liquidity=num(m.get("liquidityNum") or m.get("liquidity")),
            open_interest=None, close_time=ts(m.get("endDate") or ev.get("endDate")),
            created_time=ts(m.get("startDate") or m.get("createdAt")),
            rules=clip_text(m.get("description") or ev.get("description"), 2000),
            resolution_source=clip_text(m.get("resolutionSource") or ev.get("resolutionSource"), 300),
            mutually_exclusive_group=bool(ev.get("negRisk") or ev.get("enableNegRisk")) and multi,
            history_key=str(tokens[0]) if tokens else None, fetched_at=fetched_at, currency="USD",
        ))
    return out


async def fetch_open(max_pages: int = 40, page_size: int = 50) -> list[Market]:
    out: list[Market] = []
    for page in range(max_pages):
        d = await get_json(f"{GAMMA}/events", params={
            "limit": page_size, "offset": page * page_size, "active": "true", "closed": "false",
            "order": "volume24hr", "ascending": "false"})
        if not isinstance(d, list) or not d:
            break
        now = time.time()
        for ev in d:
            out.extend(normalize_event(ev, now))
        if len(d) < page_size:
            break
    return out


async def history(token_id: str, start: float, end: float) -> list[PricePoint]:
    """Price history. The CLOB rejects explicit start/end windows longer than ~2 weeks,
    so longer ranges use its `interval` presets and are trimmed to `start`."""
    span = end - start
    if span <= 13 * 86400:
        params = {"market": token_id, "startTs": int(start), "endTs": int(end), "fidelity": 5 if span <= 2 * 86400 else 60}
    elif span <= 31 * 86400:
        params = {"market": token_id, "interval": "1m", "fidelity": 60}
    else:
        params = {"market": token_id, "interval": "max", "fidelity": 720}
    d = await get_json(f"{CLOB}/prices-history", params=params)
    pts = []
    for h in (d.get("history") or []) if isinstance(d, dict) else []:
        t, p = num(h.get("t")), prob(h.get("p"))
        if t is not None and p is not None and start <= t <= end:
            pts.append(PricePoint(t=t, p=p))
    return pts


async def orderbook(token_id: str) -> dict:
    d = await get_json(f"{CLOB}/book", params={"token_id": token_id})
    def lv(rows):
        res = []
        for r in rows or []:
            p, s = prob(r.get("price")), num(r.get("size"))
            if p is not None and s is not None:
                res.append([p, s])
        return res
    return {"bids": sorted(lv(d.get("bids")), key=lambda x: -x[0])[:25],
            "asks": sorted(lv(d.get("asks")), key=lambda x: x[0])[:25]}

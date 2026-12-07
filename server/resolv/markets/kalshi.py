"""Kalshi public market data (no auth): https://api.elections.kalshi.com/trade-api/v2

Prices are published as dollar strings (``yes_bid_dollars`` ...), quantities as
``*_fp`` strings. Multivariate combo markets (KXMVE*) are excluded: they are
parlays, not standalone questions.
"""
from __future__ import annotations

import time

from ..http import get_json
from ..schema import Market, PricePoint
from .common import choose_prob, clip_text, map_category, num, prob, ts

BASE = "https://api.elections.kalshi.com/trade-api/v2"


def normalize_event(ev: dict, fetched_at: float) -> list[Market]:
    out: list[Market] = []
    markets = ev.get("markets") or []
    series = ev.get("series_ticker") or ""
    event_ticker = ev.get("event_ticker") or ""
    if not event_ticker or event_ticker.startswith("KXMVE"):
        return out
    cat = map_category(ev.get("category"), ev.get("title"))
    multi = len(markets) > 1
    for m in markets:
        if m.get("market_type") not in (None, "binary"):
            continue
        status = m.get("status")
        if status not in ("active", "open"):
            continue
        bid, ask, last = prob(m.get("yes_bid_dollars")), prob(m.get("yes_ask_dollars")), prob(m.get("last_price_dollars"))
        if bid == 0:
            bid = None
        if ask is not None and ask >= 1:
            ask = None
        p, src = choose_prob(bid, ask, last)
        title = m.get("title") or ev.get("title") or ""
        outcome = m.get("yes_sub_title") if multi else None
        if multi and outcome and outcome.lower() not in title.lower():
            title = f"{ev.get('title')}: {outcome}"
        rules = " ".join(x for x in (m.get("rules_primary"), (m.get("rules_secondary") or "").strip()) if x)
        prev = prob(m.get("previous_price_dollars"))
        out.append(Market(
            id=f"kalshi:{m['ticker']}", venue="kalshi", venue_id=m["ticker"],
            event_id=f"kalshi:{event_ticker}", event_title=clip_text(ev.get("title"), 300),
            title=clip_text(title, 300) or m["ticker"], outcome=clip_text(outcome, 120), category=cat,
            url=f"https://kalshi.com/markets/{series.lower()}" if series else None,
            status="open", prob=p, prob_source=src, bid=bid, ask=ask, last=last,
            prev_prob_24h=prev if prev else None,
            volume=num(m.get("volume_fp")), volume_24h=num(m.get("volume_24h_fp")),
            liquidity=num(m.get("liquidity_dollars")), open_interest=num(m.get("open_interest_fp")),
            close_time=ts(m.get("close_time")), created_time=ts(m.get("open_time") or m.get("created_time")),
            rules=clip_text(rules, 2000), resolution_source=", ".join(
                s.get("name", "") for s in (ev.get("settlement_sources") or [])[:4] if isinstance(s, dict)) or None,
            mutually_exclusive_group=bool(ev.get("mutually_exclusive")) and multi,
            history_key=f"{series}|{m['ticker']}", fetched_at=fetched_at, currency="USD",
        ))
    return out


MIN_VOLUME = 100  # contracts traded; drops never-traded listings (most of Kalshi's catalog)


async def fetch_open(max_pages: int = 150, page_size: int = 200, min_volume: float = MIN_VOLUME) -> list[Market]:
    """Full crawl of open events (≈ 700 pages-worth of listings are filtered to active markets)."""
    out: list[Market] = []
    cursor = None
    for _ in range(max_pages):
        params = {"limit": page_size, "status": "open", "with_nested_markets": "true"}
        if cursor:
            params["cursor"] = cursor
        d = await get_json(f"{BASE}/events", params=params)
        now = time.time()
        for ev in d.get("events") or []:
            out.extend(m for m in normalize_event(ev, now) if (m.volume or 0) >= min_volume)
        cursor = d.get("cursor")
        if not cursor:
            break
    return out


async def quotes(tickers: list[str]) -> dict[str, dict]:
    """Fresh quotes for specific tickers (batched, 100 per request)."""
    out: dict[str, dict] = {}
    for i in range(0, len(tickers), 100):
        chunk = tickers[i:i + 100]
        d = await get_json(f"{BASE}/markets", params={"tickers": ",".join(chunk), "limit": 100})
        now = time.time()
        for m in d.get("markets") or []:
            if m.get("status") not in ("active", "open"):
                continue
            bid, ask, last = prob(m.get("yes_bid_dollars")), prob(m.get("yes_ask_dollars")), prob(m.get("last_price_dollars"))
            if bid == 0:
                bid = None
            if ask is not None and ask >= 1:
                ask = None
            p, src = choose_prob(bid, ask, last)
            out[m["ticker"]] = {"bid": bid, "ask": ask, "last": last, "prob": p, "prob_source": src,
                                "volume": num(m.get("volume_fp")), "volume_24h": num(m.get("volume_24h_fp")),
                                "open_interest": num(m.get("open_interest_fp")), "fetched_at": now}
    return out


async def history(history_key: str, start: float, end: float) -> list[PricePoint]:
    series, ticker = history_key.split("|", 1)
    span = end - start
    interval = 1 if span <= 2 * 86400 else (60 if span <= 45 * 86400 else 1440)
    d = await get_json(f"{BASE}/series/{series}/markets/{ticker}/candlesticks",
                       params={"start_ts": int(start), "end_ts": int(end), "period_interval": interval})
    pts: list[PricePoint] = []
    for c in d.get("candlesticks") or []:
        t = num(c.get("end_period_ts"))
        pr = c.get("price") or {}
        p = prob(pr.get("close_dollars")) if isinstance(pr, dict) else None
        if p is None:
            yb, ya = c.get("yes_bid") or {}, c.get("yes_ask") or {}
            b, a = prob(yb.get("close_dollars")), prob(ya.get("close_dollars"))
            p, _ = choose_prob(b, a, None)
        if t is not None and p is not None:
            pts.append(PricePoint(t=t, p=p))
    return pts


async def orderbook(ticker: str) -> dict:
    d = await get_json(f"{BASE}/markets/{ticker}/orderbook")
    ob = d.get("orderbook_fp") or d.get("orderbook") or {}
    # Kalshi books list YES bids and NO bids; a NO bid at x == a YES ask at 1-x.
    def levels(key_d: str, key_c: str) -> list[list[float]]:
        rows = ob.get(key_d) or ob.get(key_c) or []
        res = []
        for r in rows:
            if isinstance(r, (list, tuple)) and len(r) >= 2:
                p, s = num(r[0]), num(r[1])
                if p is not None and p > 1:
                    p = p / 100.0
                if p is not None and s is not None:
                    res.append([p, s])
        return res
    yes = levels("yes_dollars", "yes")
    no = levels("no_dollars", "no")
    bids = sorted(yes, key=lambda x: -x[0])
    asks = sorted([[round(1 - p, 4), s] for p, s in no], key=lambda x: x[0])
    return {"bids": bids[:25], "asks": asks[:25]}

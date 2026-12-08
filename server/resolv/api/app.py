"""Resolv HTTP API + static terminal.

Run:  cd server && uvicorn resolv.api.app:app --port 8000
Docs: docs/API.md
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
import math
import re
import time
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .. import __version__
from ..config import settings
from ..logging_setup import setup_logging
from ..markets.service import MarketService
from ..schema import Market
from ..store import get_store
from .security import BodyLimit, RateLimiter, RequestModel, SecurityHeaders, WriteGuard, client_key
from starlette.middleware.trustedhost import TrustedHostMiddleware

setup_logging()
log = logging.getLogger("resolv.api")

MARKET_ID_RE = re.compile(r"^(kalshi|polymarket|manifold):[A-Za-z0-9._\-]{1,128}$")
RANGES = {"1d": 86400, "1w": 7 * 86400, "1m": 30 * 86400, "3m": 90 * 86400, "all": 730 * 86400}


class State:
    markets: MarketService
    news = None          # resolv.news.service.NewsService
    model = None         # resolv.forecast.model.ForecastModel
    started_at: float = time.time()
    tasks: list[asyncio.Task] = []


S = State()


async def _loop(fn, every: float, name: str):
    while True:
        try:
            await fn()
        except Exception:
            log.exception("background loop failed", extra={"source": name})
        await asyncio.sleep(every)


@contextlib.asynccontextmanager
async def lifespan(app: FastAPI):
    store = get_store()
    S.markets = MarketService(store)
    from . import integrations
    integrations.attach(S, store)
    if settings.background and not settings.offline:
        for v in S.markets.venues:
            S.tasks.append(asyncio.create_task(
                _loop(lambda v=v: S.markets.refresh_one(v), settings.market_refresh_s, f"markets:{v}")))
        if S.news is not None:
            async def news_refresh():
                await asyncio.sleep(5)
                await S.news.refresh()
            S.tasks.append(asyncio.create_task(_loop(news_refresh, settings.news_refresh_s, "news")))
    yield
    for t in S.tasks:
        t.cancel()
    from ..http import aclose
    await aclose()


app = FastAPI(title="Resolv API", version=__version__, lifespan=lifespan, docs_url="/api/docs",
              openapi_url="/api/openapi.json", redoc_url=None)
app.add_middleware(WriteGuard, allowed_hosts=settings.allowed_hosts, token=settings.write_token)
app.add_middleware(SecurityHeaders)
if "*" not in settings.allowed_hosts:
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=[h.strip("[]") for h in settings.allowed_hosts] + list(settings.allowed_hosts))
app.add_middleware(BodyLimit)
app.add_middleware(CORSMiddleware, allow_origins=list(settings.cors_origins), allow_methods=["GET", "POST", "DELETE"],
                   allow_headers=["Content-Type"], allow_credentials=False, max_age=600)


# ---------------------------------------------------------------------------------------
# Serialization helpers
# ---------------------------------------------------------------------------------------
def _f(x: float | None, nd: int = 4) -> float | None:
    if x is None or (isinstance(x, float) and (math.isnan(x) or math.isinf(x))):
        return None
    return round(x, nd)


def market_out(m: Market, now: float | None = None, extra: dict | None = None) -> dict:
    now = now or time.time()
    d = m.model_dump()
    d.pop("rules", None)
    spread = m.spread
    d["spread"] = _f(spread)
    d["move_24h"] = _f(m.prob - m.prev_prob_24h) if (m.prob is not None and m.prev_prob_24h is not None) else None
    d["freshness"] = S.markets.market_freshness(m, now)
    d["age_s"] = round(now - m.fetched_at, 1) if m.fetched_at else None
    d["days_to_close"] = _f((m.close_time - now) / 86400, 2) if m.close_time else None
    d["play_money"] = m.currency != "USD"
    if extra:
        d.update(extra)
    return d


def _get_market(market_id: str) -> Market:
    if not MARKET_ID_RE.match(market_id):
        raise HTTPException(400, "invalid market id")
    m = S.markets.get(market_id)
    if not m:
        raise HTTPException(404, "market not found (it may have closed or not been loaded yet)")
    return m


def _text_match(m: Market, terms: list[str]) -> bool:
    hay = f"{m.title} {m.event_title or ''} {m.outcome or ''} {m.venue_id}".lower()
    return all(t in hay for t in terms)


# ---------------------------------------------------------------------------------------
# Health & sources
# ---------------------------------------------------------------------------------------
@app.get("/api/health")
def health():
    venues = [h.model_dump() for h in S.markets.health()]
    ok = any(v["status"] in ("live", "delayed") for v in venues)
    return {"ok": ok, "version": __version__, "uptime_s": round(time.time() - S.started_at),
            "markets": len(S.markets.all()), "offline": settings.offline, "venues": venues,
            "news": S.news.health() if S.news else [], "model": bool(S.model),
            "analyst_mode": "llm" if settings.anthropic_api_key else "extractive"}


@app.get("/api/sources")
def sources():
    return {"venues": [h.model_dump() for h in S.markets.health()], "news": S.news.health() if S.news else []}


# ---------------------------------------------------------------------------------------
# Markets
# ---------------------------------------------------------------------------------------
SortKey = Literal["volume_24h", "volume", "liquidity", "move", "closing", "prob", "spread", "divergence", "news"]


@app.get("/api/markets")
def list_markets(
    q: str | None = Query(None, max_length=120),
    venue: list[Literal["kalshi", "polymarket", "manifold"]] | None = Query(None),
    category: list[str] | None = Query(None),
    min_prob: float = Query(0.0, ge=0, le=1), max_prob: float = Query(1.0, ge=0, le=1),
    min_volume_24h: float = Query(0.0, ge=0), min_liquidity: float = Query(0.0, ge=0),
    max_spread: float | None = Query(None, ge=0, le=1),
    min_move: float = Query(0.0, ge=0, le=1),
    closes_within_days: float | None = Query(None, gt=0, le=3650),
    include_play_money: bool = Query(True),
    has_news: bool = Query(False),
    min_days_to_close: float = Query(0.0, ge=0, le=3650, description="exclude markets closing sooner (e.g. in-play games)"),
    include_closed: bool = Query(False, description="include markets past their close time but not yet settled"),
    one_per_event: bool = Query(False, description="keep only the top-ranked market of each event"),
    sort: SortKey = Query("volume_24h"), desc: bool = Query(True),
    limit: int = Query(50, ge=1, le=500), offset: int = Query(0, ge=0, le=100000),
):
    now = time.time()
    terms = [t for t in (q or "").lower().split() if t][:8]
    cats = set(category or [])
    venues = set(venue or [])
    news_counts = S.news.market_counts() if S.news and hasattr(S.news, "market_counts") else {}
    divs = integrations_divergences()
    rows: list[tuple[Market, dict]] = []
    for m in S.markets.all():
        if m.prob is None:
            continue
        if venues and m.venue not in venues:
            continue
        if cats and m.category not in cats:
            continue
        if not include_play_money and m.currency != "USD":
            continue
        if not (min_prob <= m.prob <= max_prob):
            continue
        if (m.volume_24h or 0) < min_volume_24h or (m.liquidity or 0) < min_liquidity:
            continue
        sp = m.spread
        if max_spread is not None and (sp is None or sp > max_spread):
            continue
        mv = (m.prob - m.prev_prob_24h) if m.prev_prob_24h is not None else None
        if min_move > 0 and (mv is None or abs(mv) < min_move):
            continue
        if m.close_time and not include_closed and m.close_time < now:
            continue
        if min_days_to_close and (not m.close_time or m.close_time - now < min_days_to_close * 86400):
            continue
        if closes_within_days is not None and (not m.close_time or not (now < m.close_time <= now + closes_within_days * 86400)):
            continue
        if terms and not _text_match(m, terms):
            continue
        nc = news_counts.get(m.id, 0)
        if has_news and nc == 0:
            continue
        rows.append((m, {"news_count": nc, "divergence": divs.get(m.id)}))

    def key(r):
        m, ex = r
        if sort == "volume_24h": return m.volume_24h or 0
        if sort == "volume": return m.volume or 0
        if sort == "liquidity": return m.liquidity or 0
        if sort == "move": return abs(m.prob - m.prev_prob_24h) if m.prev_prob_24h is not None else -1
        if sort == "closing": return -(m.close_time or 9e12) if desc else (m.close_time or 9e12)
        if sort == "prob": return m.prob
        if sort == "spread": return m.spread if m.spread is not None else -1
        if sort == "divergence": return abs(ex["divergence"]) if ex["divergence"] is not None else -1
        if sort == "news": return ex["news_count"]
        return 0
    rev = desc if sort != "closing" else True
    rows.sort(key=key, reverse=rev)
    if one_per_event:
        seen: set[str] = set()
        deduped = []
        for r in rows:
            ev = r[0].event_id or r[0].id
            if ev in seen:
                continue
            seen.add(ev)
            deduped.append(r)
        rows = deduped
    total = len(rows)
    page = rows[offset: offset + limit]
    return {"items": [market_out(m, now, ex) for m, ex in page], "total": total, "as_of": now,
            "venues": [h.model_dump() for h in S.markets.health()]}


@app.get("/api/categories")
def categories():
    counts: dict[str, int] = {}
    for m in S.markets.all():
        counts[m.category] = counts.get(m.category, 0) + 1
    return {"categories": sorted(({"name": k, "count": v} for k, v in counts.items()), key=lambda x: -x["count"])}


@app.get("/api/markets/{market_id}")
async def market_detail(market_id: str):
    m = _get_market(market_id)
    now = time.time()
    from . import integrations
    fc = None
    if S.model is not None and m.venue in S.model.art.get("venues", []):
        pts, _ = await S.markets.history(m, RANGES["1m"])
        fc = integrations.forecast_for(S, m, [{"t": p.t, "p": p.p} for p in pts])
        integrations.note_divergence(m.id, fc["divergence"] if fc else None)
    event = [market_out(x, now) for x in S.markets.event_markets(m.event_id)] if m.event_id else []
    event.sort(key=lambda x: -(x["prob"] or 0))
    out = {
        "market": market_out(m, now, {"rules": m.rules}),
        "event_markets": event[:60],
        "related": integrations.related_markets(S, m, limit=8),
        "news": S.news.for_market(m.id, limit=20) if S.news else [],
        "forecast": fc,
        "watching": any(w["market_id"] == m.id for w in get_store().watchlist()),
    }
    return out


@app.get("/api/markets/{market_id}/history")
async def market_history(market_id: str, range: Literal["1d", "1w", "1m", "3m", "all"] = "1w"):
    m = _get_market(market_id)
    pts, src = await S.markets.history(m, RANGES[range])
    return {"market_id": m.id, "range": range, "source": src,
            "points": [{"t": p.t, "p": _f(p.p)} for p in pts], "fetched_at": time.time()}


@app.get("/api/markets/{market_id}/book")
async def market_book(market_id: str):
    m = _get_market(market_id)
    try:
        book = await S.markets.orderbook(m)
    except Exception as e:
        raise HTTPException(502, f"order book unavailable from {m.venue}: {str(e)[:120]}")
    if book is None:
        raise HTTPException(404, f"{m.venue} does not publish an order book")
    return {"market_id": m.id, **book}


@app.get("/api/markets/{market_id}/forecast")
async def market_forecast(market_id: str):
    m = _get_market(market_id)
    from . import integrations
    pts, _ = await S.markets.history(m, RANGES["1m"])
    fc = integrations.forecast_for(S, m, [{"t": p.t, "p": p.p} for p in pts])
    integrations.note_divergence(m.id, fc["divergence"] if fc else None)
    if fc is None:
        return {"available": False, "reason": "No validated model artifact loaded, or insufficient price history."}
    return {"available": True, **fc}


def integrations_divergences() -> dict[str, float]:
    from . import integrations
    return integrations.cached_divergences(S)


# ---------------------------------------------------------------------------------------
# Search (command palette)
# ---------------------------------------------------------------------------------------
@app.get("/api/search")
def search(q: str = Query(..., min_length=1, max_length=120), limit: int = Query(12, ge=1, le=50)):
    terms = [t for t in q.lower().split() if t][:8]
    ms = [m for m in S.markets.all() if m.prob is not None and _text_match(m, terms)]
    ms.sort(key=lambda m: -(m.volume_24h or 0))
    news = S.news.items(limit=6, q=q) if S.news else []
    events = S.news.search_events(q, limit=5) if S.news else []
    return {"markets": [market_out(m) for m in ms[:limit]], "news": news, "events": events}


# ---------------------------------------------------------------------------------------
# Watchlist
# ---------------------------------------------------------------------------------------
class WatchIn(RequestModel):
    market_id: str = Field(..., max_length=140)
    note: str | None = Field(None, max_length=280)


@app.get("/api/watchlist")
def watchlist_get():
    now = time.time()
    out = []
    for w in get_store().watchlist():
        m = S.markets.get(w["market_id"])
        out.append({**w, "market": market_out(m, now) if m else None,
                    "missing": m is None})
    return {"items": out}


@app.post("/api/watchlist")
def watchlist_add(body: WatchIn):
    if not MARKET_ID_RE.match(body.market_id):
        raise HTTPException(400, "invalid market id")
    if not S.markets.get(body.market_id):
        raise HTTPException(404, "market not found")
    if len(get_store().watchlist()) >= 500:
        raise HTTPException(400, "watchlist is full (500)")
    get_store().watch_add(body.market_id, body.note)
    return {"ok": True}


@app.delete("/api/watchlist/{market_id}")
def watchlist_remove(market_id: str):
    if not MARKET_ID_RE.match(market_id):
        raise HTTPException(400, "invalid market id")
    get_store().watch_remove(market_id)
    return {"ok": True}


# ---------------------------------------------------------------------------------------
# Website + terminal static files
# ---------------------------------------------------------------------------------------
WEBSITE_FILES = {"index.html", "methodology.html", "404.html", "style.css", "script.js", "robots.txt",
                 "sitemap.xml", "og.png", "favicon.svg", "terminal-preview.png"}


@app.get("/", include_in_schema=False)
def root():
    return RedirectResponse("/terminal/")


@app.get("/site/{name}", include_in_schema=False)
def website_file(name: str):
    if name not in WEBSITE_FILES:
        raise HTTPException(404)
    p = settings.website_dir / name
    if not p.is_file():
        raise HTTPException(404)
    return FileResponse(p)


@app.get("/site", include_in_schema=False)
def website_index():
    return RedirectResponse("/site/index.html")


_term = Path(settings.terminal_dir)
_term.mkdir(parents=True, exist_ok=True)
app.mount("/terminal", StaticFiles(directory=str(_term), html=True), name="terminal")


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    # Report where and why, but never echo the submitted values back (they may be huge, hostile, or
    # not representable in JSON, e.g. NaN, which made the default handler fail with a 500).
    detail = [{"type": e.get("type"), "loc": list(e.get("loc", ())), "msg": e.get("msg")} for e in exc.errors()]
    return JSONResponse({"detail": detail}, status_code=422)


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    log.exception("unhandled error", extra={"path": request.url.path})
    return JSONResponse({"error": "internal error"}, status_code=500)


# Register optional routers (news, analyst, quant, portfolio, model). Imported last.
from . import routes_extra  # noqa: E402,F401

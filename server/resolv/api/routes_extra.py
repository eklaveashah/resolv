"""News, events, cross-market, quant, portfolio, model and analyst endpoints."""
from __future__ import annotations

import time
from typing import Literal

import numpy as np
from fastapi import HTTPException, Path, Query, Request
from pydantic import BaseModel, Field

from ..quant import consistency, opportunity
from ..quant.kelly import kalshi_fee_per_contract, kelly_binary
from ..quant.montecarlo import Position, simulate
from ..quant.risk import portfolio_risk, scenario
from ..store import get_store
from .app import MARKET_ID_RE, S, _get_market, app, market_out
from .security import RateLimiter, RequestModel, client_key

_analyst_rl = RateLimiter(limit=12, window_s=60)
_sim_rl = RateLimiter(limit=30, window_s=60)
_cache: dict[str, tuple[float, object]] = {}


def _cached(key: str, ttl: float, fn):
    hit = _cache.get(key)
    now = time.time()
    if hit and now - hit[0] < ttl:
        return hit[1]
    v = fn()
    _cache[key] = (now, v)
    return v


def _need_news():
    if S.news is None:
        raise HTTPException(503, "news service unavailable")


# ---------------------------------------------------------------------------------------
# News & events
# ---------------------------------------------------------------------------------------
@app.get("/api/news")
def news(limit: int = Query(60, ge=1, le=300), q: str | None = Query(None, max_length=120),
         topic: str | None = Query(None, max_length=40), linked_only: bool = False,
         source: str | None = Query(None, max_length=40)):
    _need_news()
    return {"items": S.news.items(limit=limit, q=q, topic=topic, linked_only=linked_only, source=source),
            "sources": S.news.health(), "as_of": time.time()}


@app.get("/api/markets/{market_id}/news")
async def market_news(market_id: str, limit: int = Query(20, ge=1, le=50)):
    m = _get_market(market_id)
    _need_news()
    return {"market_id": m.id, "items": await S.news.for_market_with_moves(m.id, limit)}


@app.get("/api/events")
def events(limit: int = Query(40, ge=1, le=200), topic: str | None = Query(None, max_length=40)):
    _need_news()
    return {"items": S.news.events(limit=limit, topic=topic), "as_of": time.time()}


@app.get("/api/events/{event_id}")
def event(event_id: str):
    _need_news()
    if len(event_id) > 40:
        raise HTTPException(400, "invalid id")
    e = S.news.event(event_id)
    if not e:
        raise HTTPException(404, "event not found (events are rebuilt as news arrives)")
    return e


@app.get("/api/catalysts")
def catalysts(days: int = Query(14, ge=1, le=90), limit: int = Query(120, ge=1, le=400)):
    _need_news()
    rows = S.news.catalysts(days, limit)
    mk = {m.id: m for m in S.markets.all()}
    for r in rows:
        r["markets"] = [market_out(mk[i]) for i in r["market_ids"][:5] if i in mk]
    return {"items": rows, "as_of": time.time()}


# ---------------------------------------------------------------------------------------
# Cross-market intelligence & opportunities
# ---------------------------------------------------------------------------------------
def _scan():
    return consistency.scan(S.markets.all())


@app.get("/api/crossmarket")
def crossmarket():
    res = _cached("scan", 90, _scan)
    return {**res, "as_of": _cache["scan"][0],
            "note": "Candidates only. None of these is risk-free: resolution rules, fees, liquidity and settlement must be verified."}


@app.get("/api/opportunities")
def opportunities(limit: int = Query(40, ge=1, le=200)):
    res = _cached("scan", 90, _scan)
    rows = []
    for c in res["cross_venue"]:
        for side, other in (("a", "b"), ("b", "a")):
            m = S.markets.get(c[side]["id"])
            if not m or m.prob is None:
                continue
            sc = opportunity.score(m.prob, c[other]["prob"], spread=m.spread, volume_24h=m.volume_24h,
                                   days_to_close=((m.close_time - time.time()) / 86400) if m.close_time else None,
                                   freshness=S.markets.market_freshness(m), reliability=0.6, kind="Cross-venue gap")
            if sc["score"] > 0:
                rows.append({"market": market_out(m), "reference": {"kind": "other venue", **c[other]},
                             **sc, "caveats": c["caveats"]})
    model_rel = 0.0
    if S.model is not None:
        card = S.model.model_card() if hasattr(S.model, "model_card") else {}
        model_rel = 1.0 if card.get("status") == "validated" else 0.0
    rows.sort(key=lambda r: -r["score"])
    return {"items": rows[:limit], "model_reliability": model_rel,
            "method": opportunity.__doc__, "as_of": time.time(),
            "note": "Scores rank where to look. They are not predictions of profit."}


# ---------------------------------------------------------------------------------------
# Quant tools
# ---------------------------------------------------------------------------------------
class KellyIn(RequestModel):
    p: float = Field(..., ge=0, le=1, description="your probability of YES")
    market_id: str | None = Field(None, max_length=140)
    price: float | None = Field(None, gt=0, lt=1)
    bid: float | None = Field(None, gt=0, lt=1)
    ask: float | None = Field(None, gt=0, lt=1)
    side: Literal["YES", "NO", "auto"] = "auto"
    fraction: float = Field(0.25, gt=0, le=1)
    max_fraction: float = Field(0.2, gt=0, le=1)
    bankroll: float | None = Field(None, gt=0, le=1e9)
    fee_per_contract: float | None = Field(None, ge=0, lt=0.5)


@app.post("/api/quant/kelly")
def quant_kelly(body: KellyIn):
    price, bid, ask, fee, venue = body.price, body.bid, body.ask, body.fee_per_contract, None
    if body.market_id:
        m = _get_market(body.market_id)
        if m.currency != "USD":
            raise HTTPException(400, "Kelly sizing is only offered for real-money markets")
        price, bid, ask, venue = m.prob, m.bid, m.ask, m.venue
    if price is None and bid is None and ask is None:
        raise HTTPException(400, "provide market_id or a price")
    if fee is None:
        fee = kalshi_fee_per_contract(price or ask or bid) if venue == "kalshi" else 0.0
    try:
        r = kelly_binary(body.p, price, side=body.side, bid=bid, ask=ask, fee_per_contract=fee,
                         fraction=body.fraction, max_fraction=body.max_fraction, bankroll=body.bankroll)
    except ValueError as e:
        raise HTTPException(400, str(e))
    out = r.to_dict()
    out["fee_source"] = ("Kalshi published taker formula (approximation; verify)" if venue == "kalshi" and body.fee_per_contract is None
                         else "user supplied" if body.fee_per_contract is not None else "assumed zero (verify venue fees)")
    out["disclaimer"] = "Sizing is a function of YOUR probability. It is not a recommendation to trade."
    return out


class SimPos(RequestModel):
    side: Literal["YES", "NO"]
    stake: float = Field(..., gt=0, le=1e7)
    entry_price: float = Field(..., gt=0, lt=1)
    prob: float = Field(..., ge=0, le=1)
    fee_per_contract: float = Field(0.0, ge=0, lt=0.5)


class SimIn(RequestModel):
    positions: list[SimPos] = Field(..., min_length=1, max_length=50)
    correlation: list[list[float]] | None = Field(None, max_length=50)
    n_paths: int = Field(50_000, ge=1000, le=200_000)
    seed: int = Field(7, ge=0, le=2**32 - 1)


@app.post("/api/quant/simulate")
def quant_simulate(body: SimIn, request: Request):
    if not _sim_rl.allow(client_key(request)):
        raise HTTPException(429, "too many simulations; wait a minute")
    n = len(body.positions)
    R = None
    if body.correlation is not None:
        if len(body.correlation) != n or any(len(row) != n for row in body.correlation):
            raise HTTPException(400, "correlation must be an n×n matrix with entries in [-1, 1]")
        R = np.array(body.correlation, dtype=float)
        if R.shape != (n, n) or not np.all(np.abs(R) <= 1):
            raise HTTPException(400, "correlation must be an n×n matrix with entries in [-1, 1]")
    pos = [Position(p.side, p.stake, p.entry_price, p.prob, p.fee_per_contract) for p in body.positions]
    return simulate(pos, R, n_paths=body.n_paths, seed=body.seed)


# ---------------------------------------------------------------------------------------
# Paper portfolio
# ---------------------------------------------------------------------------------------
class PositionIn(RequestModel):
    market_id: str = Field(..., max_length=140)
    side: Literal["YES", "NO"]
    stake: float = Field(..., gt=0, le=1e7)
    entry_prob: float | None = Field(None, gt=0, lt=1, description="YES price paid; defaults to current ask/bid")
    my_prob: float | None = Field(None, ge=0, le=1)
    note: str | None = Field(None, max_length=280)


def _rows():
    rows = []
    for p in get_store().positions():
        m = S.markets.get(p["market_id"])
        rows.append({**p, "market": market_out(m) if m else None})
    return rows


@app.get("/api/portfolio")
def portfolio():
    rows = _rows()
    live = [r for r in rows if r["market"]]
    risk = portfolio_risk(live) if live else {"positions": [], "summary": None}
    return {"positions": risk["positions"] + [r for r in rows if not r["market"]],
            **{k: v for k, v in risk.items() if k != "positions"},
            "disclaimer": "Paper portfolio. No orders are sent to any venue."}


@app.post("/api/portfolio/positions")
def portfolio_add(body: PositionIn):
    m = _get_market(body.market_id)
    if m.currency != "USD":
        raise HTTPException(400, "paper positions are only offered for real-money markets")
    entry = body.entry_prob
    if entry is None:
        entry = (m.ask if body.side == "YES" else m.bid) or m.prob
    if entry is None or not 0 < entry < 1:
        raise HTTPException(400, "no usable price for this market")
    if len(get_store().positions()) >= 200:
        raise HTTPException(400, "portfolio is full (200 positions)")
    fee = kalshi_fee_per_contract(entry) if m.venue == "kalshi" else 0.0
    pid = get_store().position_add(m.id, body.side, body.stake, entry, fee, body.my_prob, body.note)
    return {"ok": True, "id": pid, "entry_prob": entry, "fee_per_contract": fee}


@app.delete("/api/portfolio/positions/{pid}")
def portfolio_remove(pid: int = Path(..., ge=1, le=2**62)):
    get_store().position_remove(pid)
    return {"ok": True}


class ScenarioIn(RequestModel):
    outcomes: dict[str, bool] = Field(..., max_length=200)


@app.post("/api/portfolio/scenario")
def portfolio_scenario(body: ScenarioIn):
    for k in body.outcomes:
        if not MARKET_ID_RE.match(k):
            raise HTTPException(400, "invalid market id")
    return scenario([r for r in _rows() if r["market"]], body.outcomes)


# ---------------------------------------------------------------------------------------
# Model
# ---------------------------------------------------------------------------------------
@app.get("/api/model")
def model():
    if S.model is None:
        return {"available": False, "status": "unavailable",
                "reason": "No trained model artifact is installed. See research/README.md to train and evaluate one."}
    card = S.model.model_card()
    return {"available": True, **card}


# ---------------------------------------------------------------------------------------
# Analyst
# ---------------------------------------------------------------------------------------
class AskIn(RequestModel):
    question: str = Field(..., min_length=3, max_length=500)
    market_id: str | None = Field(None, max_length=140)


@app.post("/api/analyst")
async def analyst(body: AskIn, request: Request):
    if not _analyst_rl.allow(client_key(request)):
        raise HTTPException(429, "too many questions; wait a minute")
    if body.market_id and not MARKET_ID_RE.match(body.market_id):
        raise HTTPException(400, "invalid market id")
    from ..analyst.engine import Analyst
    return await Analyst(S).answer(body.question.strip(), body.market_id)


@app.get("/api/model/report")
def model_report():
    """The research evaluation and backtest reports the model card is based on."""
    from ..config import REPO_ROOT
    import json as _json
    out = {}
    for k, name in (("evaluation", "evaluation.json"), ("backtest", "backtest.json")):
        p = REPO_ROOT / "research" / "reports" / name
        out[k] = _json.loads(p.read_text()) if p.is_file() else None
    return out


@app.get("/api/graph")
def evidence_graph():
    """Evidence graph of the live board (contracts, events, headlines, names, links)."""
    from ..graph import build

    def make():
        return build(S.markets.all(), S.markets.get, S.news, _cached("scan", 90, _scan))
    return _cached("graph", 60, make)

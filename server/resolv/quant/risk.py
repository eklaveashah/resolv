"""Position and portfolio risk analytics for binary contracts.

Correlations between prediction markets are rarely estimable (little joint
history), so ``heuristic_correlation`` uses labelled ASSUMPTIONS, returned with
every result so the UI can show them.
"""
from __future__ import annotations

import math
from typing import Sequence

import numpy as np

from .montecarlo import Position, simulate

SAME_EVENT_DEFAULT = 0.5
SAME_CATEGORY_DEFAULT = 0.1


def position_metrics(side: str, stake: float, entry_prob: float, market_prob: float | None,
                     my_prob: float | None = None, fee_per_contract: float = 0.0, bid: float | None = None,
                     ask: float | None = None) -> dict:
    pos = Position(side=side, stake=stake, entry_price=entry_prob, prob=market_prob or entry_prob,
                   fee_per_contract=fee_per_contract)
    c = pos.contracts
    pnl_yes = float(pos.pnl(np.array(True)))
    pnl_no = float(pos.pnl(np.array(False)))

    def ev(p):
        if p is None:
            return None
        return p * pnl_yes + (1 - p) * pnl_no

    # Mark to market: value of contracts at the price we could exit at (bid for YES, 1-ask for NO), else mid.
    mtm = None
    if market_prob is not None:
        exit_px = (bid if side == "YES" else (1 - ask if ask is not None else None))
        if exit_px is None:
            exit_px = market_prob if side == "YES" else 1 - market_prob
        mtm = c * exit_px
    return {
        "contracts": c, "cost": stake, "payout_if_win": c, "pnl_if_yes": pnl_yes, "pnl_if_no": pnl_no,
        "ev_market": ev(market_prob), "ev_user": ev(my_prob), "mark_value": mtm,
        "unrealized_pnl": (mtm - stake) if mtm is not None else None, "max_loss": -stake,
    }


def exclusive_corr(p1: float, p2: float) -> float:
    """Exact outcome correlation of two mutually exclusive Bernoulli events."""
    p1, p2 = min(max(p1, 1e-9), 1 - 1e-9), min(max(p2, 1e-9), 1 - 1e-9)
    return -math.sqrt(p1 * p2 / ((1 - p1) * (1 - p2)))


def heuristic_correlation(markets: Sequence[dict]) -> tuple[np.ndarray, list[str]]:
    """markets: dicts with event_id, category, prob, mutually_exclusive_group.

    Returns a latent-correlation matrix for the copula and the assumption labels used.
    """
    n = len(markets)
    R = np.eye(n)
    used: set[str] = set()
    for i in range(n):
        for j in range(i + 1, n):
            a, b = markets[i], markets[j]
            r = 0.0
            if a.get("event_id") and a.get("event_id") == b.get("event_id"):
                if a.get("mutually_exclusive_group") and b.get("mutually_exclusive_group"):
                    # Outcome correlation of exclusive events, used as a latent proxy (slightly understates).
                    r = max(-0.99, exclusive_corr(a.get("prob") or .5, b.get("prob") or .5))
                    used.add("same event, mutually exclusive outcomes: exact exclusive-event correlation")
                else:
                    r = SAME_EVENT_DEFAULT
                    used.add(f"same event, not exclusive: assumed +{SAME_EVENT_DEFAULT}")
            elif a.get("category") and a.get("category") == b.get("category") and a.get("category") != "Other":
                r = SAME_CATEGORY_DEFAULT
                used.add(f"same category: assumed +{SAME_CATEGORY_DEFAULT}")
            R[i, j] = R[j, i] = r
    if n > 1 and not used:
        used.add("no shared event or category: assumed independent")
    return R, sorted(used)


def portfolio_risk(rows: Sequence[dict], n_paths: int = 50_000, seed: int = 7) -> dict:
    """rows: {market:{id,event_id,category,venue,prob,mutually_exclusive_group,bid,ask}, side, stake,
    entry_prob, my_prob, fee_rate}"""
    if not rows:
        return {"positions": [], "summary": None}
    positions, metas, out = [], [], []
    for r in rows:
        m = r["market"] or {}
        mp = m.get("prob")
        fee = r.get("fee_rate") or 0.0
        pm = position_metrics(r["side"], r["stake"], r["entry_prob"], mp, r.get("my_prob"), fee, m.get("bid"), m.get("ask"))
        out.append({**r, "metrics": pm})
        positions.append(Position(r["side"], r["stake"], r["entry_prob"], mp if mp is not None else r["entry_prob"], fee))
        metas.append(m)
    R, assumptions = heuristic_correlation(metas)
    sim = simulate(positions, R, n_paths=n_paths, seed=seed)
    indep = simulate(positions, None, n_paths=n_paths, seed=seed)

    def group(key):
        g: dict[str, float] = {}
        for r in rows:
            k = (r["market"] or {}).get(key) or "unknown"
            g[k] = g.get(k, 0.0) + r["stake"]
        return g

    ev_by_event = group("event_id")
    warnings = [f"{sum(1 for r in rows if (r['market'] or {}).get('event_id') == e)} positions share event {e}"
                for e, _ in ev_by_event.items() if e != "unknown" and
                sum(1 for r in rows if (r['market'] or {}).get('event_id') == e) > 1]
    # Sensitivity: shift every probability by d (clipped), EV under market model.
    sens = []
    for d in (-0.2, -0.1, -0.05, 0.0, 0.05, 0.1, 0.2):
        ev = 0.0
        for pos in positions:
            p = min(max(pos.prob + d, 0.0), 1.0)
            pw = p if pos.side == "YES" else 1 - p
            ev += pw * pos.contracts - pos.stake
        sens.append({"shift": d, "ev": ev})
    return {
        "positions": out,
        "summary": {
            "total_stake": sim["total_stake"], "ev_market": sum(p["metrics"]["ev_market"] or 0 for p in out),
            "ev_user": (sum(p["metrics"]["ev_user"] for p in out if p["metrics"]["ev_user"] is not None)
                        if any(p["metrics"]["ev_user"] is not None for p in out) else None),
            "mark_value": sum(p["metrics"]["mark_value"] or 0 for p in out),
            "max_loss": sim["max_loss"], "max_gain": sim["max_gain"],
        },
        "exposure": {"by_category": group("category"), "by_venue": group("venue"), "by_event": ev_by_event},
        "simulation": sim, "simulation_independent": {k: indep[k] for k in ("mean", "std", "var95", "cvar95", "prob_loss")},
        "correlation_assumptions": assumptions, "warnings": warnings, "sensitivity": sens,
    }


def scenario(rows: Sequence[dict], outcomes: dict[str, bool]) -> dict:
    """P&L if the listed markets resolve as given (others valued at expected value under market prob)."""
    total, detail = 0.0, []
    for r in rows:
        m = r["market"] or {}
        pos = Position(r["side"], r["stake"], r["entry_prob"], m.get("prob") or r["entry_prob"], r.get("fee_rate") or 0)
        if m.get("id") in outcomes:
            v = float(pos.pnl(np.array(outcomes[m["id"]])))
            kind = "fixed"
        else:
            pw = pos.prob if pos.side == "YES" else 1 - pos.prob
            v = pw * pos.contracts - pos.stake
            kind = "expected"
        total += v
        detail.append({"market_id": m.get("id"), "pnl": v, "kind": kind})
    return {"total": total, "detail": detail}

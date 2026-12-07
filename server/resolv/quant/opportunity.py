"""Opportunity scoring. Ranks *where to look*, never claims profitability.

score = 100 · E · L · T · F · W, each component in [0, 1]:

E (edge)        net edge = |ref − price| − half-spread − fee; E = min(1, net/0.10), 0 if net ≤ 0
L (liquidity)   min(1, log10(1 + volume_24h) / 6)   (≈ $1M/day → 1)
T (time)        1 for 1 day..90 days; decays linearly to 0.3 at 1 year; 0.2 under 1 hour
F (freshness)   live 1, delayed .8, stale .3, else 0
W (reliability) model reliability (0 if the model has not beaten its baseline);
                cross-venue references use 0.6 because resolution equivalence is unverified
"""
from __future__ import annotations

import math


def score(price: float, ref: float, *, spread: float | None, fee: float = 0.0, volume_24h: float | None,
          days_to_close: float | None, freshness: str, reliability: float, kind: str = "Divergence") -> dict:
    half = (spread or 0.04) / 2
    net = abs(ref - price) - half - fee
    E = 0.0 if net <= 0 else min(1.0, net / 0.10)
    L = min(1.0, math.log10(1 + max(volume_24h or 0, 0)) / 6)
    if days_to_close is None:
        T = 0.5
    elif days_to_close < 1 / 24:
        T = 0.2
    elif days_to_close <= 90:
        T = 1.0
    elif days_to_close <= 365:
        T = 1.0 - 0.7 * (days_to_close - 90) / 275
    else:
        T = 0.3
    F = {"live": 1.0, "delayed": 0.8, "stale": 0.3}.get(freshness, 0.0)
    W = max(0.0, min(1.0, reliability))
    s = 100 * E * L * T * F * W
    return {"score": round(s, 2), "label": kind if s > 0 else "Watch", "direction": "YES" if ref > price else "NO",
            "components": {"edge_net": round(net, 4), "E": round(E, 3), "L": round(L, 3), "T": round(T, 3),
                           "F": F, "W": W}}

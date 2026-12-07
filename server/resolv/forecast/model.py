"""Inference for the research model artifact (artifacts/model.json).

Features are rebuilt exactly as in research/build_dataset.py + research/evaluate.py:
log-odds of the current price, horizon interactions, 1-day and 7-day momentum,
volatility of 12-hour price changes over 7 days, log market age, signed log time to
scheduled end, and category indicators. Only data at or before ``now`` is read.

The model was trained on Polymarket only; other venues get no estimate.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np

from ..schema import Market

ARTIFACT = Path(__file__).resolve().parent / "artifacts" / "model.json"
DAY = 86400.0


def _logit(p: float, eps: float) -> float:
    p = min(max(p, eps), 1 - eps)
    return math.log(p / (1 - p))


def _price_at(hist: list[dict], t: float) -> float | None:
    best = None
    for h in hist:
        if h["t"] <= t:
            best = h["p"]
        else:
            break
    return best


def build_features(p: float, history: list[dict], now: float, horizon_d: float, age_d: float,
                   to_sched_end_d: float, category: str, cats: list[str], eps: float,
                   resample_h: float = 12.0) -> np.ndarray:
    """Feature vector in artifact order. ``history`` points after ``now`` are ignored."""
    past = sorted((h for h in history if h["t"] <= now), key=lambda h: h["t"])
    p1 = _price_at(past, now - DAY)
    p7 = _price_at(past, now - 7 * DAY)
    # 12-hour grid over the last 7 days, matching the training data's fidelity.
    grid = [_price_at(past, now - k * resample_h * 3600) for k in range(int(7 * 24 / resample_h), -1, -1)]
    grid = [g for g in grid if g is not None]
    if grid:
        grid[-1] = p
    diffs = [b - a for a, b in zip(grid, grid[1:])]
    vol7 = math.sqrt(sum(d * d for d in diffs) / len(diffs)) if diffs else 0.0
    lp = _logit(p, eps)
    lh = math.log(horizon_d)
    catv = [1.0 if category == c else 0.0 for c in cats]
    x = [lp, lp * lh, lh, p - p1 if p1 is not None else 0.0, p - p7 if p7 is not None else 0.0, vol7,
         math.log1p(max(age_d, 0.0)), math.copysign(math.log1p(abs(to_sched_end_d)), to_sched_end_d)]
    return np.array(x + catv + [lp * c for c in catv])


class ForecastModel:
    def __init__(self, art: dict):
        self.art = art
        self.w = np.array(art["coef"])
        self.b = float(art["intercept"])
        self.boot = np.array(art.get("bootstrap_params") or [])
        self.eps = float(art.get("eps", 0.005))
        self.cats = art["categories"]

    def _p(self, x: np.ndarray) -> float:
        return float(1 / (1 + math.exp(-(self.b + float(x @ self.w)))))

    def predict(self, market: Market, history: list[dict], now: float) -> dict | None:
        if market.venue not in self.art.get("venues", []) or market.prob is None or not market.close_time:
            return None
        if len([h for h in history if h["t"] <= now]) < 2:
            return None
        raw_h = (market.close_time - now) / DAY
        if raw_h <= 0:
            return None
        horizon = min(max(raw_h, 1.0), 30.0)
        age = (now - market.created_time) / DAY if market.created_time else 30.0
        x = build_features(market.prob, history, now, horizon, age, raw_h, market.category, self.cats, self.eps,
                           self.art.get("history_resample_hours", 12))
        q = self._p(x)
        interval = None
        if len(self.boot):
            qs = 1 / (1 + np.exp(-(self.boot[:, 0] + self.boot[:, 1:] @ x)))
            interval = [float(np.percentile(qs, 5)), float(np.percentile(qs, 95))]
        names = self.art["feature_names"]
        contrib = sorted(((names[i], float(self.w[i] * x[i])) for i in range(len(x)) if x[i] != 0),
                         key=lambda r: -abs(r[1]))[:6]
        limits = ["Trained on Polymarket markets closed Oct 2023 – Dec 2026; behaviour may change.",
                  "Interval reflects parameter uncertainty (bootstrap refits), not the chance of either outcome."]
        if raw_h > 30:
            limits.append(f"Market closes in {raw_h:.0f} days; the model was trained on 1–30 day horizons (horizon clipped to 30).")
        if raw_h < 1:
            limits.append("Under one day to close: horizon clipped to 1 day.")
        v = self.art["validation"]
        return {
            "model_prob": round(q, 4), "market_prob": market.prob, "divergence": round(q - market.prob, 4),
            "interval": [round(interval[0], 4), round(interval[1], 4)] if interval else None,
            "interval_kind": "90% parameter-uncertainty band (200 event-bootstrap refits)",
            "inputs": {"price": market.prob, "horizon_days": round(horizon, 2), "momentum_1d": round(float(x[3]), 4),
                       "momentum_7d": round(float(x[4]), 4), "volatility_12h_7d": round(float(x[5]), 4),
                       "age_days": round(age, 1), "category": market.category},
            "top_contributions_logodds": [{"feature": n, "value": round(c, 4)} for n, c in contrib],
            "version": self.art["version"], "trained_at": self.art["trained_at"], "status": self.art["status"],
            "validation": {"brier_model": v["brier_model"], "brier_market": v["brier_market"], "delta_ci": v["delta_ci"],
                           "n_test": v["n_test"], "test_period": v.get("test_period")},
            "verdict": self.art.get("verdict"), "limitations": limits,
        }

    def model_card(self) -> dict:
        a = self.art
        return {"version": a["version"], "family": a["family"], "trained_at": a["trained_at"], "status": a["status"],
                "verdict": a.get("verdict"), "venues": a.get("venues"), "features": a["feature_names"],
                "coefficients": dict(zip(a["feature_names"], a["coef"])), "intercept": a["intercept"],
                "training_data": a.get("training_data"), "validation": a["validation"]}


def load_model(path: Path | None = None) -> ForecastModel | None:
    p = path or ARTIFACT
    if not p.is_file():
        return None
    return ForecastModel(json.loads(p.read_text()))

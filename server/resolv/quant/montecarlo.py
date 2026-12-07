"""Monte Carlo P&L for a portfolio of binary contracts with Gaussian-copula dependence.

Each position i resolves YES with probability p_i. Dependence is introduced by
drawing correlated standard normals Z ~ N(0, R) and setting YES_i = Z_i < Φ⁻¹(p_i),
so marginals are exact and R controls co-movement of *latent* drivers (the
resulting outcome correlation is smaller in magnitude than R_ij).

Max loss / max gain are computed exactly (not simulated): every position's
worst/best case is attainable only if outcomes are jointly feasible, so the
exact figures here are bounds that assume all combinations are possible.
"""
from __future__ import annotations

from dataclasses import dataclass
from statistics import NormalDist
from typing import Literal, Sequence

import numpy as np

_N = NormalDist()


@dataclass
class Position:
    side: Literal["YES", "NO"]
    stake: float               # dollars spent (including per-contract fees)
    entry_price: float         # YES price paid; NO cost per contract is 1 - entry_price
    prob: float                # P(YES) used for simulation
    fee_per_contract: float = 0.0

    @property
    def cost_per_contract(self) -> float:
        base = self.entry_price if self.side == "YES" else 1.0 - self.entry_price
        return base + self.fee_per_contract

    @property
    def contracts(self) -> float:
        return self.stake / self.cost_per_contract

    def pnl(self, yes: np.ndarray | bool) -> np.ndarray:
        win = np.asarray(yes) if self.side == "YES" else ~np.asarray(yes, dtype=bool)
        return np.where(win, self.contracts * 1.0 - self.stake, -self.stake)


def repair_correlation(R: np.ndarray, eps: float = 1e-8) -> tuple[np.ndarray, bool]:
    """Return a valid correlation matrix (symmetric, unit diagonal, PSD) and whether repair was needed."""
    R = np.asarray(R, dtype=float)
    R = (R + R.T) / 2
    np.fill_diagonal(R, 1.0)
    w, V = np.linalg.eigh(R)
    if w.min() >= -eps:
        return np.clip(R, -1, 1), False
    w = np.clip(w, eps, None)
    R2 = V @ np.diag(w) @ V.T
    d = np.sqrt(np.diag(R2))
    R2 = R2 / np.outer(d, d)
    np.fill_diagonal(R2, 1.0)
    return np.clip(R2, -1, 1), True


def simulate(positions: Sequence[Position], corr: np.ndarray | None = None, n_paths: int = 100_000,
             seed: int = 7, bins: int = 40) -> dict:
    n = len(positions)
    if n == 0:
        return {"n_positions": 0}
    probs = np.array([min(max(p.prob, 1e-9), 1 - 1e-9) for p in positions])
    repaired = False
    rng = np.random.default_rng(seed)
    if corr is None or np.allclose(corr, np.eye(n)):
        U = rng.random((n_paths, n))
        yes = U < probs
    else:
        R, repaired = repair_correlation(np.asarray(corr))
        L = np.linalg.cholesky(R + 1e-12 * np.eye(n))
        Z = rng.standard_normal((n_paths, n)) @ L.T
        thr = np.array([_N.inv_cdf(p) for p in probs])
        yes = Z < thr
    pnl = np.zeros(n_paths)
    for i, pos in enumerate(positions):
        pnl += pos.pnl(yes[:, i])
    stake = sum(p.stake for p in positions)
    pct = {str(q): float(np.percentile(pnl, q)) for q in (1, 5, 25, 50, 75, 95, 99)}
    var95 = -pct["5"]
    tail = pnl[pnl <= np.percentile(pnl, 5)]
    cvar95 = float(-tail.mean()) if tail.size else var95
    counts, edges = np.histogram(pnl, bins=bins)
    analytic_ev = float(sum(
        (p.prob if p.side == "YES" else 1 - p.prob) * p.contracts - p.stake for p in positions))
    return {
        "n_positions": n, "n_paths": n_paths, "seed": seed, "total_stake": stake,
        "mean": float(pnl.mean()), "analytic_ev": analytic_ev, "std": float(pnl.std()),
        "percentiles": pct, "var95": var95, "cvar95": cvar95, "prob_loss": float((pnl < 0).mean()),
        "max_loss": -stake,
        "max_gain": float(sum(p.contracts - p.stake for p in positions)),
        "histogram": {"edges": edges.tolist(), "counts": counts.tolist()},
        "correlation_repaired": repaired,
    }

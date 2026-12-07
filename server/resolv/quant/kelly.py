"""Kelly sizing for binary prediction-market contracts.

Conventions
-----------
* ``p`` is always the user's subjective probability that the market resolves
  YES. ``price`` / ``bid`` / ``ask`` are YES prices in [0, 1] (one contract pays
  $1 if it wins).
* Buying YES costs the YES **ask**. Buying NO is economically identical to
  selling YES, so a NO contract costs ``1 - YES bid``.
* Fees are modelled per contract (``fee_per_contract``, dollars, charged win or
  lose) and/or as a proportional fee on net winnings (``fee_on_winnings``).

With cost per contract ``c = entry + fee_per_contract`` and net profit if the
contract wins ``w = (1 - entry) * (1 - fee_on_winnings) - fee_per_contract``,
the net odds per $1 staked are ``b = w / c`` and the Kelly fraction is

    f* = p_win - (1 - p_win) / b

which, with no fees, reduces to ``(p - q) / (1 - q)`` for YES and
``(q - p) / q`` for NO. Nothing here is investment advice: every output is a
function of the user's own probability estimate.
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field
from typing import Literal, Sequence

import numpy as np

Side = Literal["YES", "NO"]

KALSHI_TAKER_RATE = 0.07


def kalshi_fee(contracts: int, price: float, rate: float = KALSHI_TAKER_RATE) -> float:
    """Kalshi trading fee in dollars for one order: ``ceil_cent(rate * C * P * (1 - P))``.

    This follows Kalshi's published general taker formula (rate 0.07, rounded
    **up** to the next cent). It is an APPROXIMATION: some series use different
    rates, maker fees differ, and the schedule changes. Always verify against
    the venue's current fee schedule before relying on it.
    """
    if contracts <= 0:
        return 0.0
    if not 0.0 <= price <= 1.0:
        raise ValueError("price must be in [0, 1]")
    raw = rate * contracts * price * (1.0 - price)
    return math.ceil(round(raw * 100.0, 9)) / 100.0


def kalshi_fee_per_contract(price: float, rate: float = KALSHI_TAKER_RATE) -> float:
    """Un-rounded per-contract Kalshi fee ``rate * P * (1 - P)`` (smooth version for sizing).

    The real fee is rounded up per order, so small orders pay relatively more.
    Approximation only -- verify against the venue's current fee schedule.
    """
    return rate * price * (1.0 - price)


def default_fee_per_contract(venue: str | None, price: float, polymarket_taker_rate: float = 0.0) -> float:
    """Best-effort per-contract taker fee by venue (approximation, verify with the venue).

    * kalshi: ``0.07 * P * (1 - P)`` (un-rounded).
    * polymarket: most markets charge 0 taker fee; pass ``polymarket_taker_rate``
      (applied as ``rate * P * (1 - P)``) for markets that do charge.
    * manifold / unknown: 0 (play money / unknown).
    """
    if venue == "kalshi":
        return kalshi_fee_per_contract(price)
    if venue == "polymarket":
        return polymarket_taker_rate * price * (1.0 - price)
    return 0.0


@dataclass
class KellyResult:
    side: Side
    p_win: float                     # probability the purchased side wins
    entry_price: float               # price paid per contract for the chosen side (excl. fees)
    fee_per_contract: float
    cost_per_contract: float         # entry + per-contract fee
    net_win_per_contract: float      # profit per contract if it wins, after all fees
    net_odds: float                  # b = net win / cost
    break_even_prob: float           # p_win at which EV after costs = 0
    edge_raw: float                  # p_win - entry_price (before fees)
    edge_after_costs: float          # p_win - break_even_prob
    ev_per_dollar: float             # expected profit per $1 staked, after costs
    kelly_full: float                # unconstrained full-Kelly fraction (may be <= 0)
    kelly_fraction_applied: float    # fraction multiplier used (e.g. 0.25 = quarter Kelly)
    max_fraction: float              # bankroll cap
    recommendation: float            # final fraction of bankroll to stake (0 if no edge)
    expected_log_growth: float       # E[log wealth] at the recommendation
    expected_log_growth_full: float  # E[log wealth] at full Kelly (0 if no edge)
    stake: float | None = None       # dollars, when bankroll given
    contracts: float | None = None
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)


def _log_growth(p: float, b: float, f: float) -> float:
    if f <= 0:
        return 0.0
    if f >= 1:
        return -math.inf if p < 1 else math.log1p(f * b)
    return p * math.log1p(f * b) + (1 - p) * math.log1p(-f)


def _entry_for_side(side: Side, price: float | None, bid: float | None, ask: float | None) -> tuple[float, str]:
    if side == "YES":
        if ask is not None:
            return ask, "entry at YES ask"
        if price is None:
            raise ValueError("need ask or price to buy YES")
        return price, "no ask available: entry at supplied price (spread ignored)"
    if bid is not None:
        return 1.0 - bid, "entry at 1 - YES bid"
    if price is None:
        raise ValueError("need bid or price to buy NO")
    return 1.0 - price, "no bid available: entry at 1 - supplied price (spread ignored)"


def kelly_binary(
    p: float,
    price: float | None = None,
    *,
    side: Literal["YES", "NO", "auto"] = "YES",
    bid: float | None = None,
    ask: float | None = None,
    fee_per_contract: float = 0.0,
    fee_on_winnings: float = 0.0,
    fraction: float = 1.0,
    max_fraction: float = 1.0,
    bankroll: float | None = None,
) -> KellyResult:
    """Kelly stake for one binary contract after spread and fees.

    ``side="auto"`` evaluates YES and NO and returns the one with the larger
    positive edge after costs (YES if neither has an edge). ``recommendation``
    is ``min(fraction * f*, max_fraction)`` and is exactly 0 when the edge after
    costs is <= 0.
    """
    if not 0.0 <= p <= 1.0:
        raise ValueError("p must be in [0, 1]")
    if side == "auto":
        kw = dict(bid=bid, ask=ask, fee_per_contract=fee_per_contract, fee_on_winnings=fee_on_winnings,
                  fraction=fraction, max_fraction=max_fraction, bankroll=bankroll)
        yes = kelly_binary(p, price, side="YES", **kw)
        no = kelly_binary(p, price, side="NO", **kw)
        return no if no.edge_after_costs > max(yes.edge_after_costs, 0.0) else yes

    entry, note = _entry_for_side(side, price, bid, ask)
    notes = [note]
    if not 0.0 < entry < 1.0:
        raise ValueError("effective entry price must be strictly between 0 and 1")
    p_win = p if side == "YES" else 1.0 - p
    cost = entry + fee_per_contract
    win = (1.0 - entry) * (1.0 - fee_on_winnings) - fee_per_contract
    if win <= 0:
        notes.append("fees exceed maximum payout: no bet possible")
        b, be = 0.0, 1.0
        kelly_full = -math.inf
    else:
        b = win / cost
        be = 1.0 / (1.0 + b)
        kelly_full = p_win - (1.0 - p_win) / b
    ev = p_win * b - (1.0 - p_win)
    edge = p_win - be
    rec = 0.0
    if edge > 0 and kelly_full > 0:
        rec = min(max(fraction, 0.0) * kelly_full, max_fraction)
        if rec < fraction * kelly_full:
            notes.append(f"capped at max_fraction={max_fraction}")
    else:
        notes.append("no edge after costs: recommendation 0")
    stake = contracts = None
    if bankroll is not None:
        stake = rec * bankroll
        contracts = stake / cost
        if fee_per_contract == 0 and fee_on_winnings == 0:
            notes.append("no fees supplied: verify venue fees")
    return KellyResult(
        side=side, p_win=p_win, entry_price=entry, fee_per_contract=fee_per_contract, cost_per_contract=cost,
        net_win_per_contract=win, net_odds=b, break_even_prob=be, edge_raw=p_win - entry,
        edge_after_costs=edge, ev_per_dollar=ev, kelly_full=kelly_full, kelly_fraction_applied=fraction,
        max_fraction=max_fraction, recommendation=rec, expected_log_growth=_log_growth(p_win, b, rec),
        expected_log_growth_full=_log_growth(p_win, b, kelly_full) if kelly_full > 0 else 0.0,
        stake=stake, contracts=contracts, notes=notes,
    )


# ---------------------------------------------------------------------------
# Several bets at once
# ---------------------------------------------------------------------------

def _project_capped_simplex(v: np.ndarray, cap: float) -> np.ndarray:
    """Euclidean projection onto {x >= 0, sum(x) <= cap}."""
    x = np.maximum(v, 0.0)
    if x.sum() <= cap:
        return x
    u = np.sort(v)[::-1]
    css = np.cumsum(u) - cap
    idx = np.arange(1, len(u) + 1)
    rho = np.nonzero(u - css / idx > 0)[0][-1]
    theta = css[rho] / (rho + 1)
    return np.maximum(v - theta, 0.0)


def optimize_kelly(
    returns: np.ndarray,
    scenario_probs: Sequence[float],
    *,
    max_total: float = 1.0,
    max_iter: int = 20000,
    tol: float = 1e-12,
) -> dict:
    """Maximize ``sum_s w_s * log(1 + f . r_s)`` over ``f >= 0, sum(f) <= max_total``.

    ``returns[s, i]`` is the net return per $1 staked on position ``i`` in
    scenario ``s`` (e.g. ``1/cost - 1`` if it wins, ``-1`` if it loses), so any
    dependence between positions is encoded by the joint scenarios. Solved by
    projected gradient ascent with Armijo backtracking (the objective is concave,
    so the result is the global optimum up to ``tol``). Pure numpy.
    """
    R = np.asarray(returns, dtype=float)
    w = np.asarray(scenario_probs, dtype=float)
    if R.ndim != 2 or R.shape[0] != w.shape[0]:
        raise ValueError("returns must be (n_scenarios, n_positions) matching scenario_probs")
    if np.any(w < 0) or not math.isclose(w.sum(), 1.0, abs_tol=1e-9):
        raise ValueError("scenario_probs must be non-negative and sum to 1")

    def obj(f: np.ndarray) -> float:
        W = 1.0 + R @ f
        if np.any(W[w > 0] <= 1e-12):
            return -math.inf
        return float(w[w > 0] @ np.log(W[w > 0]))

    f = np.zeros(R.shape[1])
    g_val, step, it = obj(f), 1.0, 0
    for it in range(max_iter):
        W = 1.0 + R @ f
        grad = R.T @ (w / W)
        step = min(step * 2.0, 1e6)
        while True:
            cand = _project_capped_simplex(f + step * grad, max_total)
            c_val = obj(cand)
            d = cand - f
            if c_val >= g_val + 1e-4 * float(grad @ d) and np.isfinite(c_val):
                break
            step *= 0.5
            if step < 1e-14:
                cand, c_val = f, g_val
                break
        moved = float(np.abs(cand - f).max())
        f, gain = cand, c_val - g_val
        g_val = c_val
        if moved < 1e-12 or (0 <= gain < tol and moved < 1e-9):
            break
    return {"fractions": f, "expected_log_growth": g_val, "iterations": it + 1, "total_fraction": float(f.sum())}


def simultaneous_kelly_exclusive(
    probs: Sequence[float],
    prices: Sequence[float],
    *,
    fees_per_contract: Sequence[float] | None = None,
    labels: Sequence[str] | None = None,
) -> dict:
    """Kelly allocation over mutually exclusive outcomes of one event (buying YES only).

    Classic "several horses" algorithm (Kelly 1956; Smoczynski & Tomkins 2010):
    sort outcomes by ``p_i / q_i`` (``q_i`` = cost per contract incl. fee), and add
    them while ``p_k / q_k > R``, where the reserve rate is
    ``R = (1 - sum_S p) / (1 - sum_S q)``. Stakes are ``f_i = p_i - q_i * R``
    (fractions of bankroll); the rest is held as cash. If ``sum_S q`` reaches 1
    the closed form no longer applies and the numerical optimizer is used.
    ``probs`` need not sum to 1 (the residual is "none of the listed outcomes").
    """
    p = np.asarray(probs, dtype=float)
    q = np.asarray(prices, dtype=float) + (np.asarray(fees_per_contract, dtype=float) if fees_per_contract is not None else 0.0)
    if p.sum() > 1 + 1e-9:
        raise ValueError("probabilities of mutually exclusive outcomes sum to > 1")
    if np.any(q <= 0) or np.any(q >= 1):
        raise ValueError("costs must be in (0, 1)")
    labels = list(labels) if labels is not None else [str(i) for i in range(len(p))]
    order = np.argsort(-p / q, kind="stable")
    chosen: list[int] = []
    R, method = 1.0, "closed_form"
    for k in order:
        if p[k] / q[k] <= R or p[k] == 0:
            break
        chosen.append(int(k))
        sq = q[chosen].sum()
        if sq >= 1.0:
            method = "numerical"
            break
        R = (1.0 - p[chosen].sum()) / (1.0 - sq)
    f = np.zeros(len(p))
    if method == "closed_form":
        f[chosen] = p[chosen] - q[chosen] * R
        f = np.maximum(f, 0.0)
        cash = 1.0 - f.sum()  # wealth if outcome i wins: cash + f_i / q_i
        growth = float(sum(p[i] * math.log(cash + f[i] / q[i]) for i in range(len(p)) if p[i] > 0))
        if 1.0 - p.sum() > 1e-12:
            growth += (1.0 - p.sum()) * math.log(cash)
    else:
        rets, w = _exclusive_scenarios(p, q)
        res = optimize_kelly(rets, w)
        f, growth = res["fractions"], res["expected_log_growth"]
    return {
        "fractions": {labels[i]: float(f[i]) for i in range(len(p))},
        "fractions_array": f, "reserve_rate": R if method == "closed_form" else None,
        "included": [labels[i] for i in chosen], "total_fraction": float(f.sum()),
        "expected_log_growth": growth, "method": method,
    }


def _exclusive_scenarios(p: np.ndarray, q: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    n = len(p)
    rets = np.where(np.eye(n, dtype=bool), 1.0 / q - 1.0, -1.0)
    w = p.copy()
    rest = 1.0 - p.sum()
    if rest > 1e-12:
        rets = np.vstack([rets, -np.ones(n)])
        w = np.append(w, rest)
    return rets, w / w.sum()


def binary_returns(outcomes: np.ndarray, costs: Sequence[float], net_payout: Sequence[float] | float = 1.0) -> np.ndarray:
    """Per-$ returns matrix for ``optimize_kelly`` from a 0/1 win matrix ``outcomes[s, i]``.

    ``costs[i]`` is cost per contract (entry + fee), ``net_payout`` what a winning
    contract pays after fees on winnings (default $1).
    """
    O = np.asarray(outcomes, dtype=float)
    c = np.asarray(costs, dtype=float)
    return O * (np.asarray(net_payout, dtype=float) / c) - 1.0

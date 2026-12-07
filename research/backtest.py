"""Historical backtest on the held-out test period only. Simulated, not a guarantee.

Assumptions (stated in the report):
* One decision per market, at horizon 3 days before close (the horizon with most rows
  after 1 day; 1-day prices are often already settled-looking).
* Entry at price ± half-spread c (c in 0, 1, 2, 4 cents); no fees (Polymarket charged
  no taker fee on most markets in this period; Kalshi-style fees would reduce returns).
* Sizing: 0.25 × Kelly on the model probability, capped at 2% of a fixed $10,000
  bankroll per position, NOT compounded (avoids modelling capital lock-up / overlap).
* Positions settle at the market's actual close; equity curve ordered by close time.
* Liquidity / slippage beyond the half-spread is ignored: results are optimistic.

Strategies: model (recalibration / full logistic, trained on train+val), and a naive
"fade longshots" rule (buy NO whenever YES < 15%) as a sanity comparison.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "research"))
from evaluate import X_full, X_recal, Logit  # noqa: E402
from rcommon import PROCESSED, REPORTS  # noqa: E402

BANK = 10_000.0
CAP = 0.02
KF = 0.25
H = 3


def run(te: pd.DataFrame, q: np.ndarray, c: float, min_edge: float) -> dict:
    pnl, rows = [], []
    for (_, r), qi in zip(te.iterrows(), q):
        p = r.p
        yes_px, no_px = min(p + c, 0.999), min(1 - p + c, 0.999)
        if qi - yes_px > min_edge:
            side, px, pw = "YES", yes_px, qi
        elif (1 - qi) - no_px > min_edge:
            side, px, pw = "NO", no_px, 1 - qi
        else:
            continue
        f = (pw - px) / (1 - px)
        stake = min(KF * f, CAP) * BANK
        if stake <= 0:
            continue
        win = (r.y == 1) if side == "YES" else (r.y == 0)
        pl = stake * (1 / px - 1) if win else -stake
        pnl.append(pl)
        rows.append({"close": r.close, "pl": pl, "stake": stake, "category": r.category, "event_id": r.event_id})
    return summarize(rows)


def summarize(rows: list[dict]) -> dict:
    if not rows:
        return {"n_positions": 0}
    d = pd.DataFrame(rows).sort_values("close")
    eq = d.pl.cumsum()
    dd = float((eq - eq.cummax()).min())
    r = d.pl / d.stake
    # Event-clustered bootstrap CI of ROI on staked capital (bets within an event are correlated).
    g = d.groupby("event_id")[["pl", "stake"]].sum().values
    rng = np.random.default_rng(7)
    bs = []
    for _ in range(2000):
        idx = rng.integers(0, len(g), len(g))
        bs.append(g[idx, 0].sum() / g[idx, 1].sum())
    ci = [float(np.percentile(bs, 2.5)), float(np.percentile(bs, 97.5))]
    return {"roi_on_staked_ci95_event_bootstrap": ci, "n_events": int(len(g)),"n_positions": int(len(d)), "total_pnl": float(d.pl.sum()), "return_on_bankroll": float(d.pl.sum() / BANK),
            "total_staked": float(d.stake.sum()), "roi_on_staked": float(d.pl.sum() / d.stake.sum()),
            "hit_rate": float((d.pl > 0).mean()), "max_drawdown": dd, "max_drawdown_pct_bankroll": dd / BANK,
            "per_bet_sharpe": float(r.mean() / r.std()) if r.std() > 0 else None,
            "by_category": {k: {"n": int(len(g)), "pnl": float(g.pl.sum())} for k, g in d.groupby("category") if len(g) >= 20}}


def main() -> None:
    df = pd.read_csv(PROCESSED / "polymarket_rows.csv")
    ev_close = df.groupby("event_id").close.max().sort_values()
    n = len(ev_close)
    cut2 = ev_close.iloc[int(n * 0.8)]
    tv = df[df.event_id.map(ev_close) < cut2]
    te = df[(df.event_id.map(ev_close) >= cut2) & (df.horizon_d == H)].copy()
    rec = Logit("logit_recal", X_recal, 1.0).fit(tv, None)
    full = Logit("logit_full", X_full, 1.0).fit(tv, None)
    out = {"assumptions": __doc__, "test_rows": int(len(te)), "test_markets": int(te.market_id.nunique()),
           "horizon_days": H, "results": {}}
    for name, q in (("logit_recal", rec.predict(te)), ("logit_full", full.predict(te))):
        out["results"][name] = {f"half_spread_{int(c * 100)}c": run(te, q, c, 0.02) for c in (0.0, 0.01, 0.02, 0.04)}
    fade = []
    for c in (0.0, 0.01, 0.02, 0.04):
        rows = []
        for _, r in te[te.p < 0.15].iterrows():
            px = min(1 - r.p + c, 0.999)
            stake = CAP * BANK
            pl = stake * (1 / px - 1) if r.y == 0 else -stake
            rows.append({"close": r.close, "pl": pl, "stake": stake, "category": r.category, "event_id": r.event_id})
        fade.append((c, summarize(rows)))
    out["results"]["fade_longshots_lt15"] = {f"half_spread_{int(c * 100)}c": s for c, s in fade}
    REPORTS.mkdir(parents=True, exist_ok=True)
    json.dump(out, open(REPORTS / "backtest.json", "w"), indent=1)
    for k, v in out["results"].items():
        for kk, s in v.items():
            if s.get("n_positions"):
                print(f"{k:22s} {kk:16s} n={s['n_positions']:4d} pnl=${s['total_pnl']:9.0f} roi_staked={s['roi_on_staked']:+.3f} "
                      f"ci={[round(x, 3) for x in s['roi_on_staked_ci95_event_bootstrap']]} ev={s['n_events']} hit={s['hit_rate']:.2f} maxDD=${s['max_drawdown']:8.0f} sharpe/bet={s['per_bet_sharpe']:.3f}")
            else:
                print(k, kk, "no positions")


if __name__ == "__main__":
    main()

"""Train and evaluate forecasting models against the contemporaneous market price.

Protocol
--------
* Chronological split by event: each event is assigned to train / validation / test
  by its latest close time (60 / 20 / 20 %), so outcomes of one event never straddle
  splits and the test set is strictly later than training data.
* Model selection and calibration use the validation set only. The test set is
  scored once, at the end.
* Walk-forward: 4 expanding-window folds over train+validation for stability.
* Uncertainty: paired bootstrap over events (2000 resamples) of
  Brier(model) - Brier(market). A model "beats the market" only if the 95% CI upper
  bound is below 0 on the test set.

Outputs: research/reports/evaluation.json, server/resolv/forecast/artifacts/model.json
Run:     python research/evaluate.py
"""
from __future__ import annotations

import json
import math
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "research"))
from rcommon import PROCESSED, REPORTS  # noqa: E402

ARTIFACT = ROOT / "server" / "resolv" / "forecast" / "artifacts" / "model.json"
SEED = 20261207
EPS = 0.005
CATS = ["Sports", "Politics", "Crypto", "Culture", "Economics", "Geopolitics", "Finance", "Tech & AI"]


def logit(p):
    p = np.clip(p, EPS, 1 - EPS)
    return np.log(p / (1 - p))


def brier(p, y):
    return float(np.mean((p - y) ** 2))


def logloss(p, y):
    p = np.clip(p, EPS, 1 - EPS)
    return float(-np.mean(y * np.log(p) + (1 - y) * np.log(1 - p)))


def ece(p, y, bins=10):
    idx = np.minimum((p * bins).astype(int), bins - 1)
    tot = 0.0
    for b in range(bins):
        m = idx == b
        if m.any():
            tot += m.sum() * abs(p[m].mean() - y[m].mean())
    return float(tot / len(p))


def reliability(p, y, bins=10):
    idx = np.minimum((p * bins).astype(int), bins - 1)
    out = []
    for b in range(bins):
        m = idx == b
        if m.any():
            out.append({"bin": [b / bins, (b + 1) / bins], "n": int(m.sum()), "mean_pred": float(p[m].mean()),
                        "freq": float(y[m].mean())})
    return out


# ---------------------------------------------------------------------------------------
# Feature sets
# ---------------------------------------------------------------------------------------
def X_recal(df):
    lp = logit(df.p.values)
    lh = np.log(df.horizon_d.values)
    return np.column_stack([lp, lp * lh, lh])


def X_full(df):
    lp = logit(df.p.values)
    lh = np.log(df.horizon_d.values)
    cats = np.column_stack([(df.category.values == c).astype(float) for c in CATS])
    return np.column_stack([lp, lp * lh, lh, df.mom1.values, df.mom7.values, df.vol7.values,
                            np.log1p(np.clip(df.age_d.values, 0, None)), np.sign(df.to_sched_end_d.values) *
                            np.log1p(np.abs(df.to_sched_end_d.values)), cats, lp[:, None] * cats])


FULL_NAMES = (["logit_p", "logit_p_x_log_h", "log_h", "mom1", "mom7", "vol7", "log_age", "slog_to_sched_end"]
              + [f"cat_{c}" for c in CATS] + [f"logit_p_x_cat_{c}" for c in CATS])


def X_gbm(df):
    cat = pd.Categorical(df.category, categories=CATS + ["Other", "Climate & Weather", "Science"]).codes
    return np.column_stack([df.p.values, df.horizon_d.values, df.mom1.values, df.mom7.values, df.vol7.values,
                            df.age_d.values, df.to_sched_end_d.values, cat])


class Market:
    name = "market"

    def fit(self, tr, va): return self
    def predict(self, df): return np.clip(df.p.values, 0, 1)


class Logit:
    def __init__(self, name, fx, C):
        self.name, self.fx, self.C = name, fx, C

    def fit(self, tr, va):
        self.m = LogisticRegression(C=self.C, max_iter=2000).fit(self.fx(tr), tr.y.values)
        return self

    def predict(self, df):
        return self.m.predict_proba(self.fx(df))[:, 1]


class GBM:
    name = "gbm_isotonic"

    def __init__(self, **kw):
        self.kw = kw

    def fit(self, tr, va):
        self.m = HistGradientBoostingClassifier(random_state=SEED, categorical_features=[7], **self.kw).fit(X_gbm(tr), tr.y.values)
        self.iso = IsotonicRegression(out_of_bounds="clip", y_min=EPS, y_max=1 - EPS).fit(
            self.m.predict_proba(X_gbm(va))[:, 1], va.y.values)
        return self

    def predict(self, df):
        return self.iso.predict(self.m.predict_proba(X_gbm(df))[:, 1])


def boot_delta(pm, pb, y, groups, n=2000, seed=SEED):
    """Paired bootstrap over event groups of mean Brier difference (model - market)."""
    rng = np.random.default_rng(seed)
    d = (pm - y) ** 2 - (pb - y) ** 2
    g = pd.Series(d).groupby(groups)
    sums, cnts = g.sum().values, g.count().values
    k = len(sums)
    stats = np.empty(n)
    for i in range(n):
        idx = rng.integers(0, k, k)
        stats[i] = sums[idx].sum() / cnts[idx].sum()
    return {"delta": float(d.mean()), "ci95": [float(np.percentile(stats, 2.5)), float(np.percentile(stats, 97.5))]}


def scores(p, y):
    return {"n": int(len(y)), "brier": brier(p, y), "log_loss": logloss(p, y), "ece": ece(p, y)}


def main() -> None:
    t0 = time.time()
    df = pd.read_csv(PROCESSED / "polymarket_rows.csv")
    ev_close = df.groupby("event_id").close.max().sort_values()
    n = len(ev_close)
    cut1, cut2 = ev_close.iloc[int(n * 0.6)], ev_close.iloc[int(n * 0.8)]
    split = df.event_id.map(lambda e: "train" if ev_close[e] < cut1 else ("val" if ev_close[e] < cut2 else "test"))
    tr, va, te = df[split == "train"], df[split == "val"], df[split == "test"]

    candidates = [Market(), Logit("logit_recal", X_recal, 1.0)]
    for C in (0.01, 0.1, 1.0):
        candidates.append(Logit(f"logit_full_C{C}", X_full, C))
    for lr, depth in ((0.05, 3), (0.05, 5)):
        g = GBM(learning_rate=lr, max_depth=depth, max_iter=300, l2_regularization=1.0)
        g.name = f"gbm_isotonic_lr{lr}_d{depth}"
        candidates.append(g)

    val_res = {}
    for c in candidates:
        c.fit(tr, va)
        val_res[c.name] = scores(c.predict(va), va.y.values)
    # Choose the best non-baseline family on validation Brier (one per family).
    fam = {}
    for c in candidates[1:]:
        f = c.name.split("_C")[0].split("_lr")[0]
        if f not in fam or val_res[c.name]["brier"] < val_res[fam[f].name]["brier"]:
            fam[f] = c
    chosen = list(fam.values())

    # Walk-forward folds on train+val (expanding window, 4 folds by event close time).
    tv = pd.concat([tr, va])
    ev_tv = tv.groupby("event_id").close.max().sort_values()
    edges = [ev_tv.iloc[int(len(ev_tv) * q)] for q in (0.4, 0.55, 0.7, 0.85)] + [ev_tv.iloc[-1] + 1]
    wf = []
    for i in range(4):
        ftr = tv[tv.event_id.map(ev_tv) < edges[i]]
        fte = tv[(tv.event_id.map(ev_tv) >= edges[i]) & (tv.event_id.map(ev_tv) < edges[i + 1])]
        # inner calibration split for GBM: last 20% of fold-train events
        ev_f = ftr.groupby("event_id").close.max().sort_values()
        inner = ev_f.iloc[int(len(ev_f) * 0.8)]
        ftr_a, ftr_b = ftr[ftr.event_id.map(ev_f) < inner], ftr[ftr.event_id.map(ev_f) >= inner]
        row = {"fold": i, "n_test": int(len(fte)), "market": brier(fte.p.values, fte.y.values)}
        for c in chosen:
            cc = type(c).__new__(type(c))
            cc.__dict__ = {k: v for k, v in c.__dict__.items() if k not in ("m", "iso")}
            cc.fit(ftr_a if isinstance(c, GBM) else ftr, ftr_b)
            row[c.name] = brier(cc.predict(fte), fte.y.values)
        wf.append(row)

    # Final test, scored once.
    y = te.y.values
    groups = te.event_id.values
    pb = te.p.values
    test = {"market": {**scores(pb, y), "reliability": reliability(pb, y)}}
    for c in chosen:
        pm = c.predict(te)
        test[c.name] = {**scores(pm, y), "reliability": reliability(pm, y),
                        "vs_market": boot_delta(pm, pb, y, groups),
                        "by_horizon": {int(h): {"n": int((te.horizon_d == h).sum()),
                                                "brier_model": brier(pm[te.horizon_d == h], y[te.horizon_d == h]),
                                                "brier_market": brier(pb[te.horizon_d == h], y[te.horizon_d == h])}
                                       for h in sorted(te.horizon_d.unique())},
                        "by_category": {c2: {"n": int((te.category == c2).sum()),
                                             "brier_model": brier(pm[te.category == c2], y[te.category == c2]),
                                             "brier_market": brier(pb[te.category == c2], y[te.category == c2])}
                                        for c2 in te.category.unique() if (te.category == c2).sum() >= 100},
                        "by_price_bucket": {f"{lo:.1f}-{hi:.1f}": {
                            "n": int(((pb >= lo) & (pb < hi)).sum()),
                            "brier_model": brier(pm[(pb >= lo) & (pb < hi)], y[(pb >= lo) & (pb < hi)]),
                            "brier_market": brier(pb[(pb >= lo) & (pb < hi)], y[(pb >= lo) & (pb < hi)])}
                            for lo, hi in ((0, .1), (.1, .3), (.3, .7), (.7, .9), (.9, 1.01))
                            if ((pb >= lo) & (pb < hi)).sum() >= 50}}
    best = min(chosen, key=lambda c: val_res[c.name]["brier"])
    beats = test[best.name]["vs_market"]["ci95"][1] < 0
    verdict = ("validated: beats the market price on held-out data" if beats else
               "experimental: does not beat the market price on held-out data")

    def rng_iso(d):
        return time.strftime("%Y-%m-%d", time.gmtime(d))
    report = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "data": {"rows": int(len(df)), "markets": int(df.market_id.nunique()), "events": int(df.event_id.nunique()),
                 "split_rows": {"train": int(len(tr)), "val": int(len(va)), "test": int(len(te))},
                 "split_events": {"train": int(tr.event_id.nunique()), "val": int(va.event_id.nunique()),
                                  "test": int(te.event_id.nunique())},
                 "split_close_ranges": {k: [rng_iso(v.close.min()), rng_iso(v.close.max())]
                                        for k, v in (("train", tr), ("val", va), ("test", te))}},
        "validation": val_res, "walk_forward": wf, "test": test,
        "selected_model": best.name, "verdict": verdict, "beats_market": bool(beats),
        "runtime_s": round(time.time() - t0, 1),
    }
    REPORTS.mkdir(parents=True, exist_ok=True)
    json.dump(report, open(REPORTS / "evaluation.json", "w"), indent=1)

    # Ship the full logistic model as the inference artifact: transparent coefficients in JSON
    # (no pickle), features computable for any live Polymarket market from its price history.
    # Refit on train+val; the test set was not used for selection.
    final = Logit("logit_full", X_full, 1.0).fit(tv, None)
    rng = np.random.default_rng(SEED)
    boots = []
    evs = tv.event_id.unique()
    for _ in range(200):
        pick = rng.choice(evs, len(evs), replace=True)
        sub = tv[tv.event_id.isin(set(pick))]
        m = LogisticRegression(C=1.0, max_iter=2000).fit(X_full(sub), sub.y.values)
        boots.append([float(m.intercept_[0]), *map(float, m.coef_[0])])
    full_name = next(c.name for c in chosen if c.name.startswith("logit_full"))
    ft = test[full_name]
    art = {
        "version": "logit-full-v1", "trained_at": report["generated_at"],
        "family": "logistic regression on market log-odds, horizon, momentum, volatility, age, category",
        "venues": ["polymarket"], "feature_names": FULL_NAMES, "categories": CATS,
        "intercept": float(final.m.intercept_[0]), "coef": list(map(float, final.m.coef_[0])),
        "bootstrap_params": boots, "eps": EPS, "history_resample_hours": 12,
        "training_data": report["data"],
        "validation": {"metric": "Brier, held-out test period", "brier_model": ft["brier"],
                       "brier_market": test["market"]["brier"], "delta": ft["vs_market"]["delta"],
                       "delta_ci": ft["vs_market"]["ci95"], "ece_model": ft["ece"], "ece_market": test["market"]["ece"],
                       "n_test": int(len(te)), "test_period": report["data"]["split_close_ranges"]["test"]},
        "status": "validated" if ft["vs_market"]["ci95"][1] < 0 else "experimental",
        "verdict": ("Beats the market price on held-out data." if ft["vs_market"]["ci95"][1] < 0 else
                    "Does not beat the market price on held-out data (95% CI of the Brier difference includes 0)."),
    }
    ARTIFACT.parent.mkdir(parents=True, exist_ok=True)
    json.dump(art, open(ARTIFACT, "w"), indent=1)

    print(f"rows={len(df)} train/val/test={len(tr)}/{len(va)}/{len(te)}")
    print("validation:", {k: round(v['brier'], 5) for k, v in val_res.items()})
    for k, v in test.items():
        extra = f" delta={v['vs_market']['delta']:+.5f} ci={[round(x, 5) for x in v['vs_market']['ci95']]}" if "vs_market" in v else ""
        print(f"TEST {k:28s} brier={v['brier']:.5f} logloss={v['log_loss']:.4f} ece={v['ece']:.4f}{extra}")
    print("walk-forward:", [{k: (round(v, 5) if isinstance(v, float) else v) for k, v in r.items()} for r in wf])
    print("selected:", best.name, "|", verdict)


if __name__ == "__main__":
    main()

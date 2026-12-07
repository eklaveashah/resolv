"""Build the point-in-time forecasting dataset from raw Polymarket downloads.

One row per (market, horizon h): the prediction time is t = close - h days, where
`close` is the market's actual close/resolution time (closedTime). Every feature
uses only price observations at or before t, plus facts known when the market was
listed (scheduled endDate, creation time, category tags). Lifetime volume is NOT
used: the API reports it as of resolution, which would leak the future.

Output: data/processed/polymarket_rows.csv and data/processed/dataset_summary.json
Run:    python research/build_dataset.py
"""
from __future__ import annotations

import csv
import json
import math
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
sys.path.insert(0, str(ROOT / "research"))

from rcommon import PROCESSED, RAW  # noqa: E402
from resolv.markets.common import map_category  # noqa: E402

HORIZONS_D = (1, 3, 7, 30)
DAY = 86400.0


def ts(s: str | None) -> float | None:
    from datetime import datetime, timezone
    if not s:
        return None
    s = s.strip().replace(" ", "T")
    if s.endswith("+00"):
        s += ":00"
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.timestamp()


def price_at(hist: list[dict], t: float) -> float | None:
    """Last observed price at or before t (binary search)."""
    lo, hi = 0, len(hist) - 1
    if not hist or hist[0]["t"] > t:
        return None
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if hist[mid]["t"] <= t:
            lo = mid
        else:
            hi = mid - 1
    return float(hist[lo]["p"])


def features(hist: list[dict], t: float, start: float, sched_end: float | None) -> dict | None:
    """Point-in-time features. `hist` may contain future points; they are never read."""
    past = [h for h in hist if h["t"] <= t]
    if len(past) < 2:
        return None
    p = float(past[-1]["p"])
    p1 = price_at(past, t - DAY)
    p7 = price_at(past, t - 7 * DAY)
    win = [float(h["p"]) for h in past if h["t"] >= t - 7 * DAY]
    diffs = [b - a for a, b in zip(win, win[1:])]
    vol7 = (sum(d * d for d in diffs) / len(diffs)) ** 0.5 if diffs else 0.0
    return {
        "p": p,
        "mom1": p - p1 if p1 is not None else 0.0,
        "mom7": p - p7 if p7 is not None else 0.0,
        "has7": int(p7 is not None),
        "vol7": vol7,
        "n_obs": len(past),
        "age_d": (t - start) / DAY,
        "to_sched_end_d": ((sched_end - t) / DAY) if sched_end else 0.0,
        "last_obs_age_h": (t - past[-1]["t"]) / 3600,
    }


def main() -> None:
    meta = json.load(open(RAW / "polymarket" / "selected_markets.json"))
    rows, skips = [], Counter()
    for m in meta:
        try:
            prices = json.loads(m["outcomePrices"])
        except (TypeError, ValueError):
            skips["bad_prices"] += 1
            continue
        y = 1 if prices[0] == "1" else 0
        close = ts(m.get("closedTime")) or ts(m.get("umaEndDate")) or ts(m.get("endDate"))
        start = ts(m.get("startDate")) or ts(m.get("createdAt"))
        sched_end = ts(m.get("endDate"))
        hp = RAW / "polymarket" / "history" / f"{m['id']}.json"
        if not hp.exists() or close is None or start is None:
            skips["no_history_or_dates"] += 1
            continue
        hist = sorted(json.load(open(hp)).get("history") or [], key=lambda h: h["t"])
        hist = [h for h in hist if isinstance(h.get("p"), (int, float)) and 0 <= h["p"] <= 1]
        if len(hist) < 3:
            skips["short_history"] += 1
            continue
        cat = map_category(*(m.get("tags") or []), m.get("event_title"), m.get("question"))
        for h in HORIZONS_D:
            t = close - h * DAY
            if t < start + DAY:
                skips[f"too_young_h{h}"] += 1
                continue
            f = features(hist, t, start, sched_end)
            if f is None:
                skips[f"no_price_h{h}"] += 1
                continue
            if f["last_obs_age_h"] > 72:
                skips[f"stale_price_h{h}"] += 1
                continue
            rows.append({"market_id": m["id"], "event_id": m.get("event_id") or m["id"], "category": cat,
                         "horizon_d": h, "t": round(t), "close": round(close), "y": y,
                         "question": (m.get("question") or "")[:160], **{k: round(v, 6) if isinstance(v, float) else v
                                                                         for k, v in f.items()}})
    PROCESSED.mkdir(parents=True, exist_ok=True)
    out = PROCESSED / "polymarket_rows.csv"
    with open(out, "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)
    mk = {r["market_id"] for r in rows}
    summary = {
        "source": "Polymarket (gamma-api closed markets + clob prices-history, 12h fidelity)",
        "n_selected_markets": len(meta), "n_markets_with_rows": len(mk), "n_rows": len(rows),
        "n_events": len({r["event_id"] for r in rows}),
        "close_range_utc": [min(r["close"] for r in rows), max(r["close"] for r in rows)],
        "rows_by_horizon": dict(Counter(r["horizon_d"] for r in rows)),
        "markets_by_category": dict(Counter({r["market_id"]: r["category"] for r in rows}.values()).most_common()),
        "yes_rate": round(sum(r["y"] for r in rows) / len(rows), 4),
        "skips": dict(skips),
    }
    json.dump(summary, open(PROCESSED / "dataset_summary.json", "w"), indent=1)
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main()

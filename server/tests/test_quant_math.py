import math

import numpy as np
import pytest

from resolv.quant.kelly import kalshi_fee, kelly_binary
from resolv.quant.montecarlo import Position, repair_correlation, simulate
from resolv.quant.opportunity import score
from resolv.quant.risk import exclusive_corr, heuristic_correlation, position_metrics


def test_kelly_closed_form_yes():
    r = kelly_binary(0.6, 0.5, side="YES")
    assert r.kelly_full == pytest.approx(0.2)
    assert r.recommendation == pytest.approx(0.2)


def test_kelly_no_side_symmetric():
    assert kelly_binary(0.4, 0.5, side="NO").kelly_full == pytest.approx(0.2)
    # (q - p) / q for NO at YES price q
    assert kelly_binary(0.3, 0.5, side="NO").kelly_full == pytest.approx((0.5 - 0.3) / 0.5)


def test_kelly_zero_without_edge():
    r = kelly_binary(0.45, 0.5, side="YES")
    assert r.recommendation == 0.0
    assert r.edge_after_costs < 0


def test_kelly_uses_ask_and_fees_reduce_stake():
    plain = kelly_binary(0.6, 0.5, side="YES", bid=0.49, ask=0.51)
    assert plain.entry_price == pytest.approx(0.51)
    feed = kelly_binary(0.6, 0.5, side="YES", bid=0.49, ask=0.51, fee_per_contract=0.02)
    assert feed.kelly_full < plain.kelly_full


def test_kelly_fraction_and_cap():
    r = kelly_binary(0.9, 0.5, side="YES", fraction=0.25, max_fraction=0.1)
    assert r.recommendation == pytest.approx(0.1)


def test_kalshi_fee_rounds_up_to_cent():
    # 0.07 * 10 * 0.5 * 0.5 = 0.175 -> 0.18
    assert kalshi_fee(10, 0.5) == pytest.approx(0.18)


def test_mc_mean_matches_analytic_ev_independent():
    pos = [Position("YES", 100, 0.4, 0.5), Position("NO", 50, 0.7, 0.6), Position("YES", 30, 0.2, 0.1)]
    r = simulate(pos, None, n_paths=200_000, seed=1)
    assert r["mean"] == pytest.approx(r["analytic_ev"], abs=1.0)
    assert r["max_loss"] == -180
    assert r["max_gain"] == pytest.approx(100 / 0.4 - 100 + 50 / 0.3 - 50 + 30 / 0.2 - 30)


def test_mc_correlation_widens_distribution():
    pos = [Position("YES", 100, 0.5, 0.5), Position("YES", 100, 0.5, 0.5)]
    ind = simulate(pos, None, n_paths=100_000, seed=2)
    cor = simulate(pos, np.array([[1, 0.9], [0.9, 1]]), n_paths=100_000, seed=2)
    assert cor["std"] > ind["std"] * 1.2
    assert cor["mean"] == pytest.approx(ind["mean"], abs=2.0)


def test_psd_repair():
    bad = np.array([[1, 0.9, -0.9], [0.9, 1, 0.9], [-0.9, 0.9, 1]])
    R, repaired = repair_correlation(bad)
    assert repaired
    assert np.linalg.eigvalsh(R).min() > -1e-9
    assert np.allclose(np.diag(R), 1)


def test_exclusive_corr_exact():
    # Two exclusive events with p=0.5 each are perfectly anti-correlated.
    assert exclusive_corr(0.5, 0.5) == pytest.approx(-1.0)
    assert exclusive_corr(0.2, 0.3) == pytest.approx(-math.sqrt(0.06 / (0.8 * 0.7)))


def test_heuristic_correlation_labels_assumptions():
    R, used = heuristic_correlation([
        {"event_id": "e1", "category": "Politics", "prob": 0.3, "mutually_exclusive_group": True},
        {"event_id": "e1", "category": "Politics", "prob": 0.2, "mutually_exclusive_group": True},
        {"event_id": "e2", "category": "Politics", "prob": 0.5, "mutually_exclusive_group": False},
    ])
    assert R[0, 1] < 0 and R[0, 2] == pytest.approx(0.1)
    assert any("exclusive" in u for u in used)


def test_position_metrics_no_side():
    m = position_metrics("NO", 60, 0.4, 0.4)
    assert m["contracts"] == pytest.approx(100)
    assert m["pnl_if_no"] == pytest.approx(40)
    assert m["pnl_if_yes"] == pytest.approx(-60)
    assert m["ev_market"] == pytest.approx(0.0)


def test_opportunity_monotonic_in_edge_and_zero_reliability():
    kw = dict(spread=0.02, volume_24h=1e5, days_to_close=10, freshness="live")
    a = score(0.5, 0.55, reliability=1, **kw)["score"]
    b = score(0.5, 0.60, reliability=1, **kw)["score"]
    assert b > a > 0
    z = score(0.5, 0.60, reliability=0, **kw)
    assert z["score"] == 0 and z["label"] == "Watch"

import math
import sys
from pathlib import Path

import numpy as np
import pytest

from resolv.forecast.model import build_features, load_model
from resolv.schema import Market

ROOT = Path(__file__).resolve().parents[2]


def mkt(p=0.4, venue="polymarket", close_in_d=5.0, now=1_000_000.0):
    return Market(id=f"{venue}:1", venue=venue, venue_id="1", title="t", prob=p, category="Politics",
                  close_time=now + close_in_d * 86400, created_time=now - 40 * 86400)


def hist(now, ps):
    return [{"t": now - (len(ps) - 1 - i) * 43200, "p": v} for i, v in enumerate(ps)]


@pytest.fixture(scope="module")
def model():
    m = load_model()
    if m is None:
        pytest.skip("no artifact; run research/evaluate.py")
    return m


def test_artifact_loads_and_predicts_in_unit_interval(model):
    now = 1_000_000.0
    out = model.predict(mkt(now=now), hist(now, [0.3, 0.35, 0.4, 0.4]), now)
    assert 0 < out["model_prob"] < 1
    assert out["interval"][0] <= out["model_prob"] <= out["interval"][1] or abs(out["interval"][0] - out["model_prob"]) < 0.05
    assert out["status"] in ("validated", "experimental")


def test_none_without_history_or_other_venue(model):
    now = 1_000_000.0
    assert model.predict(mkt(now=now), [], now) is None
    assert model.predict(mkt(venue="kalshi", now=now), hist(now, [0.3, 0.4]), now) is None


def test_monotone_in_market_price(model):
    now = 1_000_000.0
    qs = [model.predict(mkt(p=p, now=now), hist(now, [p] * 15), now)["model_prob"] for p in (0.1, 0.3, 0.5, 0.7, 0.9)]
    assert qs == sorted(qs)


def test_features_ignore_future_points():
    now = 1_000_000.0
    past = hist(now, [0.3, 0.35, 0.4])
    poison = past + [{"t": now + 3600, "p": 0.99}, {"t": now + 86400, "p": 0.0}]
    kw = dict(now=now, horizon_d=5, age_d=40, to_sched_end_d=5, category="Politics", cats=["Politics"], eps=0.005)
    assert np.allclose(build_features(0.4, past, **kw), build_features(0.4, poison, **kw))


def test_live_features_match_training_features():
    """The inference feature builder must agree with research/build_dataset.py."""
    sys.path.insert(0, str(ROOT / "research"))
    from build_dataset import features as train_features
    now = 2_000_000.0
    h = hist(now, [0.2, 0.25, 0.22, 0.3, 0.28, 0.35, 0.33, 0.4, 0.38, 0.42, 0.41, 0.45, 0.44, 0.5, 0.48])
    tf = train_features(h, now, now - 40 * 86400, now + 5 * 86400)
    x = build_features(tf["p"], h, now, 5, 40, 5, "Politics", ["Politics"], 0.005)
    assert x[3] == pytest.approx(tf["mom1"]) and x[4] == pytest.approx(tf["mom7"])
    assert x[5] == pytest.approx(tf["vol7"], rel=1e-6)
    assert x[6] == pytest.approx(math.log1p(tf["age_d"]))

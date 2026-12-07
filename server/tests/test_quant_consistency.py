import pytest

from resolv.quant.consistency import exclusive_group_check, ladder_check, match_cross_venue, parse_threshold
from resolv.schema import Market


def mk(i, title, prob, bid=None, ask=None, venue="kalshi", event="e", outcome=None, close=2e9, src="mid"):
    return Market(id=f"{venue}:{i}", venue=venue, venue_id=str(i), event_id=f"{venue}:{event}", title=title, prob=prob,
                  bid=bid, ask=ask, outcome=outcome, close_time=close, prob_source=src, mutually_exclusive_group=True)


@pytest.mark.parametrize("text,expected", [
    ("Above $120,000", ("above", 120000.0)),
    ("at least 4.25%", ("above", 4.25)),
    ("120k or more", ("above", 120000.0)),
    ("Above -3%", ("above", -3.0)),
    ("Above $1.2 trillion", ("above", 1.2e12)),
    ("below 3.5%", ("below", 3.5)),
    ("Bitcoin above $50,000 on December 7, 2026", ("above", 50000.0)),
    ("Who wins the 2028 election?", None),
])
def test_parse_threshold(text, expected):
    assert parse_threshold(text) == expected


def test_ladder_detects_violation_with_two_sided_quotes():
    ms = [mk(1, "CPI above 3.0%?", 0.40, 0.39, 0.41, outcome="Above 3.0%"),
          mk(2, "CPI above 3.5%?", 0.60, 0.59, 0.61, outcome="Above 3.5%"),
          mk(3, "CPI above 4.0%?", 0.10, 0.09, 0.11, outcome="Above 4.0%")]
    out = ladder_check(ms)
    assert len(out) == 1 and out[0]["violation"] == pytest.approx(0.2)
    assert out[0]["classification"] == "inconsistent_after_costs_candidate"


def test_ladder_ignores_stale_last_trades():
    ms = [mk(1, "CPI above 3.0%?", 0.40, 0.39, 0.41, outcome="Above 3.0%"),
          mk(2, "CPI above 3.5%?", 0.97, None, None, outcome="Above 3.5%", src="last"),
          mk(3, "CPI above 4.0%?", 0.10, 0.09, 0.11, outcome="Above 4.0%")]
    assert ladder_check(ms) == []


def test_exclusive_sell_all_needs_only_exclusivity():
    ms = [mk(1, "A", 0.6, 0.58, 0.62), mk(2, "B", 0.5, 0.48, 0.52)]
    g = exclusive_group_check(ms)
    assert g["classification"] == "inconsistent_after_costs_candidate"
    assert "risk-free" not in str(g).lower()


def test_exclusive_buy_all_requires_exhaustive_looking_set():
    # Only two of many outcomes listed: sum of asks < 1 is NOT an opportunity.
    ms = [mk(1, "A", 0.10, 0.09, 0.11), mk(2, "B", 0.05, 0.04, 0.06)]
    assert exclusive_group_check(ms)["classification"] == "consistent"


def test_cross_venue_matches_identical_and_rejects_qualifier_changes():
    a = [mk(1, "Will Putin and Zelenskyy meet next in Turkey?", 0.02, 0.01, 0.03, venue="polymarket"),
         mk(2, "Will Podemos win exactly 1 seat in the 2026 election?", 0.02, 0.01, 0.03, venue="polymarket"),
         mk(3, "Will Troyes be relegated from the 2026-27 Ligue 1?", 0.35, 0.34, 0.36, venue="polymarket")]
    b = [mk(11, "Will Putin and Zelenskyy meet next in Turkey?", 0.13, 0.12, 0.14),
         mk(12, "Will Podemos win at least 1 seat in the 2026 election?", 0.98, 0.97, 0.99),
         mk(13, "Will Troyes win the 2026-27 Ligue 1?", 0.14, 0.13, 0.15)]
    out = match_cross_venue(a, b)
    assert [(r["a"]["id"], r["b"]["id"]) for r in out] == [("polymarket:1", "kalshi:11")]
    assert out[0]["gap_after_spread"] == pytest.approx(0.09)


def test_ladder_does_not_compare_different_subjects():
    """Regression: two players' ladders in one game event were compared with each other."""
    def prop(i, who, x, p):
        return mk(i, f"{who}: {x}+ receptions", p, p - .01, p + .01, outcome=f"{who}: {x}+")
    ms = [prop(1, "Lamb", 3, .8), prop(2, "Lamb", 5, .5), prop(3, "Lamb", 7, .2),
          prop(4, "Smith", 4, .6), prop(5, "Smith", 6, .3), prop(6, "Smith", 8, .1)]
    assert ladder_check(ms) == []

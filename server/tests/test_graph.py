import pytest

from resolv.graph import analyse_family, build
from resolv.schema import Market


def leg(i, x, p, bid=None, ask=None, direction="Above"):
    return Market(id=f"kalshi:L{i}", venue="kalshi", venue_id=f"L{i}", event_id="kalshi:E", title=f"CPI {direction.lower()} {x}%?",
                  outcome=f"{direction} {x}%", prob=p, bid=bid, ask=ask, category="Economics", prob_source="mid")


def test_ladder_median_and_quartiles_from_fitted_curve():
    ms = [leg(1, 2.0, 0.90, .89, .91), leg(2, 2.5, 0.75, .74, .76), leg(3, 3.0, 0.50, .49, .51),
          leg(4, 3.5, 0.25, .24, .26), leg(5, 4.0, 0.10, .09, .11)]
    f = analyse_family(ms)
    assert f["type"] == "ladder" and f["status"] == "ordered"
    assert f["quantiles"]["q50"]["value"] == pytest.approx(3.0)
    assert f["quantiles"]["q25"]["value"] == pytest.approx(2.5)
    assert f["quantiles"]["q75"]["value"] == pytest.approx(3.5)
    assert f["quantiles"]["q10"]["value"] == pytest.approx(2.0)


def test_ladder_crossed_vs_soft():
    crossed = analyse_family([leg(1, 1.0, .50, .48, .52), leg(2, 1.5, .60, .58, .62), leg(3, 2.0, .20, .19, .21)])
    assert crossed["status"] == "crossed" and crossed["checks"][0]["kind"] == "crossed"
    soft = analyse_family([leg(1, 1.0, .50, .40, .60), leg(2, 1.5, .53, .45, .58), leg(3, 2.0, .20, .19, .21)])
    assert soft["status"] == "soft"


def test_median_outside_strikes_is_reported_as_bound():
    f = analyse_family([leg(1, 1.0, .30), leg(2, 2.0, .20), leg(3, 3.0, .10)])
    assert f["quantiles"]["q50"]["value"] is None and f["quantiles"]["q50"]["bound"] == "below"


def test_set_family_sums_and_note():
    ms = [Market(id=f"polymarket:{i}", venue="polymarket", venue_id=str(i), event_id="polymarket:E", title=t, outcome=t,
                 prob=p, bid=p - .01, ask=p + .01, mutually_exclusive_group=True) for i, (t, p) in enumerate([("A", .3), ("B", .2)])]
    f = analyse_family(ms)
    assert f["type"] == "set" and f["sum_mid"] == pytest.approx(.5) and "not list every outcome" in f["note"]


class FakeNews:
    def items(self, limit, linked_only):
        return [{"id": "n1", "title": "Fed holds rates steady", "source": "Federal Reserve", "kind": "official",
                 "url": "https://www.federalreserve.gov/x", "published_at": 1.0, "topics": ["Economics"],
                 "entities": ["Federal Reserve", "Interest rates"],
                 "links": [{"market_id": "kalshi:L1", "score": .6, "reasons": ["shared entities: Federal Reserve"]}]}]


def test_build_graph_nodes_edges_and_names():
    ms = [leg(1, 2.0, .9, .89, .91), leg(2, 2.5, .6, .59, .61)]
    ms[0] = ms[0].model_copy(update={"title": "Will the Fed cut interest rates in December?"})
    idx = {m.id: m for m in ms}
    g = build(ms, idx.get, FakeNews(), {})
    kinds = {n["kind"] for n in g["nodes"]}
    assert {"contract", "event", "headline", "name"} <= kinds
    assert any(e["kind"] == "link" and e["score"] == .6 for e in g["edges"])
    assert g["counts"]["contracts"] == 2 and g["counts"]["headlines"] == 1
    assert "no weight" in g["note"]


def test_event_with_several_ladders_is_split_by_template():
    def prop(i, who, x, p):
        return Market(id=f"kalshi:P{i}", venue="kalshi", venue_id=f"P{i}", event_id="kalshi:G", title=f"{who}: {x}+ receptions",
                      outcome=f"{who}: {x}+", prob=p, bid=p - .01, ask=p + .01, category="Sports", prob_source="mid")
    ms = [prop(1, "Lamb", 3, .8), prop(2, "Lamb", 5, .5), prop(3, "Lamb", 7, .2),
          prop(4, "Smith", 3, .6), prop(5, "Smith", 5, .3), prop(6, "Smith", 7, .1)]
    f = analyse_family(ms)
    assert f["type"] == "ladders" and len(f["ladders"]) == 2 and f["status"] == "ordered"
    assert {round(l["quantiles"]["q50"]["value"], 2) for l in f["ladders"]} == {5.0, round(3 + 2 * (0.1 / 0.3), 2)}

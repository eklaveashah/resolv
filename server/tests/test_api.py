"""API contract and security tests. Offline: venue calls are disabled, markets are fixtures."""
import time

import pytest
from fastapi.testclient import TestClient

from resolv.api.app import S, app
from resolv.schema import Market
from resolv.store import Store, set_store

NOW = time.time()


def fixtures():
    ev = "polymarket:ev1"
    return [
        Market(id="polymarket:1", venue="polymarket", venue_id="1", event_id=ev, event_title="Fed decision in December?",
               title="Will the Fed cut rates by 25 bps in December?", outcome="25 bps cut", category="Economics",
               prob=0.30, bid=0.29, ask=0.31, prev_prob_24h=0.25, volume=1e6, volume_24h=5e4, liquidity=1e5,
               close_time=NOW + 5 * 86400, created_time=NOW - 60 * 86400, rules="Resolves YES if the FOMC cuts by 25 bps.",
               mutually_exclusive_group=True, history_key="tok1", fetched_at=NOW, prob_source="mid"),
        Market(id="polymarket:2", venue="polymarket", venue_id="2", event_id=ev, event_title="Fed decision in December?",
               title="Will the Fed hold rates in December?", outcome="No change", category="Economics",
               prob=0.68, bid=0.67, ask=0.69, volume=2e6, volume_24h=8e4, close_time=NOW + 5 * 86400,
               mutually_exclusive_group=True, history_key="tok2", fetched_at=NOW, prob_source="mid"),
    ]


@pytest.fixture()
def client():
    set_store(Store(":memory:"))
    with TestClient(app) as c:
        S.markets.load(fixtures(), "polymarket", NOW)
        S.markets.load([Market(id="kalshi:KXFED-1", venue="kalshi", venue_id="KXFED-1", title="Fed cuts in December?",
                               category="Economics", prob=0.33, bid=0.32, ask=0.34, volume=500, volume_24h=100,
                               close_time=NOW + 5 * 86400, fetched_at=NOW, prob_source="mid")], "kalshi", NOW)
        yield c


def test_health_and_sources(client):
    d = client.get("/api/health").json()
    assert d["ok"] and d["markets"] == 3 and d["offline"]
    assert {v["source"] for v in d["venues"]} == {"polymarket", "kalshi", "manifold"}


def test_markets_filter_sort_and_shape(client):
    d = client.get("/api/markets", params={"venue": "polymarket", "sort": "prob", "desc": "false"}).json()
    assert d["total"] == 2 and [m["id"] for m in d["items"]] == ["polymarket:1", "polymarket:2"]
    m = d["items"][0]
    assert m["spread"] == pytest.approx(0.02) and m["move_24h"] == pytest.approx(0.05)
    assert m["freshness"] == "live" and "rules" not in m
    assert client.get("/api/markets", params={"min_prob": 0.5}).json()["total"] == 1
    assert client.get("/api/markets", params={"q": "hold"}).json()["items"][0]["id"] == "polymarket:2"


def test_market_detail_and_errors(client):
    d = client.get("/api/markets/polymarket:1").json()
    assert d["market"]["rules"].startswith("Resolves YES") and len(d["event_markets"]) == 2
    assert client.get("/api/markets/polymarket:999").status_code == 404
    assert client.get("/api/markets/evil:../../etc").status_code in (400, 404)


def test_history_falls_back_to_recorded_snapshots_offline(client):
    get_store_ = S.markets.store
    get_store_.record_snapshots([("polymarket:1", NOW - 3600, 0.28, None, None, None), ("polymarket:1", NOW - 60, 0.30, None, None, None)])
    d = client.get("/api/markets/polymarket:1/history", params={"range": "1d"}).json()
    assert d["source"] == "recorded" and len(d["points"]) == 2


def test_watchlist_roundtrip(client):
    assert client.post("/api/watchlist", json={"market_id": "polymarket:1"}).status_code == 200
    assert client.get("/api/watchlist").json()["items"][0]["market"]["id"] == "polymarket:1"
    assert client.post("/api/watchlist", json={"market_id": "polymarket:nope"}).status_code == 404
    assert client.delete("/api/watchlist/polymarket:1").status_code == 200
    assert client.get("/api/watchlist").json()["items"] == []


def test_write_guard_rejects_cross_origin_and_non_json(client):
    r = client.post("/api/watchlist", json={"market_id": "polymarket:1"}, headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    r = client.post("/api/watchlist", content='{"market_id":"polymarket:1"}', headers={"Content-Type": "text/plain"})
    assert r.status_code == 415
    assert client.get("/api/watchlist").json()["items"] == []


def test_write_guard_blocks_remote_clients_without_token():
    set_store(Store(":memory:"))
    with TestClient(app, client=("203.0.113.7", 50000)) as c:
        S.markets.load(fixtures(), "polymarket", NOW)
        assert c.post("/api/watchlist", json={"market_id": "polymarket:1"}).status_code == 403
        assert c.get("/api/markets").status_code == 200  # reads stay open


def test_untrusted_host_header_rejected(client):
    assert client.get("/api/health", headers={"Host": "attacker.example"}).status_code == 400


def test_security_headers_and_static_allowlist(client):
    r = client.get("/terminal/")
    assert r.status_code == 200 and "script-src 'self'" in r.headers["content-security-policy"]
    assert r.headers["x-frame-options"] == "DENY"
    assert client.get("/site/index.html").status_code == 200
    for bad in ("/site/README.md", "/site/..%2Fserver%2Fresolv%2Fconfig.py", "/terminal/../server/resolv/config.py"):
        assert client.get(bad).status_code == 404


def test_kelly_endpoint_uses_venue_quote_and_kalshi_fee(client):
    d = client.post("/api/quant/kelly", json={"p": 0.5, "market_id": "kalshi:KXFED-1", "side": "YES", "bankroll": 1000}).json()
    assert d["entry_price"] == pytest.approx(0.34) and d["fee_per_contract"] > 0
    assert "approximation" in d["fee_source"] and d["recommendation"] > 0
    assert client.post("/api/quant/kelly", json={"p": 1.5, "price": 0.5}).status_code == 422


def test_simulate_validates_correlation(client):
    pos = [{"side": "YES", "stake": 10, "entry_price": 0.5, "prob": 0.5}] * 2
    assert client.post("/api/quant/simulate", json={"positions": pos, "n_paths": 2000}).status_code == 200
    assert client.post("/api/quant/simulate", json={"positions": pos, "correlation": [[1, 2], [2, 1]]}).status_code == 400


def test_paper_portfolio_and_risk(client):
    r = client.post("/api/portfolio/positions", json={"market_id": "polymarket:1", "side": "YES", "stake": 100, "my_prob": 0.4})
    assert r.status_code == 200 and r.json()["entry_prob"] == pytest.approx(0.31)
    client.post("/api/portfolio/positions", json={"market_id": "polymarket:2", "side": "YES", "stake": 50})
    d = client.get("/api/portfolio").json()
    assert d["summary"]["total_stake"] == 150 and d["summary"]["max_loss"] == -150
    assert any("exclusive" in a for a in d["correlation_assumptions"])
    assert d["warnings"]  # two positions in one event


def test_analyst_extractive_cites_sources(client):
    d = client.post("/api/analyst", json={"question": "Why did the Fed cut market move?", "market_id": "polymarket:1"}).json()
    assert d["mode"] == "extractive" and d["sources"][0]["kind"] == "market"
    assert "[1]" in d["answer"] and d["limitations"]
    assert client.post("/api/analyst", json={"question": "x"}).status_code == 422


def test_crossmarket_never_says_risk_free(client):
    d = client.get("/api/crossmarket").json()
    assert "risk-free" not in str(d["exclusive_groups"] + d["cross_venue"] + d["ladders"]).lower().replace("never risk-free", "")
    assert "not" in d["note"].lower() or "none" in d["note"].lower()


def test_one_per_event_keeps_top_market_of_each_event(client):
    d = client.get("/api/markets", params={"sort": "volume_24h", "one_per_event": "true"}).json()
    ids = [m["id"] for m in d["items"]]
    assert "polymarket:2" in ids and "polymarket:1" not in ids and d["total"] == 2


# ---- regression tests from the 2026-12-08 security audit -------------------------------------
def test_write_guard_parses_content_type_essence(client):
    # "text/plain; x=application/json" is a CORS-safelisted (simple) type; it must not pass as JSON.
    r = client.post("/api/watchlist", content=b'{"market_id":"kalshi:X"}', headers={"Content-Type": "text/plain; x=application/json"})
    assert r.status_code == 415
    r = client.post("/api/watchlist", content=b'{"market_id":"kalshi:X"}', headers={"Content-Type": "application/json; charset=utf-8"})
    assert r.status_code != 415


def test_chunked_body_over_cap_rejected(client):
    def gen():
        yield b'{"p":0.5,"x":"'
        for _ in range(100):
            yield b"A" * 1000
        yield b'"}'
    r = client.post("/api/quant/kelly", content=gen(), headers={"Content-Type": "application/json"})
    assert r.status_code == 413


@pytest.mark.parametrize("body", [
    '{"p":NaN,"price":0.5,"bankroll":100}',
    '{"p":0.5,"price":0.5,"bankroll":Infinity}',
    '{"positions":[{"side":"YES","stake":Infinity,"entry_price":0.4,"prob":0.5}]}',
])
def test_nan_and_infinity_rejected_not_500(client, body):
    path = "/api/quant/simulate" if "positions" in body else "/api/quant/kelly"
    r = client.post(path, content=body, headers={"Content-Type": "application/json"})
    assert r.status_code == 422


def test_simulate_rejects_bad_seed_and_ragged_correlation(client):
    pos = {"side": "YES", "stake": 1, "entry_price": 0.4, "prob": 0.5}
    assert client.post("/api/quant/simulate", json={"positions": [pos], "seed": -5}).status_code == 422
    r = client.post("/api/quant/simulate", json={"positions": [pos, pos], "correlation": [[1], [1, 1]]})
    assert r.status_code == 400


def test_position_delete_rejects_out_of_range_id(client):
    assert client.request("DELETE", "/api/portfolio/positions/99999999999999999999999").status_code == 422
    assert client.request("DELETE", "/api/portfolio/positions/0").status_code == 422


def test_default_allowed_hosts_exclude_test_names():
    import importlib, os
    from resolv import config
    old = os.environ.pop("RESOLV_ALLOWED_HOSTS", None)
    try:
        assert "testserver" not in importlib.reload(config).Settings().allowed_hosts
    finally:
        if old is not None:
            os.environ["RESOLV_ALLOWED_HOSTS"] = old
        importlib.reload(config)

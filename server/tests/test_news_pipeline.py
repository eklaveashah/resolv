import pytest

from resolv.news import nlp
from resolv.news.match import Matcher, cluster, observed_move
from resolv.news.parse import FeedError, parse_date, parse_feed, safe_url
from resolv.news.service import parse_fomc
from resolv.schema import Market

RSS = b"""<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
<item><title>Fed cuts rates by 25 basis points &amp; signals pause</title><link>https://example.com/a?utm_source=x&amp;id=1</link>
<description>&lt;p&gt;The &lt;b&gt;FOMC&lt;/b&gt; voted.&lt;/p&gt;</description><pubDate>Mon, 07 Dec 2026 10:00:00 GMT</pubDate></item>
<item><title>Bad link</title><link>javascript:alert(1)</link></item>
</channel></rss>"""

ATOM = b"""<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Atom title</title>
<link rel="alternate" href="https://example.org/x"/><updated>2026-12-07T09:00:00Z</updated><summary>s</summary></entry></feed>"""


def test_rss_parse_strips_html_and_tracking_and_rejects_js():
    items = parse_feed(RSS)
    assert len(items) == 1
    it = items[0]
    assert it["summary"] == "The FOMC voted."
    assert it["url"] == "https://example.com/a?id=1"
    assert it["published_at"] == pytest.approx(1796637600.0)


def test_atom_parse():
    items = parse_feed(ATOM)
    assert items[0]["url"] == "https://example.org/x" and items[0]["published_at"] is not None


def test_doctype_rejected():
    with pytest.raises(FeedError):
        parse_feed(b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><rss><channel></channel></rss>')


def test_safe_url_and_dates():
    assert safe_url("ftp://x/y") is None and safe_url("data:text/html,x") is None
    assert parse_date("2026-12-07T10:00:00Z") == pytest.approx(1796637600.0)
    assert parse_date("garbage") is None


def test_entities_aliases_and_case():
    ents = nlp.entities("FOMC holds rates; Powell says inflation sticky. Second quarter outlook.")
    assert "Federal Reserve" in ents and "Jerome Powell" in ents and "Inflation" in ents
    assert "SEC" not in nlp.entities("the sec ond")


def test_direction_hint_is_labelled_heuristic():
    h = nlp.direction_hint("Senate rejects bill")
    assert h["hint"] == "cue_negative" and "heuristic" in h["method"]


def _m(i, title, cat="Economics"):
    return Market(id=f"kalshi:{i}", venue="kalshi", venue_id=str(i), title=title, prob=0.5, category=cat, close_time=4e9)


def test_matcher_ranks_relevant_market_first():
    ms = [_m(1, "Will the Fed cut interest rates in December?"), _m(2, "Will the Lakers win the NBA title?", "Sports"),
          _m(3, "Will Bitcoin be above $100,000 at year end?", "Crypto")]
    text = "Fed cuts interest rates by 25 basis points as FOMC signals pause"
    item = {"id": "n1", "title": text, "summary": "", "entities": nlp.entities(text), "topics": ["Economics"],
            "published_at": 1.7e9}
    links = Matcher(ms).link([item])["n1"]
    assert links[0]["market_id"] == "kalshi:1"
    assert all(l["market_id"] != "kalshi:2" for l in links)


def test_cluster_groups_same_story():
    a = {"title": "Eisenkot forms new Israeli government", "summary": "", "entities": ["Israel"], "published_at": 100}
    b = {"title": "Eisenkot announces new Israeli government formed", "summary": "", "entities": ["Israel"], "published_at": 200}
    c = {"title": "Lakers beat Celtics", "summary": "", "entities": ["NBA"], "published_at": 150}
    groups = cluster([a, b, c])
    assert sorted(len(g) for g in groups) == [1, 2]


def test_observed_move():
    h = [{"t": 0, "p": 0.4}, {"t": 10, "p": 0.45}, {"t": 20, "p": 0.6}]
    om = observed_move(h, 12)
    assert om["before"] == 0.45 and om["after"] == 0.6 and om["delta"] == pytest.approx(0.15)
    assert "not attributed" in om["label"]
    assert observed_move(h, 100) is None


def test_parse_fomc():
    html = ('<h4><a id="1">2026 FOMC Meetings</a></h4><div class="fomc-meeting__month col"><strong>December</strong></div>'
            '\n<div class="fomc-meeting__date col">8-9*</div>')
    out = parse_fomc(html)
    assert len(out) == 1 and "8-9 December 2026" in out[0]["label"] and out[0]["sep"]


def test_fomc_cache_survives_restart():
    """Regression: the cached FOMC calendar was unpacked wrongly after a restart (500 on /api/catalysts)."""
    import time
    from resolv.news.service import NewsService
    from resolv.store import Store
    st = Store(":memory:")
    future = time.time() + 3 * 86400
    st.kv_set("fomc", [[{"t": future, "label": "FOMC decision (8-9 December 2026)", "sep": True}], time.time()])
    ns = NewsService(st, lambda: [])
    cats = ns.catalysts(days=7)
    assert len(cats) == 1 and cats[0]["kind"] == "official_schedule"

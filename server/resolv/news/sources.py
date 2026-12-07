"""Curated, legally accessible feeds. Headline + summary + link only; never article bodies.

Each feed was verified to respond to an automated client on 2026-12-07. Feeds that
refused (BLS 403, Treasury 404, CNBC 403, CoinDesk 403) are intentionally absent.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Feed:
    key: str
    name: str
    url: str
    kind: str          # "official" | "outlet"
    topic_hint: str | None = None


FEEDS: list[Feed] = [
    Feed("fed", "Federal Reserve", "https://www.federalreserve.gov/feeds/press_all.xml", "official", "Economics"),
    Feed("sec", "SEC", "https://www.sec.gov/news/pressreleases.rss", "official", "Finance"),
    Feed("cftc", "CFTC", "https://www.cftc.gov/RSS/RSSGP/rssgp.xml", "official", "Finance"),
    Feed("whitehouse", "White House", "https://www.whitehouse.gov/news/feed/", "official", "Politics"),
    Feed("bbc-world", "BBC World", "https://feeds.bbci.co.uk/news/world/rss.xml", "outlet"),
    Feed("bbc-business", "BBC Business", "https://feeds.bbci.co.uk/news/business/rss.xml", "outlet", "Economics"),
    Feed("bbc-politics", "BBC Politics", "https://feeds.bbci.co.uk/news/politics/rss.xml", "outlet", "Politics"),
    Feed("bbc-tech", "BBC Technology", "https://feeds.bbci.co.uk/news/technology/rss.xml", "outlet", "Tech & AI"),
    Feed("bbc-sport", "BBC Sport", "https://feeds.bbci.co.uk/sport/rss.xml", "outlet", "Sports"),
    Feed("npr-news", "NPR News", "https://feeds.npr.org/1001/rss.xml", "outlet"),
    Feed("npr-politics", "NPR Politics", "https://feeds.npr.org/1014/rss.xml", "outlet", "Politics"),
    Feed("guardian-world", "The Guardian World", "https://www.theguardian.com/world/rss", "outlet"),
    Feed("guardian-uspol", "The Guardian US Politics", "https://www.theguardian.com/us-news/us-politics/rss", "outlet", "Politics"),
    Feed("nyt-politics", "New York Times Politics", "https://rss.nytimes.com/services/xml/rss/nyt/Politics.xml", "outlet", "Politics"),
    Feed("nyt-business", "New York Times Business", "https://rss.nytimes.com/services/xml/rss/nyt/Business.xml", "outlet", "Economics"),
    Feed("nyt-world", "New York Times World", "https://rss.nytimes.com/services/xml/rss/nyt/World.xml", "outlet"),
    Feed("aljazeera", "Al Jazeera", "https://www.aljazeera.com/xml/rss/all.xml", "outlet"),
]

# GDELT DOC 2.0 queries (optional; GDELT rate-limits aggressively). One query per refresh, rotated.
GDELT_QUERIES = [
    '(bitcoin OR ethereum OR crypto) sourcelang:english',
    '("federal reserve" OR inflation OR "interest rates") sourcelang:english',
    '(election OR polls OR primary) sourcelang:english',
    '("artificial intelligence" OR openai OR nvidia) sourcelang:english',
]
GDELT_URL = "https://api.gdeltproject.org/api/v2/doc/doc"

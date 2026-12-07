"""Helpers shared by venue adapters: safe number parsing, category mapping, prob choice."""
from __future__ import annotations

import re
from datetime import datetime

CATEGORIES = ("Economics", "Politics", "Crypto", "Sports", "Tech & AI", "Geopolitics",
              "Climate & Weather", "Culture", "Science", "Finance", "Other")

_CAT_RULES: list[tuple[str, tuple[str, ...]]] = [
    ("Crypto", ("crypto", "bitcoin", "ethereum", "btc", "eth", "solana", "xrp", "doge", "stablecoin")),
    ("Economics", ("econom", "fed", "fomc", "inflation", "cpi", "gdp", "jobs", "unemployment", "rates", "recession",
                   "tariff", "treasury", "mortgage", "payroll")),
    ("Finance", ("financ", "stock", "s&p", "nasdaq", "dow", "earnings", "ipo", "company", "companies", "commodit",
                 "oil", "gold", "forex", "index")),
    ("Politics", ("politic", "election", "trump", "senate", "congress", "president", "governor", "mayor", "primary",
                  "democrat", "republican", "cabinet", "supreme court", "scotus", "approval")),
    ("Geopolitics", ("geopolit", "world", "war", "ukraine", "russia", "israel", "gaza", "iran", "china", "taiwan",
                     "nato", "ceasefire", "middle east", "global")),
    ("Sports", ("sport", "nba", "nfl", "mlb", "nhl", "soccer", "football", "tennis", "golf", "ufc", "f1", "formula",
                "premier league", "champions league", "olympic", "basketball", "baseball", "hockey", "cricket", "esports",
                "boxing", "ncaa")),
    ("Tech & AI", ("tech", "ai", "openai", "artificial intelligence", "apple", "google", "nvidia", "tesla", "spacex",
                   "elon", "software", "science and technology")),
    ("Climate & Weather", ("climate", "weather", "temperature", "hurricane", "snow", "rain", "heat")),
    ("Culture", ("culture", "entertainment", "movie", "music", "oscar", "grammy", "box office", "tv", "celebrit",
                 "pop culture", "mentions", "awards", "youtube", "tiktok", "social")),
    ("Science", ("science", "health", "space", "nasa", "pandemic", "covid", "measles")),
]


def map_category(*labels: str | None) -> str:
    text = " ".join(l.lower() for l in labels if l)
    if not text:
        return "Other"
    for cat, keys in _CAT_RULES:
        for k in keys:
            if len(k) <= 3:
                if re.search(rf"\b{re.escape(k)}\b", text):
                    return cat
            elif k in text:
                return cat
    return "Other"


def num(v) -> float | None:
    if v is None or v == "":
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if f != f or f in (float("inf"), float("-inf")):
        return None
    return f


def prob(v) -> float | None:
    f = num(v)
    if f is None or f < 0 or f > 1:
        return None
    return f


def ts(v) -> float | None:
    """ISO-8601 string or epoch (s or ms) -> epoch seconds."""
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        return float(v) / 1000.0 if v > 1e11 else float(v)
    try:
        return datetime.fromisoformat(str(v).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def clip_text(s: str | None, n: int) -> str | None:
    if not s:
        return None
    s = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", str(s)).strip()
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def choose_prob(bid: float | None, ask: float | None, last: float | None) -> tuple[float | None, str | None]:
    """Best market-implied probability.

    * two-sided book with spread <= 10c: midpoint
    * wider two-sided book: last trade only if it lies inside the current bid/ask
      (a last trade outside the quote is stale), otherwise the midpoint
    * one-sided or empty book: last trade
    """
    if bid is not None and ask is not None and 0 < ask and bid < ask:
        mid = round((bid + ask) / 2, 4)
        if (ask - bid) <= 0.10 + 1e-9:
            return mid, "mid"
        if last is not None and bid <= last <= ask:
            return last, "last"
        return mid, "mid"
    if last is not None and 0 < last < 1:
        return last, "last"
    return None, None

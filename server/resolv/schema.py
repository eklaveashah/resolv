"""Normalized data model shared by every venue adapter, the API and the terminal.

Conventions
-----------
* Probabilities are floats in [0, 1]. A Market is always a *binary* contract
  ("Yes" side). Multi-outcome venue events are expanded into one Market per
  outcome, grouped by ``event_id``.
* ``prob`` is the best available market-implied probability: the bid/ask
  midpoint when a two-sided book exists and the spread is <= 0.10, otherwise
  the last traded price. ``prob_source`` records which one was used.
* Every market carries ``source`` and ``fetched_at`` (UTC epoch seconds of the
  last successful fetch from the venue). Freshness is derived, never assumed.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

Venue = Literal["kalshi", "polymarket", "manifold"]
Freshness = Literal["live", "delayed", "stale", "unavailable", "historical"]


class Market(BaseModel):
    id: str                       # globally unique: "<venue>:<venue id>"
    venue: Venue
    venue_id: str                 # Kalshi ticker / Polymarket market id / Manifold id
    event_id: str | None = None   # "<venue>:<event id>" groups outcomes of one event
    event_title: str | None = None
    title: str                    # human question
    outcome: str | None = None    # outcome label within a multi-outcome event
    category: str = "Other"
    url: str | None = None
    status: Literal["open", "closed", "resolved", "unknown"] = "open"
    prob: float | None = None
    prob_source: Literal["mid", "last", "venue"] | None = None
    bid: float | None = None
    ask: float | None = None
    last: float | None = None
    prev_prob_24h: float | None = None   # venue-reported price ~24h ago when available
    volume: float | None = None          # lifetime, venue units (USD / contracts / mana)
    volume_24h: float | None = None
    liquidity: float | None = None
    open_interest: float | None = None
    close_time: float | None = None      # epoch s: trading ends / expected resolution
    created_time: float | None = None
    rules: str | None = None             # resolution criteria (truncated)
    resolution_source: str | None = None
    mutually_exclusive_group: bool = False
    history_key: str | None = None       # venue-specific key used to fetch price history
    fetched_at: float | None = None
    currency: Literal["USD", "MANA"] = "USD"
    resolution: Literal["YES", "NO"] | None = None

    @property
    def spread(self) -> float | None:
        if self.bid is None or self.ask is None:
            return None
        return max(0.0, self.ask - self.bid)


class PricePoint(BaseModel):
    t: float   # epoch seconds
    p: float   # probability


class SourceHealth(BaseModel):
    source: str
    status: Freshness
    fetched_at: float | None = None
    age_s: float | None = None
    count: int = 0
    error: str | None = None


class NewsItem(BaseModel):
    id: str
    title: str
    summary: str = ""
    url: str
    source: str
    published_at: float | None = None
    fetched_at: float
    entities: list[str] = Field(default_factory=list)
    topics: list[str] = Field(default_factory=list)
    cluster_id: str | None = None


class MarketLink(BaseModel):
    """Relevance link between a news item (or event cluster) and a market."""
    market_id: str
    score: float           # 0..1 relevance
    reasons: list[str] = Field(default_factory=list)

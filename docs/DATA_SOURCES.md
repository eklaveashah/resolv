# Data sources

All sources are public endpoints used without authentication, within their published or observed rate limits. Status verified 2026-12-07 from this environment.

## Live market data
| Venue | Endpoints | Coverage | Notes |
|---|---|---|---|
| Polymarket | `gamma-api.polymarket.com/events` (active, by 24h volume, 40×50 events); `clob.polymarket.com/prices-history`, `/book` | ~19,000 binary markets | CLOB history rejects explicit windows > ~2 weeks; longer ranges use `interval=1m|max`. "Restricted" markets may not be tradable in some jurisdictions. |
| Kalshi | `api.elections.kalshi.com/trade-api/v2/events?with_nested_markets=true` (full crawl), `/markets?tickers=` (hot quotes), `/series/{s}/markets/{t}/candlesticks`, `/markets/{t}/orderbook` | ~136,000 open listings; ~40,000 kept (≥ 100 contracts traded) | Multivariate combo markets (`KXMVE*`) excluded. Shared-IP 429s handled by backoff. Volumes are contracts. |
| Manifold | `api.manifold.markets/v0/search-markets`, `/bets` | ~300 (≥ 20 unique bettors) | **Play money (mana)**; labelled, excluded from sizing and cross-venue checks. |

## News & official sources (headline, summary, link only)
Working: Federal Reserve (press releases), SEC (press releases), CFTC, White House, BBC (World, Business, Politics, Technology, Sport), NPR (News, Politics), The Guardian (World, US Politics), New York Times (Politics, Business, World), Al Jazeera, GDELT DOC 2.0 (optional; heavily rate-limited and often times out).
Excluded because they refuse automated clients (403/404): BLS, US Treasury, CNBC, CoinDesk. No paywalls are bypassed; article bodies are never fetched.

Catalysts: Federal Reserve FOMC meeting calendar (`fomccalendars.htm`, parsed daily).

## Historical research data
See `docs/MODEL_EVALUATION.md` § Data and `research/README.md`. Polymarket closed markets (Jan 2024 – Dec 2026 end-months), 4,972 sampled, 4,970 histories at 12-hour fidelity, 389 MB raw (gitignored). Kalshi settled-market candlesticks work but were not yet included.

## Terms
Users must check each venue's terms before commercial redistribution of prices. Resolv displays venue data with attribution and links back to the venue; news items link to the original publisher.

# Product strategy (working draft, 2026-12-07)

> Evidence status: the market observations below come from what we measured in this session (venue catalogs, volumes, data availability). Statements about competitors and willingness to pay are **assumptions from general knowledge, not verified research**; each is marked (A) and should be tested with users before it drives decisions.

## What we observed
- Market structure is fragmented: ~136k open Kalshi listings (only ~40k with ≥ 100 contracts traded), ~19k active Polymarket binary markets, plus play-money venues. Finding what matters is itself the problem.
- The same question appears on both real-money venues (e.g. Putin–Zelenskyy meeting venue, Serie A/Ligue 1 relegation, Critics' Choice awards) with visible price gaps, but true equivalence requires reading rules.
- Logical inconsistencies inside one venue are real and frequent (e.g. Kalshi fed-funds ladder with "Above 1.75%" priced above "Above 1.50%"; DXY "LOW" barriers out of order).
- Our own study: a simple model does **not** reliably beat market prices on held-out data. The defensible value today is *speed to understanding* and *consistency checking*, not alpha claims.

## Wedge
**"Why did this move, what's next, and is it consistent?"** for active prediction-market traders and researchers: one screen that connects a price to the news, the catalyst calendar, the related markets and the rules — with honest uncertainty. Primary differentiators:
1. Event-to-market linking with reasons and observed (not attributed) moves.
2. Cross-market consistency checks across and within venues, with caveats.
3. Transparent quant: every estimate next to its validation record.

## Ideal customer profiles
1. **Active retail/semipro traders** on Kalshi/Polymarket (multi-venue, trade around catalysts). Job: find mispriced/inconsistent markets fast; know when news lands. (A) willing to pay $20–50/month.
2. **Research & media desks** covering elections, macro, geopolitics. Job: cite market-implied odds with context and sources. (A) team plans.
3. **Quant funds / market makers** exploring event contracts. Job: normalized data, consistency signals, history. (A) data/API licensing.

## Monetization hypotheses (A)
- Free: delayed data, screener, news wire.
- Pro ($39/mo, current site pricing): live data, alerts, cross-market scanner, analyst (LLM), portfolio tools, exports.
- Desk (custom): API access, history archive, team seats.
- Data product: the normalized cross-venue archive with point-in-time snapshots and news alignment (accrues value daily — see moat).

## Defensibility
- **Point-in-time archive** (prices, books, news links) starting now; cannot be backfilled later → data moat.
- **Forward-scored ledger** of every estimate → credibility no new entrant has.
- Venue-agnostic normalization + resolution-rule equivalence mapping (human-verified pairs) is tedious and compounding.

## Go-to-market (A)
- Public "consistency board" and weekly "what moved and why" posts generated from the terminal (product-led content).
- Shareable market pages with sources (SEO on market questions).
- Community: prediction-market Discords/X; offer free Pro to early researchers.

## Risks
- Venue API terms/rate limits (commercial redistribution needs review per venue).
- Regulatory: present as analytics, never advice; no order routing.
- Data costs: low today (public APIs, one small server ≈ $10–40/month (A)); LLM costs scale with analyst usage — extractive default keeps baseline cost near zero.

## 30-day plan
1. Host the terminal (single VM + reverse proxy, write token), connect website `API_ORIGIN`.
2. Forward ledger + daily scoring; publish the scoreboard.
3. Alerts (price move, news link, consistency flag) for watchlist.
4. Human-verified cross-venue pairs (start with top 100 by volume).
5. 10 user interviews per ICP; instrument usage.

## 90-day plan
- Kalshi historical study; embeddings for news matching; order-book snapshots for liquidity features; accounts & billing; API beta for Desk; WebSocket streams where venues support them.

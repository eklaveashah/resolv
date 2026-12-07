# Architecture

```
                 ┌──────────────── external, untrusted ─────────────────┐
                 │ Kalshi API   Polymarket Gamma+CLOB   Manifold API    │
                 │ 17 RSS/Atom feeds   GDELT DOC API   Fed FOMC page    │
                 └───────────────┬──────────────────────────────────────┘
                                 │  resolv/http.py: host allowlist (SSRF guard), per-host pacing,
                                 │  429/5xx backoff, timeouts, 24 MB cap
         ┌───────────────────────┴───────────────────────────┐
         │                                                   │
 markets/{kalshi,polymarket,manifold}.py              news/{sources,parse,nlp}.py
   normalize → schema.Market                            safe XML → NewsItem dicts
         │                                                   │
 markets/service.py  MarketService                    news/service.py  NewsService
   per-venue loops (60 s; Kalshi full crawl 15 min      refresh every 180 s, 72 h window,
   + hot quotes for top 1,000 + watchlist)              dedup, entities/topics, clusters,
   per-market freshness, snapshots → SQLite             links (news/match.py), catalysts
   history / order books on demand (cached)             relink in a worker thread ≤ every 4 min
         │                                                   │
         └───────────────┬───────────────────────────────────┘
                         │
   quant/ (pure functions)        forecast/model.py           analyst/engine.py
   kelly · montecarlo · risk      JSON-coefficient logistic   retrieval → cited answer
   consistency · opportunity      (research artifact)         extractive | Claude
                         │
                 api/app.py + routes_extra.py (FastAPI)
                 middleware: TrustedHost · WriteGuard (CSRF/auth) · SecurityHeaders (CSP, body cap)
                 /api/*  ·  /terminal/ (static ES modules)  ·  /site/* (website allowlist)
                         │
                 terminal/  (vanilla JS, no build; CSP script-src 'self')
```

## Key decisions (see DECISIONS.md for alternatives considered)
- **One process, no external infra.** FastAPI + in-memory catalog + SQLite (WAL). Enough for a single-tenant terminal; the costliest part (Kalshi crawl) is bounded at ~1 request/0.35 s.
- **Normalized binary contracts.** Multi-outcome events become one `Market` per outcome grouped by `event_id`; `mutually_exclusive_group` carries the venue's flag.
- **Probability definition.** Mid if spread ≤ 10¢; else last trade only when inside the quote; else mid. Freshness per market from its own fetch time.
- **News matching** is lexical + entity based (TF-IDF bigrams, gazetteer, category, time) — explainable, fast (all ~59k markets × ~350 articles in ≈ 1–3 s), no model downloads. Embeddings are a roadmap item.
- **Terminal without a framework.** ~2,000 lines of ES modules; a tiny `h()` DOM builder keeps all external text as text nodes, making XSS structurally hard; works under a strict CSP.
- **Model artifact as JSON** (coefficients + bootstrap params), never pickle.

## Data model
`schema.Market`: `id` (`venue:venue_id`), `event_id`, `title`, `outcome`, `category` (normalized taxonomy), `prob` + `prob_source`, `bid`, `ask`, `last`, `prev_prob_24h` (venue-reported), `volume`, `volume_24h`, `liquidity`, `open_interest`, `close_time`, `created_time`, `rules`, `resolution_source`, `mutually_exclusive_group`, `history_key`, `fetched_at`, `currency` (USD/MANA).

SQLite tables: `price_snapshots` (top 1,500 USD markets by 24h volume + watchlist, every 5 min, pruned at 14 days), `watchlist`, `paper_positions`, `kv` (news cache, FOMC calendar).

## Refresh cadence & measured load (2026-12-07)
| Source | Cadence | Requests per cycle |
|---|---|---|
| Polymarket events | 60 s | ≤ 40 pages (≈ 1–3 s) |
| Kalshi | full crawl every 15 min (~150 pages, ~60 s); hot quotes every 60 s | 10 batched `/markets?tickers=` calls |
| Manifold | 60 s | 1 |
| News | 180 s | 17 feeds + 1 GDELT query |
| FOMC calendar | daily | 1 |

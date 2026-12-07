# HTTP API

Base: `http://127.0.0.1:8000`. Interactive OpenAPI docs at `/api/docs`. All responses are JSON with `Cache-Control: no-store`. Errors: `{"detail": "..."}` (validation/HTTP) or `{"error": "..."}` (middleware).

## Health & sources
- `GET /api/health` → `{ok, version, uptime_s, markets, offline, venues:[SourceHealth], news:[SourceHealth], model, analyst_mode}`
- `GET /api/sources` → `{venues, news}`; SourceHealth = `{source, status: live|delayed|stale|unavailable, fetched_at, age_s, count, error}`

## Markets
- `GET /api/markets` — query: `q`, `venue` (repeatable), `category` (repeatable), `min_prob`, `max_prob`, `min_volume_24h`, `min_liquidity`, `max_spread`, `min_move`, `closes_within_days`, `min_days_to_close`, `include_closed`, `include_play_money`, `has_news`, `sort` (`volume_24h|volume|liquidity|move|closing|prob|spread|divergence|news`), `desc`, `limit` (≤500), `offset`. → `{items:[MarketOut], total, as_of, venues}`. MarketOut = Market fields (minus `rules`) + `spread, move_24h, freshness, age_s, days_to_close, play_money, news_count, divergence`.
- `GET /api/categories` → counts per category.
- `GET /api/markets/{id}` → `{market (with rules), event_markets, related, news, forecast, watching}`
- `GET /api/markets/{id}/history?range=1d|1w|1m|3m|all` → `{points:[{t,p}], source: venue|recorded}`
- `GET /api/markets/{id}/book` → `{bids:[[p,size]], asks, fetched_at}` (502 if the venue fails, 404 for Manifold)
- `GET /api/markets/{id}/forecast` → model output or `{available:false, reason}`
- `GET /api/markets/{id}/news` → linked articles with `relevance, reasons, observed_move`
- `GET /api/search?q=` → `{markets, news, events}` (command palette)

## News, events, catalysts
- `GET /api/news?limit&q&topic&linked_only&source(official|outlet|feed key)` → `{items:[{id,title,summary,url,source,kind,published_at,entities,topics,direction,links:[{market_id,score,reasons,title,venue,prob,move_24h}]}], sources}`
- `GET /api/events?limit&topic`, `GET /api/events/{id}` (adds `timeline`)
- `GET /api/catalysts?days&limit` → `[{t,title,kind: official_schedule|market_close,source,url,market_ids,markets,volume_24h}]`

## Cross-market & opportunities
- `GET /api/crossmarket` → `{exclusive_groups, ladders, cross_venue, note}` (cached 90 s). `classification ∈ consistent | inconsistent_but_not_tradeable | inconsistent_after_costs_candidate | probable_mismatch`, each with `caveats`.
- `GET /api/opportunities` → scored rows with components (see QUANT_METHODS.md).

## Quant
- `POST /api/quant/kelly` `{p, market_id? | price/bid/ask, side: YES|NO|auto, fraction, max_fraction, bankroll?, fee_per_contract?}`
- `POST /api/quant/simulate` `{positions:[{side,stake,entry_price,prob,fee_per_contract}], correlation?, n_paths, seed}` (rate-limited 30/min)

## Watchlist & paper portfolio (writes: loopback only unless `RESOLV_WRITE_TOKEN`; send `X-Resolv-Token`)
- `GET /api/watchlist`, `POST /api/watchlist {market_id, note?}`, `DELETE /api/watchlist/{id}`
- `GET /api/portfolio` → positions with metrics, summary, exposure, simulation, sensitivity, correlation assumptions, warnings
- `POST /api/portfolio/positions {market_id, side, stake, entry_prob?, my_prob?, note?}`, `DELETE /api/portfolio/positions/{id}`, `POST /api/portfolio/scenario {outcomes:{market_id: bool}}`

## Model & analyst
- `GET /api/model` (model card), `GET /api/model/report` (evaluation + backtest JSON)
- `POST /api/analyst {question, market_id?}` → `{answer (markdown with [n]), mode: extractive|llm, facts, estimates, limitations, sources:[{n,kind,title,url,ts,detail}]}` (rate-limited 12/min/client)

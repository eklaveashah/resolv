# CLAUDE.md — working on Resolv

Read `docs/HANDOFF.md` first: it has current state, open work and the roadmap.

## Commands
- Run: `scripts/run.sh` → http://127.0.0.1:8000/terminal/ (first Kalshi crawl ≈ 60 s)
- Tests (offline): `cd server && RESOLV_OFFLINE=1 python -m pytest tests -q`
- JS syntax: `for f in terminal/js/*.js terminal/js/views/*.js; do node --experimental-default-type=module --check "$f"; done`
- Research: `python research/acquire_polymarket.py all` (≈ 15 min, network) → `python research/build_dataset.py` → `python research/evaluate.py` → `python research/backtest.py`

## Architecture rules
- Every venue is normalized to `server/resolv/schema.py::Market` (binary YES contract, probs in [0,1], `<venue>:<id>` ids). Add venues as adapters in `server/resolv/markets/` and register them in `markets/service.py::VENUES`.
- All outbound HTTP goes through `server/resolv/http.py` (host allowlist = SSRF guard, per-host pacing, backoff, size cap). New hosts must be added to `HOST_POLICY`.
- Probability = bid/ask mid when spread ≤ 10¢, else last trade only if inside the quote (`markets/common.py::choose_prob`). Never show a stale last trade outside the quote.
- Freshness is per market (`MarketService.market_freshness`), from the market's own fetch time.
- Terminal: no build step, no dependencies, CSP `script-src 'self'`. Build DOM with `h()` from `terminal/js/core.js`; never use HTML-string sinks (CI greps for them).
- Model features at inference must match training (`tests/test_forecast_model.py::test_live_features_match_training_features`).

## Honesty rules (non-negotiable)
- Never fabricate prices, news, metrics or results. Example/illustrative content must be labelled.
- Cross-market findings are *candidates* with caveats; never call anything risk-free arbitrage.
- News links are relevance, not causation; observed moves are "not attributed".
- A model is "validated" only if the 95% CI of Brier(model) − Brier(market) on held-out data is entirely below 0. Today it is not: label it experimental.
- Update the dated figures on `index.html`/`methodology.html` from `research/reports/evaluation.json` when the study is re-run.

## Security
- Writes (watchlist, portfolio) are loopback-only unless `RESOLV_WRITE_TOKEN` is set; Host header allowlist (`RESOLV_ALLOWED_HOSTS`) defends against DNS rebinding. Keep both.
- External text (news, market rules) is untrusted: render as text, pass to the LLM inside a delimited "untrusted data" block.
- Never commit `.env`, data files or secrets.

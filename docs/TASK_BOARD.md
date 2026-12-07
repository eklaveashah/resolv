# Task board (status as of 2026-12-07)

Statuses: Not started · In progress · Implemented · Tested · Verified (tested + checked in the browser with live data) · Blocked · Experimental

| ID | Pri | Task | Status | Evidence |
|---|---|---|---|---|
| T01 | P0 | Repo audit + baseline checkpoint (`baseline-pre-mvp` tag) | Verified | HANDOFF § Before |
| T02 | P0 | Network access to venues/news | Verified | DATA_SOURCES |
| T03 | P0 | Normalized schema + rate-limited HTTP client | Tested | `schema.py`, `http.py` |
| T04 | P0 | Polymarket, Kalshi, Manifold adapters, freshness | Verified | e2e, `/api/health` |
| T05 | P0 | News ingestion (17 feeds), safe parsing | Verified | `test_news_pipeline.py`, news view |
| T06 | P0 | News → market linking with reasons | Verified | market page, wire |
| T07 | P0 | Market detail with history, book, rules | Verified | 12-step flow |
| T08 | P0 | Quant correctness (Kelly, MC, risk) | Tested | `test_quant_math.py` |
| T09 | P0 | Forecast vs baseline evaluation | Verified | MODEL_EVALUATION |
| T10 | P0 | Terminal UI | Verified | screenshots, e2e |
| T11 | P0 | Critical security fixes | Tested | SECURITY_AUDIT S1–S3 |
| T12 | P0 | Setup docs, CI, Docker | Implemented | README, ci.yml (CI not yet run on GitHub), Dockerfile (not built here: no Docker daemon) |
| T13 | P1 | Events + catalysts | Verified | events/calendar views |
| T14 | P1 | Research analyst | Verified (extractive) · Implemented (LLM, untested: no key) | `test_api.py`, e2e |
| T15 | P1 | Screener, presets, saved filters | Verified | screener |
| T16 | P1 | Cross-market checks | Verified | cross view, tests |
| T17 | P1 | Watchlist | Verified | e2e |
| T18 | P1 | Backtest | Tested | backtest.json |
| T19 | P1 | Model transparency (card, reliability) | Verified | model view |
| T20 | P1 | Website update | Verified | site screenshots |
| T21 | P2 | Paper portfolio + MC risk | Verified | portfolio view |
| T22 | P2 | Alerts | Not started | roadmap |
| T23 | P2 | WebSockets | Not started | roadmap |
| T24 | P2 | Kalshi historical study | Not started | endpoints verified |
| T25 | P3 | Accounts, billing, hosted deployment | Not started | HANDOFF |

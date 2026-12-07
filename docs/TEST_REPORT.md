# Test report — 2026-12-07

## Automated (offline, `cd server && RESOLV_OFFLINE=1 python -m pytest tests -q`)
**56 passed, 0 failed** (≈ 2 s). Coverage was not measured with a coverage tool; the list below is what is exercised.

| File | Tests | What it checks |
|---|---|---|
| `test_quant_math.py` | 13 | Kelly closed forms (YES/NO), zero without edge, ask used, fees reduce stake, fraction & cap, Kalshi fee rounding, MC mean ≈ analytic EV, exact max loss/gain, correlation widens dispersion, PSD repair, exclusive-event correlation, labelled correlation assumptions, position metrics, opportunity score monotonicity & zero reliability |
| `test_quant_consistency.py` | 13 | Threshold parsing table (units, negatives, dates), ladder violation detection, stale legs ignored, sell-all vs buy-all exhaustiveness, cross-venue matching accepts identical questions and rejects qualifier changes ("exactly" vs "at least", "relegated" vs "win") |
| `test_news_pipeline.py` | 11 | RSS/Atom parsing, HTML stripping, tracking-param removal, `javascript:` links dropped, DOCTYPE rejected, dates, entity aliases & case rules, heuristic labelling, matcher ranks the relevant market first, clustering, observed move, FOMC page parsing, FOMC cache survives restart (regression) |
| `test_forecast_model.py` | 5 | Artifact loads, predictions in (0,1), monotone in price, None for other venues / no history, **future data cannot affect features**, **live features equal training features** |
| `test_api.py` | 14 | Health, filters/sorting/shape, detail & 404/400, history fallback, watchlist round-trip, write guard (cross-origin 403, non-JSON 415, remote client 403), untrusted Host 400, CSP & static allowlist, Kelly with Kalshi fee, simulation validation, paper portfolio risk & concentration warnings, analyst citations, no "risk-free" wording |

CI (`.github/workflows/ci.yml`) runs these plus `pip-audit`, a JS syntax check of every terminal module, and a grep that fails on HTML-string sinks.

## Browser end-to-end (Playwright/Chromium against the live server and live data)
- **All 11 routes** load with zero console errors and zero failed API calls (after fixes below).
- **12-step new-user workflow** — all passed: open → find "fed december" via command palette → market page → 1W/1M history from the venue API → linked news (3) → resolution criteria (1,319 chars) → analyst answer with citations → model panel (experimental, band, validation) → event outcomes + related markets → watch → Kelly + paper NO position → portfolio & watchlist reflect it → `g o` back to overview.
- Website (`index.html`, `methodology.html`) at 1440 and 390 px: no horizontal overflow.

### Defects found by these tests and fixed
1. JS syntax error (missing paren) prevented the terminal loading — caught by e2e console capture.
2. `/api/catalysts` 500 after restart (FOMC cache unpacked wrongly) — fixed + regression test.
3. News link enrichment rebuilt a 59k-entry dict per article: `/api/news` 6.5 s → 31 ms, `/api/search` 5.8 s → 0.17 s.
4. Polymarket history > 2 weeks silently fell back to sparse snapshots (also starving model features) — fixed.
5. Command palette dropped the first keystrokes — focus made synchronous.
6. Stale last trades outside the quote shown as the price (Kalshi CPI leg 97 % vs 18–28 % quote) — fixed.
7. Cross-venue matcher paired different questions — rebuilt with qualifier/filler rules + tests.
8. TF-IDF `max_df` crash on small catalogs — fixed (unit test).

## Measured performance (local, live data, ~59k markets)
| Endpoint | Latency |
|---|---|
| `/api/health` | 6 ms |
| `/api/events?limit=60` | 14 ms |
| `/api/news?limit=300` | 31 ms |
| `/api/search` | 110–170 ms |
| `/api/catalysts?days=14` | 147 ms |
| `/api/markets?limit=50` (filter+sort over 59k) | ~450 ms |
| `/api/crossmarket` (first compute; cached 90 s) | 1.8 s |
| News refresh (17 feeds, network-bound) | ~12 s |
| Kalshi full crawl | ~35–60 s |

Not yet measured: concurrent-load behaviour, chart rendering at > 5k points, long-run memory growth.

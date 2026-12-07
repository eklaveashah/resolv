# Handoff — 2026-12-07

## Before this session
The repository contained only the static marketing website (index/methodology/404, `style.css`, `script.js`). Its README referenced a terminal prototype, an ML pipeline, a worker and a deploy service (`../Prototype`, `MLModel/`, `worker/`, `deploy/`) that are **not in this repository** — so there was no Monte Carlo engine, Kelly calculator, model, backend or terminal to audit or preserve here. The site itself was careful and honest (labelled samples, a dated "no model has beaten the market" statement) and is preserved.

## Now
- `server/`: FastAPI service with live Kalshi/Polymarket/Manifold data (~59k markets), news intelligence (17 feeds), catalysts, cross-market checks, quant library, research analyst, paper portfolio, security middleware. 56 offline tests.
- `terminal/`: full terminal UI (11 views, command palette, shortcuts), browser-tested.
- `research/`: reproducible Polymarket study (4,972 markets → 13,370 rows), evaluation, backtest; shipped JSON model artifact (experimental).
- Website: updated to the real study results and a dated real screenshot; OG image.
- Docs: this folder. CI workflow, Dockerfile, run script.

## Update — evidence graph & identity restored
- The original Prototype terminal (`~/Desktop/Resolv/Prototype` on the owner's Mac, never in git) had the palette, serif `resolv` logo and an Evidence graph. These are restored: palette and logo in `terminal/app.css`, graph in `terminal/js/views/graph.js` (key `5`), data from `GET /api/graph` (`server/resolv/graph.py`).
- The Prototype's "Worked example" mode (curated sample headlines with demo weights) was deliberately not ported: only the live Board view, where nothing is modelled.
- Bug found while building it: ladder grouping stripped outcome labels, merging different players' ladders inside one game event and reporting false "crossed" books. Fixed in `quant/consistency.py::question_template` with regression tests.
- Setup on a Mac: `python3.15 -m venv .venv && .venv/bin/pip install -r server/requirements.txt`, then `Start Resolv Terminal.command` (untracked, created in the owner's local clone).

## How to run
`scripts/run.sh` → http://127.0.0.1:8000/terminal/ · tests: `cd server && RESOLV_OFFLINE=1 python -m pytest tests -q`

## Environment notes
- The cloud session's network initially blocked all market/news hosts; access became available during the session. A fresh environment may need these hosts allowed (see `docs/DATA_SOURCES.md`).
- No `ANTHROPIC_API_KEY` was available: analyst LLM mode is implemented but not exercised end-to-end.
- Nothing was deployed. The branch `claude/compassionate-feynman-yrb1ca` is pushed; `main` (GitHub Pages) is untouched. Merging updates the public website (new preview section, updated proof figures, `og.png`, `terminal-preview.png`); the Python/terminal files are not served by Pages except as static files (they contain no secrets).

## Top 10 next improvements (priority order)
1. **Host the service** (VM + Caddy/nginx TLS, `RESOLV_ALLOWED_HOSTS`, `RESOLV_WRITE_TOKEN`), set website `API_ORIGIN`.
2. **Forward ledger**: persist each model estimate at fixed horizons; score at resolution; publish.
3. **Alerts** on watchlist: price move thresholds, new linked news, consistency flags (email/webhook).
4. **WebSocket feeds** (Polymarket CLOB, Kalshi) for the hot set; reduce polling.
5. **Human-verified cross-venue pairs** with rule diffs; turn candidates into a curated product.
6. **Embeddings** for news↔market matching (small local model) + evaluation set of labelled links.
7. **Kalshi historical dataset** (settled + candlesticks) and a second model study.
8. **Point-in-time archive** of quotes/books (Parquet) — the data moat.
9. **Accounts & multi-user state** (per-user watchlists/portfolios), then billing.
10. **Economic release calendar** (CPI, payrolls) from an accessible official source or licensed feed.

## Agent/workstream log (what actually ran)
- Three parallel background workstreams were launched (quant library, news intelligence, forecasting research). They were stopped by an interrupt early; the research workstream had written and started the Polymarket acquisition script (`research/acquire_polymarket.py`, `rcommon.py`), which completed; the quant workstream had written `quant/kelly.py` (reviewed, tested, kept). Everything else was implemented directly in the main session. No other agents ran; the "100-agent" organization in the mandate was not instantiated.

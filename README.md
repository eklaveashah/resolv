# Resolv

**An intelligence terminal for prediction markets.** Resolv puts live prices from Kalshi, Polymarket and Manifold in one normalized view, links them to news from official sources and major outlets, flags logical inconsistencies across related markets, and shows every quantitative estimate next to the evidence of how well it has actually performed.

![Resolv terminal overview](docs/screenshots/terminal-overview.png)

![Evidence graph](docs/screenshots/terminal-graph.png)

> Captured 2026-12-07 with live data. Resolv is an analytics tool: it never places trades, and its model is labelled **experimental** because it has not beaten the market price on held-out data.

## What it does

| Area | What you get | Data |
|---|---|---|
| Markets | ~59,000 active markets (Polymarket ~19k, Kalshi ~40k, Manifold ~300) in one schema: midpoint/last probability, bid/ask, spread, 24h move, volume, liquidity, close time, rules, per-market freshness | Venue public APIs, refreshed every 60 s (Kalshi: hot set every 60 s, full crawl every 15 min) |
| Screener | Filters (venue, category, probability, volume, spread, move, time to close, news), sortable columns, presets, saved filters | Live catalog |
| Market detail | Probability chart (1D–ALL) with news-publication markers, order book, event outcomes, related markets, resolution criteria, model estimate with uncertainty band, Kelly sizing after spread and fees, paper positions | Venue history + order book APIs |
| News intelligence | 17 feeds (Fed, SEC, CFTC, White House, BBC, NPR, Guardian, NYT, Al Jazeera) + GDELT; dedup, entity/topic tagging, event clustering, relevance links to markets with reasons, observed price change since publication | RSS/Atom, GDELT DOC API |
| Events & catalysts | Story clusters ranked by importance; calendar of FOMC decisions (parsed from the Fed's calendar) and the scheduled close of the most-traded markets | Fed website, venues |
| Evidence graph | The live board as a picture (restored from the original prototype, rebuilt on live data): rings = contracts (arc = price), hexagons = event families, squares = headlines, diamonds = shared names; Orbit and Constellation layouts, tour, search, topic isolation, link tracing, minimap; family inspector with fitted ladder median/quartiles and crossed-book checks | Live catalog + news links |
| Cross-market | Near-identical questions across venues, mutually-exclusive outcome sums, threshold-ladder monotonicity — each labelled a *candidate* with caveats, never "risk-free" | Live catalog |
| Research analyst | Answers grounded in retrieved records with numbered citations; deterministic extractive mode by default, optional Claude mode with `ANTHROPIC_API_KEY` | Everything above |
| Portfolio & risk | Paper positions, EV under market vs your probabilities, Gaussian-copula Monte Carlo (VaR/CVaR, distribution), exposure, correlation assumptions, sensitivity | Live quotes |
| Model & validation | Model card, held-out metrics vs the market baseline with bootstrap CIs, reliability diagram, walk-forward folds, backtest with cost sensitivity | `research/reports/*.json` |

## Quick start

Requires Python 3.11+ (tested on 3.13 and 3.15). On macOS, install it from python.org if `python3 --version` shows 3.9.

```bash
python3 -m venv .venv && .venv/bin/pip install -r server/requirements.txt
```

```bash
scripts/run.sh
```

Open <http://127.0.0.1:8000/terminal/>. The first full Kalshi crawl takes about a minute; Polymarket and Manifold appear within seconds. Press `Ctrl K` to search, `g` + a letter to navigate (shown in the sidebar).

Run the tests (offline, no network needed):

```bash
cd server && RESOLV_OFFLINE=1 python -m pytest tests -q
```

Docker:

```bash
docker build -t resolv . && docker run -p 8000:8000 -e RESOLV_ALLOWED_HOSTS=localhost,127.0.0.1 resolv
```

Configuration is via environment variables; see [`.env.example`](.env.example).

## Website live feed

The public site (resolvterminal.com, GitHub Pages) has no server, so the **Live feed** workflow
(`.github/workflows/live-feed.yml`) runs `scripts/build_site_feed.py` every 15 minutes and publishes
`feed.json` (headlines matched to contracts, venue prices, build time) as the single commit on the
`live-feed` branch. The site reads it from raw.githubusercontent.com and labels its age; if it is
unreachable the page falls back to the public GDELT wire and says so.

## Repository layout

```
index.html, methodology.html, 404.html,   public website (GitHub Pages, resolvterminal.com)
style.css, script.js, CNAME, robots.txt…
server/resolv/          Python service (FastAPI)
  markets/              Kalshi, Polymarket, Manifold adapters + MarketService
  news/                 feeds, safe parsing, NLP, matching, clustering, catalysts
  quant/                Kelly, Monte Carlo, risk, consistency checks, opportunity score
  forecast/             model inference + artifacts/model.json
  analyst/              research analyst (extractive / Claude)
  api/                  HTTP API, security middleware
server/tests/           72 offline tests (math, parsers, API contracts, security)
terminal/               terminal UI (dependency-free ES modules, no build step)
research/               data acquisition, dataset build, evaluation, backtest, reports
data/raw, data/processed  research data (gitignored; regenerate with research/)
docs/                   architecture, API, methods, audits, strategy, handoff
```

## Model status (honest summary)

On 2,928 held-out forecasts from 799 Polymarket events (Apr–Dec 2026), the best model's Brier score was 0.1494 vs 0.1505 for the market price; the 95% event-bootstrap interval of the difference, [−0.0036, +0.0013], includes zero. **No model beats the market**, so the shipped model is labelled experimental and the opportunity ranking gives it zero weight. Full details: [docs/MODEL_EVALUATION.md](docs/MODEL_EVALUATION.md).

## Documentation

- [Architecture](docs/ARCHITECTURE.md) · [API](docs/API.md) · [Data sources](docs/DATA_SOURCES.md)
- [Model evaluation](docs/MODEL_EVALUATION.md) · [Quant methods](docs/QUANT_METHODS.md) · [News intelligence](docs/NEWS_INTELLIGENCE.md)
- [Security audit](docs/SECURITY_AUDIT.md) · [Test report](docs/TEST_REPORT.md) · [Known limitations](docs/KNOWN_LIMITATIONS.md)
- [Product strategy](docs/PRODUCT_STRATEGY.md) · [Handoff & roadmap](docs/HANDOFF.md) · [Website operations](docs/WEBSITE.md)
- [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md)

## Disclaimer

Resolv is general information produced from public data. It is not a broker, exchange or investment adviser, it is not a recommendation to trade, and simulated historical results are not a guarantee of future results. Event contracts can lose their full value.

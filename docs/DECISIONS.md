# Decision log

| # | Decision | Alternatives | Why |
|---|---|---|---|
| D1 | Keep the website at the repo root | Move to `apps/website/` | GitHub Pages serves root with `CNAME`; moving would break the live site on merge. |
| D2 | Python/FastAPI service | Node | Quant/ML stack (numpy, sklearn) in one language; small footprint. |
| D3 | Vanilla ES-module terminal, no build | React/Vite | Zero dependencies, strict CSP, structurally safe DOM via `h()`; adequate for ~2k lines. |
| D4 | In-memory catalog + SQLite | Postgres/Redis | Single-tenant MVP; no ops cost. Revisit for multi-user hosting. |
| D5 | Kalshi two-tier refresh (full 15 min + hot 1,000/min), keep ≥ 100 contracts traded | Full crawl every minute | 136k listings take ~60 s to crawl and hit rate limits; most are never traded. |
| D6 | Probability = mid (≤10¢) else in-quote last | Always last trade | Found stale last trades far outside the quote. |
| D7 | Manifold included, labelled play money | Exclude | Breadth for discovery; excluded from sizing/arbitrage. |
| D8 | Lexical + gazetteer news matching | Embeddings | No model downloads, explainable reasons, fast; embeddings on roadmap. |
| D9 | Cross-venue matching near-identical only | Fuzzy similarity | Fuzzy matching produced confident false pairs; precision beats recall for a "candidate" list. |
| D10 | Ship logistic model as experimental | Ship GBM (validation winner) / ship nothing | GBM was worst on test; logistic has best point estimate and transparent coefficients; status shown honestly. |
| D11 | Pass mark = 95% CI of Brier diff < 0 | Point estimate | Avoids marketing noise as skill. |
| D12 | Analyst extractive by default, Claude optional | LLM-only | Works without keys/costs; cannot fabricate; LLM adds fluency when configured. |
| D13 | Writes loopback-only unless token | Open writes | Prevents a hosted instance from being world-writable. |
| D14 | Do not push to `main` | Push | Branch policy; merging changes the public site, which the owner should approve. |

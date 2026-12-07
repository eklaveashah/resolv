# Known limitations

## Product
- **Single-user, local-first.** Watchlist and paper portfolio are shared by everyone who can reach the server; writes are restricted to loopback (or a shared token). No accounts.
- **No real-time streaming.** Prices are polled (60 s; Kalshi outside the hot 1,000 markets refresh every 15 min and show as DELAYED). WebSockets are a roadmap item.
- **Model is experimental.** It does not beat the market on held-out Brier. It is shown with its numbers and gets zero weight in rankings.
- **Polymarket-only model.** No estimate for Kalshi/Manifold markets.
- **News matching is lexical.** Paraphrases without shared entities are missed; generic entities can produce weak links (shown with scores and reasons).
- **Direction cues are keyword heuristics**, never a market direction.
- **Cross-market checks are candidates.** Exhaustiveness of outcome lists and resolution-rule equivalence are not verified automatically.
- **Catalysts** cover FOMC decisions and market close times only; CPI/jobs release calendars (BLS) refuse automated access from this environment.
- **Kalshi fees** use the published general formula; some series differ. Polymarket fees assumed zero unless supplied.
- **Analyst LLM mode** requires `ANTHROPIC_API_KEY`; not exercised end-to-end in this session (no key available). Extractive mode is the default and is tested.
- **Website** describes the terminal and shows a dated screenshot; there is no hosted terminal yet (`API_ORIGIN` empty), so the public site's live tape remains labelled SAMPLE.

## Data
- Manifold is play money; labelled and excluded from sizing and cross-venue tools.
- Venue "24h change" comes from venue-reported previous prices (Kalshi `previous_price`, Polymarket `oneDayPriceChange`), not our own measurement.
- Resolv's own snapshots begin when the server starts; there is no long-run price archive yet.
- Historical dataset: Polymarket only, ≥ $25k volume, markets still listed by the API (survivorship), 12-hour price resolution.

## Engineering
- In-memory catalog (~59k objects) + SQLite: fine for one process, not horizontally scalable as-is.
- Rate limiting is per process and in memory.
- No coverage tool configured; no load test performed.
- Website and terminal are separate codebases with separate styles by design (marketing vs product).

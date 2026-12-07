# News intelligence

Pipeline (`server/resolv/news/`): **fetch → parse → normalize → dedup → tag → cluster → link → serve.**

1. **Fetch** 17 feeds concurrently (+ one rotating GDELT query) every 180 s through the paced, allowlisted HTTP client. Per-feed health is tracked and shown in the terminal.
2. **Parse safely** (`parse.py`): reject any document with `<!DOCTYPE`/`<!ENTITY` (XXE / entity expansion), 4 MB cap, HTML stripped to text, control characters removed, lengths capped, only absolute http(s) links, tracking parameters removed, RFC-822/ISO dates → UTC epoch.
3. **Normalize & dedup**: id = SHA-1 of canonical URL (an identifier, not a security hash); syndicated duplicates removed by normalized-headline key; 72-hour window, ≤ 1,500 items, persisted so restarts show cached news immediately.
4. **Tag** (`nlp.py`): gazetteer of ~60 canonical entities with aliases (Fed/FOMC/Powell, CPI, payrolls, tariffs, parties, Congress, countries and leaders, crypto assets, AI companies, leagues…), case-sensitive handling of short acronyms, plus capitalised spans from sentence-case text only (Title Case headlines would produce noise). Topics follow the market category taxonomy.
5. **Cluster into events** (`match.py::cluster`): TF-IDF cosine ≥ 0.25 within 48 h and a shared entity (or cosine ≥ 0.5); union-find. Importance = 0.35·sources + 0.2·articles + 0.25·recency (12 h half-life) + 0.2·linked-market volume, +0.1 if an official source is in the cluster.
6. **Link to markets** (`match.py::Matcher`): one TF-IDF (1–2 grams, sublinear) fitted on all market texts per relink; score = clip(0.55·cos′ + 0.35·entity + 0.10·category) × time factor, where entity = 1 − 0.5^w (specific entities weight 1, generic 0.4). Requires a shared entity or cosine ≥ 0.25; markets closed before publication are excluded; ≤ 2 outcomes per event per article; minimum score 0.28. Every link carries human-readable reasons.
7. **Observed move**: price at/just before publication vs latest, labelled *"observed change since publication, not attributed"*.
8. **Direction cues**: keyword heuristic (`cue_positive`/`cue_negative`/`unclear`) with the cue words and an explicit "heuristic" label. Whether a cue favours YES depends on how the question is worded, so it is never converted into a market direction.

Measured on 2026-12-07 with live data: 334 articles from 16 live feeds, 279 linked to at least one market; refresh ≈ 12 s (network-bound); relink over ~59k markets runs in a worker thread.

## Limitations
- Lexical matching misses paraphrase without shared entities; embeddings would improve recall (roadmap).
- Gazetteer coverage is curated, not exhaustive; single-word names are only found via the gazetteer.
- Feeds give headlines/summaries only; no full-text understanding.
- Correlation is not causation: the terminal never states that an article moved a price.

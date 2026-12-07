# Research: can a model beat the market price?

Reproducible pipeline. Raw downloads go to `data/raw/`, processed data to `data/processed/` (both gitignored); reports to `research/reports/` (committed); the shipped artifact to `server/resolv/forecast/artifacts/model.json`.

```bash
python research/acquire_polymarket.py all   # list closed markets, select sample, download histories (~15 min, resumable)
python research/build_dataset.py            # point-in-time rows -> data/processed/polymarket_rows.csv
python research/evaluate.py                 # splits, models, walk-forward, bootstrap CIs -> reports/evaluation.json + artifact
python research/backtest.py                 # test-period backtest with cost sensitivity -> reports/backtest.json
```

- `acquire_polymarket.py`: paced (≥ 0.12 s/request), cached per request, seeded sampling (`--seed 20261207`, `--per-month 150`, `--per-event 6`, `--min-volume 25000`). The 2026-12-07 run made 5,532 requests with 0 errors.
- `rcommon.py`: paths, paced HTTP client, logging.
- All random steps are seeded; re-running on the same raw data reproduces the reports exactly.

Results and caveats: `docs/MODEL_EVALUATION.md`. Data provenance: `docs/DATA_SOURCES.md`.

# Contributing

1. `pip install -r server/requirements.txt`; run `scripts/run.sh`.
2. Keep tests green: `cd server && RESOLV_OFFLINE=1 python -m pytest tests -q`. Add a test with every fix.
3. Follow `CLAUDE.md` (architecture and honesty rules). In particular: all outbound HTTP via `resolv/http.py`; terminal DOM via `h()` only; no fabricated or unlabelled example data; cross-market output is never "risk-free".
4. Research changes: re-run `research/evaluate.py` and `backtest.py`, commit the reports, and update the dated figures on the website and in `docs/MODEL_EVALUATION.md`.
5. Small, focused commits; describe user-visible changes.

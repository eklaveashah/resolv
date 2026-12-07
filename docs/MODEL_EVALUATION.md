# Model evaluation and model card

_Generated from `research/reports/evaluation.json` and `research/reports/backtest.json` (run 2026-12-07). Reproduce with the commands in `research/README.md`._

## Verdict

**No model beats the contemporaneous market price on held-out data.** The shipped model (`logit-full-v1`) is labelled **experimental** in the terminal, gets zero weight in opportunity ranking, and is shown with its validation numbers wherever it appears.

## Data

| Item | Value |
|---|---|
| Source | Polymarket: gamma-api closed markets + CLOB `prices-history` (12-hour fidelity) |
| Markets listed (closed, end-month Jan 2024 – Dec 2026) | 53,015 |
| Eligible (binary, resolved exactly 0/1, UMA status resolved, ≥ $25k volume, live ≥ 2 days) | 49,594 |
| Sampled (≤ 150 per end-month, ≤ 6 per event, seeded random after event cap) | 4,972 |
| Markets with ≥ 1 usable forecast row | 4,629 (3,993 events) |
| Forecast rows (market × horizon 1/3/7/30 days before close) | 13,370 (4,588 / 4,114 / 3,157 / 1,511) |
| Close-time range | 2023-10-25 → 2026-12-04 |
| YES base rate | 32.1 % |
| Category mix (markets) | Sports 1,811 · Politics 1,152 · Crypto 687 · Culture 236 · Economics 199 · Geopolitics 186 · Finance 156 · Tech & AI 140 · other 62 |

Rows were dropped when the market was younger than one day at the prediction time (5,880 across horizons), had < 3 history points (118 markets), or the last price observation was > 72 h stale (130). Exact counts are in `data/processed/dataset_summary.json`.

### Leakage controls
- Prediction time `t = close − h`, where `close` is the actual close (`closedTime`), so early-resolving markets are scored before resolution information.
- Features read only price observations at or before `t` (unit-tested with "poison" future points).
- Lifetime volume is **excluded**: the API reports it as of resolution.
- Time-to-scheduled-end uses the listed `endDate` (known ex ante).
- Splits are by **event**, ordered by the event's latest close: outcomes of one event never straddle splits.

### Known biases
- **Survivorship / listing bias:** only markets still returned by the API, with ≥ $25k volume; thin markets behave differently.
- **Venue:** Polymarket only. The model is not applied to Kalshi or Manifold.
- **Price ≠ executable:** history prices are last/mid prints, not guaranteed fills.
- **Event-level split overlap:** because a val/test event may contain a market that closed earlier than some training markets, split close ranges overlap slightly (train ends 2025-11-03; val starts 2025-08-23). No event appears in two splits.

## Protocol
- Train 60 % / validation 20 % / test 20 % of events by time (7,793 / 2,649 / 2,928 rows; 2,395 / 799 / 799 events).
- All model and hyperparameter selection, and isotonic calibration, on validation only. Test scored once.
- Walk-forward: 4 expanding-window folds over train+validation.
- Uncertainty: paired bootstrap over events (2,000 resamples) of mean Brier(model) − Brier(market).
- Pass mark: 95 % CI upper bound < 0.

## Models compared

| Model | Description |
|---|---|
| market | price at `t` (baseline) |
| logit_recal | logistic on logit(p), logit(p)·log h, log h — tests favourite–longshot bias |
| logit_full | + 1d/7d momentum, 7-day volatility of 12h changes, log age, signed log time to scheduled end, category dummies and category × logit(p) (C chosen on validation) |
| gbm_isotonic | HistGradientBoosting on the same raw features, isotonic calibration on validation |

## Results

Validation Brier: market 0.13886 · recal 0.13780 · full 0.13680 · **GBM 0.13362 (selected)**.

Held-out test (n = 2,928):

| Model | Brier | Log loss | ECE | Δ Brier vs market | 95 % CI |
|---|---|---|---|---|---|
| market | 0.15050 | 0.4417 | 0.0328 | — | — |
| logit_recal | 0.15027 | 0.4427 | 0.0235 | −0.00023 | [−0.00187, +0.00143] |
| logit_full (shipped) | 0.14937 | 0.4429 | 0.0318 | −0.00113 | [−0.00356, +0.00127] |
| gbm_isotonic | 0.15164 | 0.4459 | 0.0239 | +0.00114 | [−0.00255, +0.00477] |

The validation winner (GBM) was the worst on test: a clear overfitting signal and the reason the test set is touched once. Walk-forward Brier (market / recal / full / GBM): fold 0 0.1042/0.1037/0.1034/0.1100; fold 1 0.1235/0.1229/0.1240/0.1203; fold 2 0.1217/0.1202/0.1187/0.1253; fold 3 0.1588/0.1576/0.1570/0.1590. The logistic models are at or slightly below the market in 7 of 8 fold comparisons — consistent but small.

### Shipped model by segment (test Brier, model vs market)
- Horizon: 1d 0.1447/0.1454 (n 868) · 3d 0.1530/0.1551 (846) · 7d 0.1596/0.1610 (798) · 30d 0.1319/0.1316 (416)
- Category: Politics 0.0614/0.0637 (780) · Sports 0.2186/0.2182 (1,395) · Geopolitics 0.1700/0.1728 (264) · Finance 0.0975/0.1001 (201) · Economics 0.0617/0.0621 (101)
- Price bucket: 0–10 % 0.0236/0.0235 · 10–30 % 0.1863/0.1892 · 30–70 % 0.2430/0.2460 · 70–90 % 0.2066/0.2019 · 90–100 % 0.0623/0.0595

No segment result is significant on its own; these are descriptive.

## Backtest (test period only, simulated)

Assumptions: one decision per market 3 days before close; entry at price ± half-spread; no fees; ¼-Kelly capped at 2 % of a fixed $10,000 bankroll; no compounding; no slippage beyond the spread; settles at actual close.

| Strategy | Half-spread | Positions | ROI on staked | 95 % CI (event bootstrap) | Max drawdown |
|---|---|---|---|---|---|
| logit_full | 0¢ | 476 | +17.2 % | [+5.9 %, +28.9 %] | −$3,710 |
| logit_full | 1¢ | 403 | +14.9 % | [+3.3 %, +27.4 %] | −$2,935 |
| logit_full | 2¢ | 323 | +13.2 % | [+1.3 %, +26.1 %] | −$2,692 |
| logit_full | 4¢ | 167 | +12.8 % | [−2.7 %, +28.2 %] | −$2,220 |
| logit_recal | 0¢ / 1¢ / 2¢ | 483 / 402 / 327 | +10.4 % / +4.8 % / +3.6 % | [+0.6, +20.9] / [−4.7, +14.2] / [−6.4, +13.6] | — |
| fade longshots (< 15 %) | 0–4¢ | 283 | +0.6 % … −1.1 % | all include 0 | — |

**Interpretation.** The logistic model's simulated ROI interval excludes zero at 0–2¢ half-spread but not at 4¢, while its Brier improvement is not significant. Eight strategy/cost combinations were evaluated on one test period, without fees or depth constraints; with multiple comparisons, a single period and optimistic execution, this is a **hypothesis to confirm by forward paper-trading**, not evidence of a tradeable edge. Simulated historical results are not a guarantee of future results.

## Inference (terminal)
- `server/resolv/forecast/model.py` rebuilds the exact training features from live venue history (resampled to 12 h for volatility) — parity is unit-tested.
- Output: model probability, market probability, divergence, a 90 % parameter-uncertainty band from 200 event-bootstrap refits (not outcome uncertainty), inputs, top log-odds contributions, version, validation numbers, limitations.
- Polymarket only; horizon clipped to the trained 1–30 day range (flagged in limitations).

## Next steps
1. Forward paper ledger: log every live estimate and score it at resolution (the only clean test of the backtest hypothesis).
2. Kalshi settled markets + candlesticks as a second venue (endpoints verified to work).
3. Point-in-time liquidity/spread features (need order-book history, not available retrospectively).
4. News features: requires timestamped archives aligned to market history.

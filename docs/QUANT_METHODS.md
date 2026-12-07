# Quantitative methods

All functions live in `server/resolv/quant/` and are pure (no I/O). Tests: `server/tests/test_quant_*.py`.

## Implied probability
`prob` = bid/ask midpoint if the spread ≤ 10¢; otherwise the last trade only if it lies inside the current quote; otherwise the midpoint; one-sided books use the last trade. (Fixes a real defect found on 2026-12-07: a Kalshi CPI leg displayed 97 % from a stale trade while quoted 18–28 %.)

## Kelly sizing (`kelly.py`)
Buying YES costs the ask; buying NO costs `1 − bid`. With cost per contract `c = entry + fee` and net win `w = (1 − entry)(1 − fee_on_winnings) − fee`, net odds `b = w / c`, break-even `1/(1+b)`, and `f* = p_win − (1 − p_win)/b`. Without fees this is `(p − q)/(1 − q)` for YES and `(q − p)/q` for NO. Recommendation = `min(fraction·f*, max_fraction)`, exactly 0 when the edge after costs ≤ 0. Also: simultaneous Kelly for mutually exclusive outcomes and a projected-gradient optimizer for correlated positions.

**Fees.** Kalshi: `ceil_to_cent(0.07 · C · P · (1 − P))` per order, the published general taker formula — an approximation; some series differ, so verify against Kalshi's current schedule. Polymarket: assumed 0 unless supplied (most markets had no taker fee historically; verify). The UI always shows the fee source.

## Monte Carlo (`montecarlo.py`)
Outcomes `YES_i = Z_i < Φ⁻¹(p_i)` with `Z ~ N(0, R)` (Gaussian copula): marginals exact, `R` controls dependence of latent drivers. Correlation matrices are symmetrized and repaired to PSD by eigenvalue clipping when needed. Reports mean (checked against analytic EV), std, percentiles, VaR95/CVaR95, P(loss), histogram; max loss/gain are exact bounds, not simulated.

## Portfolio risk (`risk.py`)
Position metrics (contracts, P&L if YES/NO, EV under market and user probability, mark-to-market at exit-side quotes). Correlation **assumptions** (returned with results): same event & exclusive → exact exclusive-event correlation `−√(p1p2/((1−p1)(1−p2)))`; same event otherwise +0.5; same category +0.1; else 0. Sensitivity of EV to uniform ±5–20 pt shifts; scenario P&L.

## Cross-market consistency (`consistency.py`)
- **Exclusive outcome groups** (venue-flagged): *sell-all* candidate if Σ bids > 1 + 1¢ (valid with exclusivity alone); *buy-all* candidate only if Σ mids ≥ 0.95 (the list looks exhaustive) and Σ asks < 1 − 1¢.
- **Threshold ladders:** legs of one question template (title with numbers masked) with a parsed threshold (units incl. %, k/m/b/t, million/billion/trillion, negative values; dates stripped; ↑/↓, HIGH/LOW markers). `P(above X)` must be non-increasing in X. Only legs with two-sided quotes; "reach/hit" touch markets without explicit direction are excluded (path-dependent in both directions).
- **Cross-venue:** candidate pairs from shared rare tokens; Jaccard ≥ 0.7 over normalized tokens; numbers must match; the token difference may contain only filler words (any qualifier such as *exactly/at least/win/run/nominated* or a different name rejects the pair); close dates within 400 days (difference reported). `gap_after_spread = bid_rich − ask_cheap`; gaps > 25 pts are labelled `probable_mismatch`.

Classifications never include "risk-free": `consistent`, `inconsistent_but_not_tradeable`, `inconsistent_after_costs_candidate`, `probable_mismatch`, each with caveats (rules equivalence, size at top of book, settlement timing, fees).

## Opportunity score (`opportunity.py`)
`score = 100 · E · L · T · F · W` — E: net edge after half-spread and fee, scaled to 10 pts; L: log10(1 + 24h volume)/6; T: 1 for 1–90 days, decaying to 0.3 at 1 year, 0.2 under one hour; F: freshness; W: reliability (0 for a model that has not beaten its baseline, 0.6 for unverified cross-venue references). Labels: Watch / Divergence / Cross-venue gap — never "profitable".

"""Cross-market intelligence: logical-consistency checks and cross-venue matching.

Nothing here is ever labelled "risk-free arbitrage". Candidates always carry
caveats; resolution-rule equivalence must be verified by a human.
"""
from __future__ import annotations

import re
from collections import defaultdict
from typing import Iterable

from ..schema import Market

BASE_CAVEATS = [
    "Verify that resolution criteria, sources and edge cases are equivalent.",
    "Top-of-book size may be small; larger orders move the price.",
    "Settlement timing locks up capital; fees and withdrawal costs vary by venue.",
]

# ---------------------------------------------------------------------------------------
# Mutually exclusive groups
# ---------------------------------------------------------------------------------------


def exclusive_group_check(markets: list[Market], fee_per_leg: float = 0.0) -> dict | None:
    """Sum checks for an event whose outcomes the venue flags as mutually exclusive."""
    legs = [m for m in markets if m.prob is not None]
    if len(legs) < 2:
        return None
    mids = sum(m.prob for m in legs)
    asks = [m.ask for m in legs]
    bids = [m.bid for m in legs]
    have_asks = all(a is not None for a in asks)
    have_bids = all(b is not None for b in bids)
    sum_ask = sum(asks) if have_asks else None
    sum_bid = sum(bids) if have_bids else None
    cost = fee_per_leg * len(legs)
    cls = "consistent"
    detail = None
    # Selling every YES (buying every NO) only needs mutual exclusivity: at most one leg pays.
    # Buying every YES additionally needs the listed outcomes to be exhaustive. Venues often list
    # only some outcomes, so a buy-all gap is only reported when midpoints already sum to ~1.
    looks_exhaustive = mids >= 0.95
    MIN_EDGE = 0.01  # below 1c per $1 the gap is inside rounding, fees and size limits
    if have_bids and sum_bid - cost > 1 + MIN_EDGE:
        cls, detail = "inconsistent_after_costs_candidate", f"selling every YES raises {sum_bid - cost:.3f} > 1.00 maximum liability"
    elif looks_exhaustive and have_asks and sum_ask + cost < 1 - MIN_EDGE:
        cls, detail = "inconsistent_after_costs_candidate", f"buying every YES costs {sum_ask + cost:.3f} < 1.00 payout (if the list is exhaustive)"
    elif mids > 1.05:
        cls, detail = "inconsistent_but_not_tradeable", f"midpoints sum to {mids:.3f} (> 1); spreads absorb the gap"
    elif looks_exhaustive and mids < 0.95:
        cls, detail = "inconsistent_but_not_tradeable", f"midpoints sum to {mids:.3f} (< 1); spreads absorb the gap"
    caveats = list(BASE_CAVEATS)
    caveats.append("Outcome list must be exhaustive for the buy-all check; the venue flag is taken at face value.")
    return {"type": "exclusive_group", "event_id": legs[0].event_id, "event_title": legs[0].event_title,
            "venue": legs[0].venue, "n_legs": len(legs), "sum_mid": round(mids, 4),
            "sum_ask": round(sum_ask, 4) if sum_ask is not None else None,
            "sum_bid": round(sum_bid, 4) if sum_bid is not None else None,
            "classification": cls, "detail": detail, "caveats": caveats,
            "market_ids": [m.id for m in legs]}


# ---------------------------------------------------------------------------------------
# Threshold ladders
# ---------------------------------------------------------------------------------------
_ABOVE = re.compile(r"\b(above|over|more than|at least|greater than|exceed|exceeds|higher than|or more|or higher)\b|>=?|\+$")
_BELOW = re.compile(r"\b(below|under|less than|at most|lower than|or less|or lower|fewer than)\b|<=?")
_NUM = re.compile(r"(?<![\w.])([-−])?\$?\s?([-−])?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(thousand|million|billion|trillion|k|m|bn|b|t|%|bps)?\b", re.I)


_DATE = re.compile(r"\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(st|nd|rd|th)?\b,?", re.I)


def _direction(t: str) -> str | None:
    if "↓" in t or "(low)" in t:
        return "below"
    if "↑" in t or "(high)" in t:
        return "above"
    return "above" if _ABOVE.search(t) else ("below" if _BELOW.search(t) else None)


def threshold_of(m: Market) -> tuple[str, float] | None:
    """Threshold for a ladder leg: the outcome label's number, direction from label or title."""
    if m.outcome:
        th = parse_threshold(m.outcome)
        if th:
            return th
        d = _direction(_DATE.sub(" ", m.title.lower()))
        if d:
            th = parse_threshold(f"{d} {m.outcome}")
            if th:
                return th
    return parse_threshold(m.title)


def parse_threshold(text: str) -> tuple[str, float] | None:
    """Return (direction, value) for texts like 'above $120,000', 'at least 4.25%', '120k or more'."""
    t = _DATE.sub(" ", text.lower())
    d = _direction(t)
    if d is None:
        return None
    nums = []
    for mm in _NUM.finditer(t):
        neg = bool(mm.group(1) or mm.group(2))
        raw, suf = mm.group(3).replace(",", ""), (mm.group(4) or "").lower()
        try:
            v = float(raw)
        except ValueError:
            continue
        v *= {"k": 1e3, "thousand": 1e3, "m": 1e6, "million": 1e6, "b": 1e9, "bn": 1e9, "billion": 1e9,
              "t": 1e12, "trillion": 1e12}.get(suf, 1.0)
        if 1900 <= v <= 2100 and not suf and "." not in raw:
            continue  # likely a year
        nums.append(-v if neg else v)
    if len(nums) != 1:
        return None
    return d, nums[0]


_TEMPLATE_NUM = re.compile(r"[-−]?\$?\d[\d,.]*\s*(thousand|million|billion|trillion|k|m|bn|b|t|%|bps)?", re.I)


def question_template(m: Market) -> str:
    """The question with its numbers masked: legs of one ladder share it, different subjects
    (e.g. two players' receptions ladders inside one game event) do not."""
    return _TEMPLATE_NUM.sub("#", _DATE.sub(" ", m.title.lower())).strip()


def ladder_check(markets: list[Market], tolerance: float = 0.02) -> list[dict]:
    """P(above X) must be non-increasing in X (P(below X) non-decreasing)."""
    by_dir: dict[tuple[str, str], list[tuple[float, Market]]] = defaultdict(list)
    for m in markets:
        # Only legs with a live two-sided quote: illiquid legs carry stale last trades.
        if m.prob is None or m.prob_source != "mid" or m.bid is None or m.ask is None:
            continue
        th = threshold_of(m)
        if th:
            # Same question template = same title once numbers and outcome text are masked,
            # so different players / subjects inside one event are never compared.
            tmpl = question_template(m)
            by_dir[(tmpl, th[0])].append((th[1], m))
    out = []
    for (tmpl, d), rows in by_dir.items():
        if len(rows) < 3:
            continue
        rows.sort(key=lambda r: r[0])
        for (x1, a), (x2, b) in zip(rows, rows[1:]):
            if x1 == x2:
                continue
            viol = (b.prob - a.prob) if d == "above" else (a.prob - b.prob)
            if viol > tolerance:
                out.append({
                    "type": "ladder", "event_id": a.event_id, "event_title": a.event_title, "venue": a.venue,
                    "direction": d, "lower": {"id": a.id, "threshold": x1, "prob": a.prob, "title": a.title},
                    "higher": {"id": b.id, "threshold": x2, "prob": b.prob, "title": b.title},
                    "violation": round(viol, 4),
                    "classification": "inconsistent_after_costs_candidate" if (
                        a.ask is not None and b.bid is not None and
                        ((d == "above" and b.bid - a.ask > 0) or (d == "below" and a.bid is not None and b.ask is not None and a.bid - b.ask > 0)))
                    else "inconsistent_but_not_tradeable",
                    "caveats": BASE_CAVEATS + ["Threshold parsed from the title; check the exact strike definitions."],
                    "market_ids": [a.id, b.id],
                })
    return out


# ---------------------------------------------------------------------------------------
# Cross-venue matching
# ---------------------------------------------------------------------------------------
_STOP = {"will", "win", "u", "s", "us", "the", "a", "an", "of", "in", "on", "by", "to", "be", "before", "after", "for", "and", "or",
         "at", "is", "than", "who", "what", "which", "next", "yes", "no", "does", "do", "with", "end"}


def _norm_tokens(s: str) -> set[str]:
    s = s.lower().replace("’", "'")
    toks = re.findall(r"[a-z]+|\d+(?:\.\d+)?", s)
    return {t for t in toks if t not in _STOP and (len(t) > 2 or t.isdigit())}


def _nums(s: str) -> set[str]:
    return set(re.findall(r"\d+(?:\.\d+)?", s.replace(",", "")))


# Words that change what a question asks. If one title has one of these and the other doesn't,
# the questions are not equivalent ("exactly 1 seat" vs "at least 1 seat", "win" vs "run").
QUALIFIERS = {"exactly", "least", "most", "less", "more", "fewer", "above", "below", "under", "over", "between",
              "win", "wins", "run", "runs", "nominated", "nomination", "nominee", "finalist", "selected", "announce",
              "announces", "resign", "leave", "out", "lose", "loses", "first", "second", "third", "top", "only",
              "not", "never", "before", "after", "uk", "usa", "american", "british", "canada", "canadian", "senate",
              "house", "governor", "mayor", "primary", "general", "popular", "electoral", "seat", "seats", "vote",
              "votes", "percent", "net", "worth", "price", "market", "cap", "high", "low", "close", "open", "golden",
              "globe", "oscar", "emmy", "grammy", "heisman", "coach", "mvp", "rookie", "republican", "democratic",
              "gop", "president", "presidential", "vice", "speaker", "leader", "chair", "ceo", "pm", "minister"}


# Tokens two equivalent questions may differ by. Anything else in the symmetric difference
# (a name, a verb, a qualifier) means the questions may differ, so the pair is rejected.
FILLER = {"official", "officially", "ever", "any", "new", "regular", "season", "league", "game", "match", "contest",
          "race", "election", "held", "happen", "occur", "take", "place", "price", "reach", "hit", "end", "year",
          "dec", "december", "jan", "january", "nhl", "nba", "nfl", "mlb", "ufc", "fight"}


def _qualifiers_agree(ta: set[str], tb: set[str]) -> bool:
    diff = ta ^ tb
    return not (diff & QUALIFIERS) and diff <= FILLER and len(diff) <= 3


def match_cross_venue(a: Iterable[Market], b: Iterable[Market], min_sim: float = 0.7,
                      close_tol_days: float = 400.0, limit: int = 100) -> list[dict]:
    """Candidate equivalent questions across venues.

    Candidates come from shared *rare* tokens (names, tickers); similarity is the
    Jaccard index over all normalized tokens; numbers in the two titles must match
    exactly. Venues often set different expiry dates for the same question, so the
    close-date tolerance is wide and any difference is reported as a caveat.
    """
    a = [m for m in a if m.prob is not None and m.currency == "USD"]
    b = [m for m in b if m.prob is not None and m.currency == "USD"]
    index: dict[str, list[int]] = defaultdict(list)
    btoks = []
    for j, m in enumerate(b):
        tk = _norm_tokens(f"{m.title} {m.outcome or ''}")
        btoks.append(tk)
        for t in tk:
            index[t].append(j)
    out = []
    for m in a:
        ta = _norm_tokens(f"{m.title} {m.outcome or ''}")
        if len(ta) < 3:
            continue
        cand: set[int] = set()
        for t in ta:
            post = index.get(t, ())
            if 0 < len(post) <= 60:
                cand.update(post)
        best = None
        na = _nums(m.title + " " + (m.outcome or ""))
        for j in cand:
            tb = btoks[j]
            sim = len(ta & tb) / len(ta | tb)
            if sim < min_sim:
                continue
            o = b[j]
            if na != _nums(o.title + " " + (o.outcome or "")):
                continue
            if not _qualifiers_agree(ta, tb):
                continue
            if m.close_time and o.close_time and abs(m.close_time - o.close_time) > close_tol_days * 86400:
                continue
            if best is None or sim > best[0]:
                best = (sim, o)
        if best:
            sim, o = best
            cheap, rich = (m, o) if m.prob <= o.prob else (o, m)
            gap_after = None
            if cheap.ask is not None and rich.bid is not None:
                gap_after = round(rich.bid - cheap.ask, 4)  # buy YES cheap @ask, buy NO rich @ (1-bid)
            caveats = BASE_CAVEATS + ["Unverified match: titles are near-identical, but resolution sources, dates and edge cases may differ.",
                                      "Fees (e.g. Kalshi's per-contract fee) are not deducted from gap_after_spread."]
            if m.close_time and o.close_time and abs(m.close_time - o.close_time) > 2 * 86400:
                caveats.append(f"Close dates differ by {abs(m.close_time - o.close_time) / 86400:.0f} days: capital is locked until the later one.")
            gap = abs(m.prob - o.prob)
            if gap > 0.25:
                cls = "probable_mismatch"
                caveats.insert(0, "A gap this large between liquid venues usually means the questions differ; treat as unverified.")
            elif gap_after is not None and gap_after > 0.02:
                cls = "inconsistent_after_costs_candidate"
            elif gap < 0.03:
                cls = "consistent"
            else:
                cls = "inconsistent_but_not_tradeable"
            out.append({
                "type": "cross_venue", "similarity": round(sim, 3),
                "a": {"id": m.id, "venue": m.venue, "title": m.title, "prob": m.prob, "bid": m.bid, "ask": m.ask, "close_time": m.close_time},
                "b": {"id": o.id, "venue": o.venue, "title": o.title, "prob": o.prob, "bid": o.bid, "ask": o.ask, "close_time": o.close_time},
                "price_gap": round(abs(m.prob - o.prob), 4), "gap_after_spread": gap_after,
                "classification": cls,
                "caveats": caveats,
                "market_ids": [m.id, o.id],
            })
    rank = {"inconsistent_after_costs_candidate": 0, "inconsistent_but_not_tradeable": 1, "consistent": 2, "probable_mismatch": 3}
    out.sort(key=lambda r: (rank[r["classification"]], -r["price_gap"]))
    return out[:limit]


def scan(markets: list[Market]) -> dict:
    by_event: dict[str, list[Market]] = defaultdict(list)
    for m in markets:
        if m.event_id:
            by_event[m.event_id].append(m)
    groups, ladders = [], []
    for ev, ms in by_event.items():
        if len(ms) < 2:
            continue
        if any(m.mutually_exclusive_group for m in ms):
            g = exclusive_group_check(ms)
            if g and g["classification"] != "consistent":
                groups.append(g)
        else:
            ladders.extend(ladder_check(ms))
    poly = [m for m in markets if m.venue == "polymarket"]
    kal = [m for m in markets if m.venue == "kalshi"]
    cross = match_cross_venue(poly, kal)
    groups.sort(key=lambda g: (g["classification"] != "inconsistent_after_costs_candidate", -abs(g["sum_mid"] - 1)))
    ladders.sort(key=lambda r: -r["violation"])
    return {"exclusive_groups": groups[:100], "ladders": ladders[:100], "cross_venue": cross}

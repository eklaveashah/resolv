"""Evidence graph: the live board as nodes and edges.

Nothing here is modelled. Contracts carry venue prices; headline→contract edges are
relevance links (score + reasons, zero weight); names are dictionary entities shared by
a headline and a contract; cross-venue edges are unverified near-identical questions.

Event families are analysed from venue quotes only:
* ladder — thresholds on one number. A monotone (isotonic) curve is fitted to the
  midpoints; the implied median and 10/25/75/90 % points are read off that curve.
  Ordering check: "crossed" if a harder contract's bid is above an easier one's ask
  (the book itself contradicts the ordering), "soft" if only displayed prices disagree.
* set — named outcomes; with the venue's mutually-exclusive flag, sums of mids/bids/asks.
"""
from __future__ import annotations

import re
import time
from collections import defaultdict

import numpy as np
from sklearn.isotonic import IsotonicRegression

from .news import nlp
from .news.match import market_text
from .quant.consistency import question_template, threshold_of
from .schema import Market

MAX_HEADLINES = 90
MAX_CONTRACTS = 320
ANCHORS = 36            # most active real-money markets always on the board
MAX_PAIRS = 14          # cross-venue pairs reserved on the board
MAX_LADDER_FAMILIES = 8 # ladder families with ordering problems reserved on the board
MAX_EVENT_MEMBERS = 16


def _quantile_x(xs: np.ndarray, ys: np.ndarray, level: float, direction: str) -> dict:
    """x where the fitted P(above x) (or P(below x)) curve crosses `level`."""
    # Convert to the CDF F(x) = P(X <= x): above → 1 - P(above), below → P(below).
    F = 1 - ys if direction == "above" else ys
    if F[0] >= level:
        return {"value": None, "bound": "below", "x": float(xs[0])}
    if F[-1] < level:
        return {"value": None, "bound": "above", "x": float(xs[-1])}
    hits = np.where(np.isclose(F, level, atol=1e-9))[0]
    if len(hits) > 1:
        return {"value": None, "span": [float(xs[hits[0]]), float(xs[hits[-1]])]}
    i = int(np.argmax(F >= level))
    x0, x1, f0, f1 = xs[i - 1], xs[i], F[i - 1], F[i]
    v = x0 + (level - f0) * (x1 - x0) / (f1 - f0) if f1 != f0 else x1
    return {"value": float(v)}


def analyse_family(members: list[Market]) -> dict:
    """One venue event may hold several ladders (e.g. a game with a receptions ladder per
    player). Legs are grouped by question template; each template with >= 3 parsed strikes
    is analysed as its own ladder."""
    groups: dict[tuple[str, str], list[tuple[Market, tuple]]] = defaultdict(list)
    for m in members:
        th = threshold_of(m)
        if th and m.prob is not None:
            groups[(question_template(m), th[0])].append((m, th))
    ladders = [(k, v) for k, v in groups.items() if len(v) >= 3]
    covered = sum(len(v) for _, v in ladders)
    if ladders and covered >= 0.6 * len(members):
        subs = []
        for (tmpl, d), legs in sorted(ladders, key=lambda kv: -len(kv[1])):
            sub = _ladder(legs, d)
            # Display form of the question: the first leg's title with its strike shown as X.
            sub["template"] = re.sub(r"[-−]?\$?\d[\d,]*(?:\.\d+)?", "X", legs[0][0].title, count=1)
            subs.append(sub)
        if len(subs) == 1:
            return subs[0]
        return {"type": "ladders", "ladders": subs[:12],
                "points": [p for sub in subs[:12] for p in sub["points"]],
                "checks": [c for sub in subs for c in sub["checks"]],
                "status": "crossed" if any(x["status"] == "crossed" for x in subs)
                else ("soft" if any(x["status"] == "soft" for x in subs) else "ordered")}
    return _set_family(members)


def _ladder(parsed: list[tuple[Market, tuple]], d: str) -> dict:
    parsed.sort(key=lambda r: r[1][1])
    xs = np.array([th[1] for _, th in parsed], dtype=float)
    ps = np.array([m.prob for m, _ in parsed], dtype=float)
    # dedupe equal strikes (keep the first)
    keep = np.concatenate([[True], np.diff(xs) > 0])
    xs, ps, parsed = xs[keep], ps[keep], [r for r, k in zip(parsed, keep) if k]
    fit = IsotonicRegression(increasing=(d == "below"), y_min=0, y_max=1).fit_transform(xs, ps)
    q = {f"q{int(l * 100)}": _quantile_x(xs, fit, l, d) for l in (0.1, 0.25, 0.5, 0.75, 0.9)}
    checks = []
    for (a, _), (b, _) in zip(parsed, parsed[1:]):
        easy, hard = (a, b) if d == "above" else (b, a)
        if hard.bid is not None and easy.ask is not None and hard.bid > easy.ask + 1e-9:
            checks.append({"kind": "crossed", "easier": easy.id, "harder": hard.id,
                           "detail": f"harder contract bid {hard.bid:.3f} > easier ask {easy.ask:.3f}"})
        elif hard.prob is not None and easy.prob is not None and hard.prob > easy.prob + 0.01:
            checks.append({"kind": "soft", "easier": easy.id, "harder": hard.id,
                           "detail": f"displayed {hard.prob:.3f} > {easy.prob:.3f}; the spread can explain it"})
    return {"type": "ladder", "direction": d,
            "points": [{"id": m.id, "x": float(x), "prob": m.prob, "bid": m.bid, "ask": m.ask, "fit": float(f)}
                       for (m, _), x, f in zip(parsed, xs, fit)],
            "quantiles": q, "checks": checks,
            "status": "crossed" if any(c["kind"] == "crossed" for c in checks)
            else ("soft" if checks else "ordered")}


def _set_family(members: list[Market]) -> dict:
    probs = [m.prob for m in members if m.prob is not None]
    excl = any(m.mutually_exclusive_group for m in members)
    out = {"type": "set", "exclusive": excl,
           "points": [{"id": m.id, "label": m.outcome or m.title, "prob": m.prob, "bid": m.bid, "ask": m.ask}
                      for m in sorted(members, key=lambda m: -(m.prob or 0))]}
    if excl and probs:
        s_mid = sum(probs)
        asks = [m.ask for m in members]
        bids = [m.bid for m in members]
        out.update({"sum_mid": s_mid, "sum_ask": sum(asks) if all(a is not None for a in asks) else None,
                    "sum_bid": sum(bids) if all(b is not None for b in bids) else None,
                    "note": ("Midpoints sum below 1: the venue may not list every outcome, so a low sum is not a mispricing."
                             if s_mid < 0.95 else None)})
    out["status"] = "n/a"
    return out


def build(markets_all: list[Market], lookup, news, scan: dict) -> dict:
    """Board selection is budgeted so every kind of evidence is represented:
    cross-venue pairs, ladders with ordering problems, the most active markets,
    then news-linked contracts, then the rest of each family on the board."""
    cross_pairs = [c for c in scan.get("cross_venue", []) if c.get("classification") != "probable_mismatch"]
    t0 = time.time()
    headlines = [it for it in news.items(limit=400, linked_only=True)][:MAX_HEADLINES] if news else []
    chosen: dict[str, Market] = {}

    def add(mid: str) -> None:
        if len(chosen) >= MAX_CONTRACTS or mid in chosen:
            return
        m = lookup(mid)
        if m is not None and m.prob is not None:
            chosen[mid] = m

    # 1. cross-venue pairs (largest gaps first)
    for c in sorted(cross_pairs, key=lambda c: -c["price_gap"])[:MAX_PAIRS]:
        add(c["a"]["id"]); add(c["b"]["id"])
    # 2. ladder families with ordering problems (members added in step 5)
    ladder_events = []
    for l in scan.get("ladders", []):
        if l.get("event_id") and l["event_id"] not in ladder_events:
            ladder_events.append(l["event_id"])
        if len(ladder_events) >= MAX_LADDER_FAMILIES:
            break
    for l in scan.get("ladders", []):
        if l.get("event_id") in ladder_events:
            add(l["lower"]["id"]); add(l["higher"]["id"])
    # 3. most active real-money markets
    usd = sorted((m for m in markets_all if m.prob is not None and m.currency == "USD"), key=lambda m: -(m.volume_24h or 0))
    for m in usd[:ANCHORS]:
        add(m.id)
    # 4. news-linked contracts
    for h in headlines:
        for l in h["links"]:
            if len(chosen) >= MAX_CONTRACTS - 40:
                break
            add(l["market_id"])
    # 5. complete each family on the board
    by_event_all: dict[str, list[Market]] = defaultdict(list)
    wanted_events = {m.event_id for m in chosen.values() if m.event_id}
    for m in markets_all:
        if m.event_id in wanted_events and m.prob is not None:
            by_event_all[m.event_id].append(m)
    for ev in sorted(by_event_all, key=lambda e: (e not in ladder_events, -len(by_event_all[e]))):
        for m in sorted(by_event_all[ev], key=lambda m: -(m.volume_24h or 0))[:MAX_EVENT_MEMBERS]:
            add(m.id)
    pair_rows = []
    for c in cross_pairs:
        if c["a"]["id"] in chosen and c["b"]["id"] in chosen:
            pair_rows.append(c)

    nodes, edges = [], []
    topics = set()
    for m in chosen.values():
        topics.add(m.category)
        nodes.append({"id": m.id, "kind": "contract", "label": m.outcome or m.title, "title": m.title, "topic": m.category,
                      "venue": m.venue, "prob": m.prob, "bid": m.bid, "ask": m.ask, "event": m.event_id,
                      "move": (m.prob - m.prev_prob_24h) if m.prev_prob_24h is not None else None,
                      "vol": m.volume_24h, "play": m.currency != "USD", "url": m.url, "fetched_at": m.fetched_at})
    families = {}
    groups: dict[str, list[Market]] = defaultdict(list)
    for m in chosen.values():
        if m.event_id:
            groups[m.event_id].append(m)
    for ev, ms in groups.items():
        if len(ms) < 2:
            continue
        fam = analyse_family(by_event_all.get(ev) or ms)
        families[ev] = fam
        nodes.append({"id": ev, "kind": "event", "label": ms[0].event_title or ev, "topic": ms[0].category,
                      "n": len(ms), "venue": ms[0].venue, "family": fam["type"], "status": fam["status"]})
        for m in ms:
            edges.append({"s": ev, "t": m.id, "kind": "member"})
    hl_ids = set()
    for hlt in headlines:
        links = [l for l in hlt["links"] if l["market_id"] in chosen]
        if not links:
            continue
        hl_ids.add(hlt["id"])
        nodes.append({"id": hlt["id"], "kind": "headline", "label": hlt["title"], "source": hlt["source"],
                      "official": hlt.get("kind") == "official", "url": hlt["url"], "ts": hlt.get("published_at"),
                      "topic": (hlt.get("topics") or ["Other"])[0], "entities": hlt.get("entities", [])})
        for l in links:
            edges.append({"s": hlt["id"], "t": l["market_id"], "kind": "link", "score": l["score"], "reasons": l["reasons"]})
    # Names: dictionary entities shared by a headline and a contract on the board.
    m_ents = {m.id: set(nlp.entities(market_text(m))) & set(nlp.GAZETTEER) for m in chosen.values()}
    h_ents = {n["id"]: set(n["entities"]) & set(nlp.GAZETTEER) for n in nodes if n["kind"] == "headline"}
    shared = set().union(*h_ents.values()) & set().union(*m_ents.values()) if h_ents and m_ents else set()
    for name in sorted(shared):
        nid = f"name:{name}"
        hs = [h for h, es in h_ents.items() if name in es]
        cs = [c for c, es in m_ents.items() if name in es]
        nodes.append({"id": nid, "kind": "name", "label": name, "topic": None, "n_headlines": len(hs), "n_contracts": len(cs)})
        edges += [{"s": nid, "t": h, "kind": "name"} for h in hs[:20]]
        edges += [{"s": nid, "t": c, "kind": "name"} for c in cs[:20]]
    for c in pair_rows:
        edges.append({"s": c["a"]["id"], "t": c["b"]["id"], "kind": "pair", "gap": c["price_gap"],
                      "classification": c["classification"]})
    counts = {"contracts": len(chosen), "events": sum(1 for n in nodes if n["kind"] == "event"),
              "headlines": len(hl_ids), "links": sum(1 for e in edges if e["kind"] == "link"),
              "pairs": len(pair_rows), "crossed": sum(1 for f in families.values() if f["status"] == "crossed"),
              "names": len(shared)}
    return {"nodes": nodes, "edges": edges, "families": families, "topics": sorted(topics), "counts": counts,
            "as_of": time.time(), "build_ms": int((time.time() - t0) * 1000),
            "note": "Board view: venue prices only. Links are relevance (no weight), names are a reading aid, "
                    "cross-venue pairs are unverified."}

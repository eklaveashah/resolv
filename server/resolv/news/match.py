"""News ↔ market relevance.

score = clip( 0.55·cos_tfidf + 0.35·entity + 0.10·category ) · time_factor

* cos_tfidf  cosine similarity of TF-IDF vectors (unigrams+bigrams, sublinear tf)
             between news text and market text (title, event title, outcome)
* entity     1 − 0.5^w where w sums shared canonical entities (specific = 1, generic = 0.4)
* category   1 if the news topics include the market's category
* time       0 if the market closed before the article; 1.1 boost if closing within 30 days

Links require a shared entity (or cos ≥ 0.25 without one), cos ≥ 0.12 unless a specific
entity is shared, and a final score ≥ 0.28.
This is relevance, not causation.
"""
from __future__ import annotations

import time

from sklearn.feature_extraction.text import TfidfVectorizer

from ..schema import Market
from . import nlp

GENERIC = {"Elections", "Donald Trump", "US Congress", "Democrats", "Republicans", "Stock market", "Crypto",
           "Artificial intelligence", "Interest rates", "United Kingdom", "European Union", "China", "Russia"}
MIN_SCORE = 0.28


def market_text(m: Market) -> str:
    parts = [m.title]
    if m.event_title and m.event_title not in m.title:
        parts.append(m.event_title)
    if m.outcome and m.outcome not in m.title:
        parts.append(m.outcome)
    return " ".join(parts)


class Matcher:
    def __init__(self, markets: list[Market]):
        self.markets = [m for m in markets if m.prob is not None]
        texts = [market_text(m) for m in self.markets]
        self.m_ents = [set(nlp.entities(t)) for t in texts]
        self.vec = TfidfVectorizer(stop_words=list(nlp.STOPWORDS), ngram_range=(1, 2), sublinear_tf=True,
                                   min_df=1, max_df=0.2 if len(texts) >= 50 else 1.0, max_features=150_000, token_pattern=r"(?u)\b[a-zA-Z0-9][a-zA-Z0-9]+\b")
        self.M = self.vec.fit_transform(texts) if texts else None
        self.ent_index: dict[str, list[int]] = {}
        for i, es in enumerate(self.m_ents):
            for e in es:
                self.ent_index.setdefault(e, []).append(i)

    def link(self, items: list[dict], k: int = 6) -> dict[str, list[dict]]:
        """items: [{id, title, summary, entities, topics, published_at}] -> {item_id: [link...]}"""
        if self.M is None or not items:
            return {}
        X = self.vec.transform([f"{it['title']} {it['title']} {it.get('summary', '')}" for it in items])
        S = (X @ self.M.T).tocsr()
        now = time.time()
        out: dict[str, list[dict]] = {}
        for r, it in enumerate(items):
            row = S.getrow(r)
            cand = {int(j): float(v) for j, v in zip(row.indices, row.data) if v >= 0.08}
            ents = set(it.get("entities") or [])
            for e in ents:
                if e in GENERIC:
                    continue
                for j in self.ent_index.get(e, [])[:3000]:
                    cand.setdefault(j, 0.0)
            pub = it.get("published_at") or now
            topics = set(it.get("topics") or [])
            scored = []
            for j, cos in cand.items():
                m = self.markets[j]
                shared = ents & self.m_ents[j]
                spec = [e for e in shared if e not in GENERIC]
                if not shared and cos < 0.25:
                    continue  # no shared entity: demand strong textual overlap
                if cos < 0.12 and not spec:
                    continue
                w = len(spec) + 0.4 * (len(shared) - len(spec))
                ent = 1 - 0.5 ** w if w else 0.0
                cat = 1.0 if m.category in topics else 0.0
                s = 0.55 * min(cos / 0.5, 1.0) + 0.35 * ent + 0.10 * cat
                if m.close_time and m.close_time < pub:
                    continue
                if m.close_time and m.close_time - now < 30 * 86400:
                    s *= 1.1
                s = min(s, 1.0)
                if s < MIN_SCORE:
                    continue
                reasons = []
                if shared:
                    reasons.append("shared entities: " + ", ".join(sorted(shared)[:4]))
                if cos >= 0.08:
                    reasons.append(f"text similarity {cos:.2f}")
                if cat:
                    reasons.append(f"category: {m.category}")
                scored.append((s, j, reasons))
            scored.sort(key=lambda x: (-x[0], -(self.markets[x[1]].volume_24h or 0)))
            # Keep at most 2 outcomes per event so one multi-outcome event doesn't crowd the list.
            per_event: dict[str, int] = {}
            links = []
            for s, j, reasons in scored:
                m = self.markets[j]
                ek = m.event_id or m.id
                if per_event.get(ek, 0) >= 2:
                    continue
                per_event[ek] = per_event.get(ek, 0) + 1
                links.append({"market_id": m.id, "score": round(s, 3), "reasons": reasons})
                if len(links) >= k:
                    break
            if links:
                out[it["id"]] = links
        return out


def observed_move(history: list[dict], published_at: float | None, now: float | None = None) -> dict | None:
    """Observed change from the last price at/before publication to the latest price.

    Purely observational: it does not attribute the move to the article.
    """
    if not history or published_at is None:
        return None
    pts = sorted(history, key=lambda x: x["t"])
    before = [p for p in pts if p["t"] <= published_at]
    after = [p for p in pts if p["t"] > published_at]
    if not before or not after:
        return None
    b, a = before[-1], after[-1]
    return {"before": round(b["p"], 4), "after": round(a["p"], 4), "delta": round(a["p"] - b["p"], 4),
            "before_t": b["t"], "after_t": a["t"], "window_s": round(a["t"] - published_at), "n_points": len(after),
            "label": "observed change since publication, not attributed"}


def cluster(items: list[dict], threshold: float = 0.25, window_s: float = 48 * 3600) -> list[list[int]]:
    """Group near-duplicate / same-story articles (TF-IDF cosine on headline+summary within a time window)."""
    if not items:
        return []
    texts = [f"{it['title']} {it.get('summary', '')}" for it in items]
    vec = TfidfVectorizer(stop_words=list(nlp.STOPWORDS), sublinear_tf=True, min_df=1)
    X = vec.fit_transform(texts)
    S = (X @ X.T).tocoo()
    parent = list(range(len(items)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    ts = [it.get("published_at") or 0 for it in items]
    for i, j, v in zip(S.row, S.col, S.data):
        if i < j and v >= threshold and abs(ts[i] - ts[j]) <= window_s:
            ei, ej = set(items[i].get("entities") or []), set(items[j].get("entities") or [])
            if v >= 0.5 or (ei & ej):
                parent[find(i)] = find(j)
    groups: dict[int, list[int]] = {}
    for i in range(len(items)):
        groups.setdefault(find(i), []).append(i)
    return list(groups.values())

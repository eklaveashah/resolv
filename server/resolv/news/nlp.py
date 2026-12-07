"""Lightweight NLP: entities (gazetteer + capitalised spans), topics, near-dup detection,
directional cue hints. No model downloads; deterministic and fast.
"""
from __future__ import annotations

import re
from functools import lru_cache

STOPWORDS = set("""a about above after again against all am an and any are as at be because been before being below
between both but by can could did do does doing down during each few for from further had has have having he her here
hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on once
only or other our ours out over own same she should so some such than that the their theirs them themselves then there
these they this those through to too under until up very was we were what when where which while who whom why will with
would you your yours says said say new also amid over after year years week weeks day days could may might one two first
last us via live update updates latest watch video""".split())

# canonical -> aliases (lowercase). Aliases are matched on word boundaries.
GAZETTEER: dict[str, tuple[str, ...]] = {
    "Federal Reserve": ("federal reserve", "the fed", "fed's", "fomc", "fed chair", "fed governor", "federal open market committee"),
    "Jerome Powell": ("powell", "jerome powell"),
    "Interest rates": ("interest rate", "interest rates", "rate cut", "rate cuts", "rate hike", "rate hikes", "basis points", "bps", "fed funds"),
    "Inflation": ("inflation", "cpi", "consumer price index", "pce", "consumer prices"),
    "Jobs report": ("jobs report", "nonfarm payrolls", "payrolls", "unemployment rate", "jobless claims", "unemployment"),
    "GDP": ("gdp", "gross domestic product", "economic growth"),
    "Recession": ("recession",),
    "Tariffs": ("tariff", "tariffs", "trade war"),
    "Government shutdown": ("government shutdown", "shutdown"),
    "Donald Trump": ("trump", "donald trump", "president trump"),
    "JD Vance": ("vance", "jd vance"),
    "Democrats": ("democrat", "democrats", "democratic party"),
    "Republicans": ("republican", "republicans", "gop"),
    "US Congress": ("congress", "senate", "house of representatives", "speaker of the house", "senator", "congressional"),
    "Supreme Court": ("supreme court", "scotus"),
    "Elections": ("election", "elections", "primary", "midterm", "midterms", "polls", "ballot", "vote", "voters"),
    "Bitcoin": ("bitcoin", "btc"),
    "Ethereum": ("ethereum", "ether", "eth"),
    "Crypto": ("crypto", "cryptocurrency", "stablecoin", "stablecoins", "coinbase", "binance"),
    "SEC": ("sec", "securities and exchange commission"),
    "CFTC": ("cftc", "commodity futures trading commission"),
    "Prediction markets": ("prediction market", "prediction markets", "kalshi", "polymarket"),
    "Ukraine": ("ukraine", "ukrainian", "zelensky", "zelenskyy", "kyiv"),
    "Russia": ("russia", "russian", "putin", "kremlin", "moscow"),
    "Israel": ("israel", "israeli", "netanyahu"),
    "Gaza": ("gaza", "hamas"),
    "Iran": ("iran", "iranian", "tehran"),
    "China": ("china", "chinese", "beijing", "xi jinping"),
    "Taiwan": ("taiwan", "taiwanese"),
    "European Union": ("european union", "eu", "brussels"),
    "United Kingdom": ("uk", "britain", "british", "starmer", "downing street"),
    "NATO": ("nato",),
    "Venezuela": ("venezuela", "maduro"),
    "OpenAI": ("openai", "chatgpt", "sam altman"),
    "Nvidia": ("nvidia",),
    "Apple": ("apple", "iphone"),
    "Google": ("google", "alphabet", "gemini"),
    "Tesla": ("tesla",),
    "Elon Musk": ("musk", "elon musk"),
    "SpaceX": ("spacex", "starship"),
    "Artificial intelligence": ("artificial intelligence", "ai model", "ai models", "a.i."),
    "Oil": ("oil", "crude", "opec", "brent"),
    "Stock market": ("stock market", "s&p 500", "s&p", "nasdaq", "dow jones", "wall street", "stocks"),
    "NFL": ("nfl", "super bowl"),
    "NBA": ("nba",),
    "MLB": ("mlb", "world series"),
    "NHL": ("nhl", "stanley cup"),
    "Premier League": ("premier league",),
    "Champions League": ("champions league",),
    "Formula 1": ("formula 1", "formula one", "f1", "grand prix"),
    "Hurricane": ("hurricane", "tropical storm"),
    "Climate": ("climate", "heatwave", "temperature record", "global warming"),
    "Oscars": ("oscars", "academy awards"),
    "Pope": ("pope", "vatican"),
}

TOPICS: dict[str, tuple[str, ...]] = {
    "Economics": ("Federal Reserve", "Jerome Powell", "Interest rates", "Inflation", "Jobs report", "GDP", "Recession", "Tariffs"),
    "Politics": ("Donald Trump", "JD Vance", "Democrats", "Republicans", "US Congress", "Supreme Court", "Elections", "Government shutdown"),
    "Crypto": ("Bitcoin", "Ethereum", "Crypto"),
    "Finance": ("SEC", "CFTC", "Stock market", "Oil", "Prediction markets"),
    "Geopolitics": ("Ukraine", "Russia", "Israel", "Gaza", "Iran", "China", "Taiwan", "NATO", "Venezuela", "European Union"),
    "Tech & AI": ("OpenAI", "Nvidia", "Apple", "Google", "Tesla", "Elon Musk", "SpaceX", "Artificial intelligence"),
    "Sports": ("NFL", "NBA", "MLB", "NHL", "Premier League", "Champions League", "Formula 1"),
    "Climate & Weather": ("Hurricane", "Climate"),
    "Culture": ("Oscars", "Pope"),
}
_ENTITY_TOPIC = {e: t for t, es in TOPICS.items() for e in es}


@lru_cache(maxsize=1)
def _alias_regex() -> tuple[re.Pattern, dict[str, str]]:
    amap = {}
    for canon, aliases in GAZETTEER.items():
        for a in aliases:
            amap[a] = canon
    alts = sorted(amap, key=len, reverse=True)
    pat = re.compile(r"(?<![\w&])(" + "|".join(re.escape(a) for a in alts) + r")(?![\w&])", re.I)
    return pat, amap


_CAP_SPAN = re.compile(r"\b([A-Z][a-z]+(?:\s+(?:of|the|de|van|von)?\s*[A-Z][a-z]+){1,3})\b")
_CASE_SENSITIVE = {"us", "eu", "uk", "sec", "eth", "ai", "f1"}


def entities(text: str) -> list[str]:
    pat, amap = _alias_regex()
    found: dict[str, None] = {}
    for m in pat.finditer(text):
        raw = m.group(1)
        if raw.lower() in _CASE_SENSITIVE and raw != raw.upper():
            continue  # "sec" as in "second", "eth" lowercase etc.
        found[amap[raw.lower()]] = None
    # Capitalised spans are only informative in sentence-case text; in Title Case headlines
    # every word is capitalised, so spans there are noise ("Raise Rates Again").
    sentence_case = []
    for sent in re.split(r"(?<=[.!?])\s+", text):
        words = [w for w in re.findall(r"[A-Za-z][A-Za-z'’-]*", sent) if w.lower() not in STOPWORDS]
        if words and sum(w[0].isupper() for w in words) / len(words) <= 0.6:
            sentence_case.append(sent)
    for m in _CAP_SPAN.finditer(" ".join(sentence_case)):
        span = m.group(1)
        first = span.split()[0].lower()
        if first in STOPWORDS:
            continue
        if not any(span.lower() in a for a in amap):
            found[span] = None
    return list(found)[:20]


def topics(ents: list[str], hint: str | None = None) -> list[str]:
    ts = {_ENTITY_TOPIC[e] for e in ents if e in _ENTITY_TOPIC}
    if hint:
        ts.add(hint)
    return sorted(ts)


def tokens(text: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9]+(?:'[a-z]+)?", text.lower()) if t not in STOPWORDS and len(t) > 1]


def shingles(text: str, k: int = 3) -> set[str]:
    tk = tokens(text)
    if len(tk) < k:
        return {" ".join(tk)} if tk else set()
    return {" ".join(tk[i:i + k]) for i in range(len(tk) - k + 1)}


def jaccard(a: set, b: set) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


# ---- directional cues (heuristic, always labelled as such) ---------------------------------
_YES_CUES = ("approves", "approved", "passes", "passed", "wins", "won", "leads", "surges", "beats", "confirms",
             "confirmed", "signs", "signed", "agrees", "agreement reached", "deal reached", "launches", "rises", "jumps")
_NO_CUES = ("rejects", "rejected", "blocks", "blocked", "fails", "failed", "loses", "lost", "drops out", "withdraws",
            "delays", "delayed", "postpones", "postponed", "suspends", "falls", "plunges", "misses", "collapses", "denies")


def direction_hint(text: str) -> dict:
    t = text.lower()
    y = [c for c in _YES_CUES if re.search(rf"\b{re.escape(c)}\b", t)]
    n = [c for c in _NO_CUES if re.search(rf"\b{re.escape(c)}\b", t)]
    if y and not n:
        d = "cue_positive"
    elif n and not y:
        d = "cue_negative"
    else:
        d = "unclear"
    return {"hint": d, "cues": (y + n)[:6], "method": "keyword heuristic; not a causal or directional estimate"}

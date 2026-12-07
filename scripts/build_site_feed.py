"""Build the public website's live feed (feed.json) with the terminal's own pipeline.

Runs on a schedule in GitHub Actions (.github/workflows/live-feed.yml) and publishes to the
`live-feed` branch, which the static site reads from raw.githubusercontent.com. Every
visitor gets the same cached file, so nobody trips a source's rate limit, and no data is
invented: headlines come from the official/outlet feeds, prices from the venues' public
APIs, and each headline carries the contracts our matcher linked it to (relevance, not
weight). The file records when it was built so the page can label its age honestly.

Usage: python scripts/build_site_feed.py OUT_PATH
"""
from __future__ import annotations

import asyncio
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))

from resolv.http import aclose  # noqa: E402
from resolv.markets import kalshi, polymarket  # noqa: E402
from resolv.news.service import NewsService  # noqa: E402
from resolv.store import Store  # noqa: E402

VENUE = {"polymarket": "POLYMARKET", "kalshi": "KALSHI"}


def cents(p: float | None) -> float | None:
    return None if p is None else round(p * 100, 1)


async def collect() -> dict:
    t0 = time.time()
    sources: dict = {}
    markets = []
    for key, name, fetch in (("poly", "polymarket", lambda: polymarket.fetch_open(max_pages=16)),
                             ("kalshi", "kalshi", lambda: kalshi.fetch_open(max_pages=60))):
        try:
            ms = await fetch()
            markets.extend(ms)
            sources[key] = {"status": "live", "fetchedAt": int(time.time() * 1000), "count": len(ms)}
        except Exception as e:  # a venue outage is reported, never hidden
            sources[key] = {"status": "unavailable", "fetchedAt": None, "count": 0, "error": str(e)[:160]}
    idx = {m.id: m for m in markets}
    news = NewsService(Store(":memory:"), lambda: markets, market_lookup=idx.get)
    await news.refresh()
    health = news.health()
    live_feeds = [h for h in health if h["status"] == "live"]
    sources["news"] = {"live": len(live_feeds), "total": len(health),
                       "error": None if live_feeds else "no news feed answered"}

    items = news.items(limit=400)
    # Linked headlines first (they are what the section is about), newest first within each group.
    items.sort(key=lambda it: (not it["links"], -(it.get("published_at") or 0)))
    out_news = []
    for it in items[:40]:
        ts = it.get("published_at")
        out_news.append({
            "title": it["title"], "domain": it["source"], "source": it["source"], "url": it["url"],
            "official": it.get("kind") == "official", "topics": it.get("topics", []),
            "ts": int(ts * 1000) if ts else None,
            "seendate": datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y%m%dT%H%M%SZ") if ts else None,
            "links": [{
                "venue": VENUE.get(l["venue"], l["venue"].upper()), "question": l["title"],
                "priceCents": cents(l["prob"]), "move24h": l.get("move_24h"), "score": l["score"],
                "reasons": (l.get("reasons") or [])[:2],
                "url": (idx[l["market_id"]].url if l["market_id"] in idx else None),
            } for l in it["links"][:4] if l.get("prob") is not None and not l.get("play_money")],
        })
    # Tape: the most active real-money markets, one per event, priced between 1c and 99c.
    seen, tape = set(), []
    for m in sorted((m for m in markets if m.prob is not None and m.currency == "USD" and 0.01 < m.prob < 0.99),
                    key=lambda m: -(m.volume_24h or 0)):
        ev = m.event_id or m.id
        if ev in seen:
            continue
        seen.add(ev)
        tape.append({"venue": VENUE[m.venue], "question": m.title, "priceCents": cents(m.prob), "url": m.url,
                     "move24h": round(m.prob - m.prev_prob_24h, 4) if m.prev_prob_24h is not None else None})
        if len(tape) >= 30:
            break
    await aclose()
    return {"generatedAt": int(time.time() * 1000), "buildSeconds": round(time.time() - t0, 1),
            "news": out_news, "markets": tape, "sources": sources,
            "note": "Headlines from official sources and major outlets; prices from venue public APIs; "
                    "links are relevance matches, not predictions."}


def main() -> None:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "feed.json")
    out.parent.mkdir(parents=True, exist_ok=True)
    data = asyncio.run(collect())
    if not data["news"] and not data["markets"]:
        sys.exit("feed build produced no headlines and no markets; refusing to publish an empty feed")
    out.write_text(json.dumps(data, separators=(",", ":")))
    print(f"wrote {out}: {len(data['news'])} headlines "
          f"({sum(1 for n in data['news'] if n['links'])} linked), {len(data['markets'])} tape markets, "
          f"{data['sources']['news']['live']}/{data['sources']['news']['total']} feeds, {data['buildSeconds']}s, "
          f"{out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()

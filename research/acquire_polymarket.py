"""Acquire resolved Polymarket binary markets + CLOB price history.

Phases (each resumable; raw JSON cached under data/raw/polymarket/):
  list     page through gamma-api /markets?closed=true in monthly end-date windows
  select   deterministic, seeded stratified sample of cleanly-resolved markets
  history  clob /prices-history?market=<yes token>&interval=max&fidelity=720

Usage:
  python research/acquire_polymarket.py all  [--start 2024-01 --end 2026-12 --min-volume 25000 --per-month 150]
"""
from __future__ import annotations

import argparse
import json
import random
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone

from rcommon import RAW, PacedClient, get_logger, read_json, write_json

GAMMA = "https://gamma-api.polymarket.com/markets"
CLOB_HIST = "https://clob.polymarket.com/prices-history"
OUT = RAW / "polymarket"
log = get_logger("acquire_polymarket")


def months(start: str, end: str):
    y, m = map(int, start.split("-"))
    ye, me = map(int, end.split("-"))
    while (y, m) < (ye, me):
        ny, nm = (y + 1, 1) if m == 12 else (y, m + 1)
        yield f"{y:04d}-{m:02d}", f"{y:04d}-{m:02d}-01T00:00:00Z", f"{ny:04d}-{nm:02d}-01T00:00:00Z"
        y, m = ny, nm


def phase_list(args, client: PacedClient) -> None:
    for tag, lo, hi in months(args.start, args.end):
        offset = 0
        while True:
            path = OUT / "markets" / f"{tag}_{offset:06d}.json"
            if path.exists():
                page = read_json(path)
            else:
                code, page = client.get_json(GAMMA, {
                    "closed": "true", "limit": 100, "offset": offset,
                    "volume_num_min": args.min_volume, "end_date_min": lo, "end_date_max": hi,
                    "include_tag": "true", "order": "id", "ascending": "true",
                })
                if code != 200 or not isinstance(page, list):
                    log.error("list %s offset %d failed: %s %s", tag, offset, code, str(page)[:200])
                    break
                write_json(path, page)
            if offset % 1000 == 0:
                log.info("list %s offset %d -> %d markets", tag, offset, len(page))
            if len(page) < 100:
                break
            offset += 100


def _ts(s: str | None) -> float | None:
    if not s:
        return None
    s = s.strip().replace(" ", "T")
    if s.endswith("+00"):
        s = s + ":00"
    s = s.replace("Z", "+00:00")
    try:
        d = datetime.fromisoformat(s)
    except ValueError:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.timestamp()


def eligible(m: dict) -> tuple[bool, str]:
    try:
        outcomes = json.loads(m.get("outcomes") or "[]")
        prices = json.loads(m.get("outcomePrices") or "[]")
        tokens = json.loads(m.get("clobTokenIds") or "[]")
    except (TypeError, ValueError):
        return False, "unparseable"
    if len(outcomes) != 2 or len(tokens) != 2:
        return False, "not_binary"
    if prices not in (["1", "0"], ["0", "1"]):
        return False, "not_clean_01"
    st = m.get("umaResolutionStatus")
    if st is not None and st != "resolved":
        return False, f"uma_{st}"
    end = _ts(m.get("endDate"))
    start = _ts(m.get("startDate")) or _ts(m.get("createdAt"))
    if end is None or start is None:
        return False, "no_dates"
    if end - start < 2 * 86400:
        return False, "short_lived"
    return True, "ok"


def phase_select(args) -> list[dict]:
    rng = random.Random(args.seed)
    by_month: dict[str, list[dict]] = {}
    reasons: dict[str, int] = {}
    seen = set()
    for path in sorted((OUT / "markets").glob("*.json")):
        month = path.name[:7]
        for m in read_json(path):
            if m["id"] in seen:
                continue
            seen.add(m["id"])
            ok, why = eligible(m)
            reasons[why] = reasons.get(why, 0) + 1
            if ok:
                by_month.setdefault(month, []).append(m)
    log.info("listed %d unique markets; eligibility: %s", len(seen), reasons)
    selected = []
    for month in sorted(by_month):
        ms = by_month[month]
        # cap markets per event (highest volume first) so one event can't dominate
        ms.sort(key=lambda m: -float(m.get("volumeNum") or 0))
        per_event: dict[str, int] = {}
        capped = []
        for m in ms:
            ev = (m.get("events") or [{}])[0].get("id") or m["id"]
            if per_event.get(ev, 0) >= args.per_event:
                continue
            per_event[ev] = per_event.get(ev, 0) + 1
            capped.append(m)
        capped.sort(key=lambda m: m["id"])
        rng.shuffle(capped)
        take = capped[: args.per_month]
        selected.extend(take)
        log.info("select %s: eligible=%d after_event_cap=%d taken=%d", month, len(ms), len(capped), len(take))
    write_json(OUT / "selection.json", {
        "params": vars(args) | {"func": None}, "eligibility_counts": reasons,
        "n_listed": len(seen), "ids": [m["id"] for m in selected],
    })
    # slim metadata for processing (full raw pages remain on disk)
    keep = ["id", "question", "conditionId", "slug", "endDate", "startDate", "createdAt", "closedTime",
            "umaEndDate", "umaResolutionStatus", "outcomes", "outcomePrices", "clobTokenIds", "volumeNum",
            "negRisk", "negRiskMarketID", "groupItemTitle", "description", "resolutionSource"]
    meta = []
    for m in selected:
        d = {k: m.get(k) for k in keep}
        ev = (m.get("events") or [{}])[0]
        d["event_id"] = ev.get("id")
        d["event_slug"] = ev.get("slug")
        d["event_title"] = ev.get("title")
        d["tags"] = [t.get("label") for t in (m.get("tags") or ev.get("tags") or []) if t.get("label")]
        meta.append(d)
    write_json(OUT / "selected_markets.json", meta)
    log.info("selected %d markets", len(meta))
    return meta


def fetch_history(client: PacedClient, m: dict) -> str:
    path = OUT / "history" / f"{m['id']}.json"
    if path.exists():
        return "cached"
    token = json.loads(m["clobTokenIds"])[0]
    code, data = client.get_json(CLOB_HIST, {"market": token, "interval": "max", "fidelity": 720})
    if code != 200 or not isinstance(data, dict):
        log.warning("history %s failed: %s %s", m["id"], code, str(data)[:200])
        return "failed"
    write_json(path, {"market_id": m["id"], "token": token, "fidelity": 720,
                      "fetched_at": datetime.now(timezone.utc).timestamp(), **data})
    return "ok" if data.get("history") else "empty"


def phase_history(args, client: PacedClient, meta: list[dict]) -> None:
    stats: dict[str, int] = {}
    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = [ex.submit(fetch_history, client, m) for m in meta]
        for i, f in enumerate(as_completed(futs)):
            r = f.result()
            stats[r] = stats.get(r, 0) + 1
            if i % 200 == 0:
                log.info("history %d/%d %s", i, len(meta), stats)
    log.info("history done %s", stats)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("phase", choices=["list", "select", "history", "all"])
    ap.add_argument("--start", default="2024-01")
    ap.add_argument("--end", default="2026-12")
    ap.add_argument("--min-volume", type=float, default=25000)
    ap.add_argument("--per-month", type=int, default=150)
    ap.add_argument("--per-event", type=int, default=6)
    ap.add_argument("--seed", type=int, default=20261207)
    args = ap.parse_args()
    client = PacedClient(min_interval=0.12, log=log)
    if args.phase in ("list", "all"):
        phase_list(args, client)
    meta = None
    if args.phase in ("select", "all"):
        meta = phase_select(args)
    if args.phase in ("history", "all"):
        meta = meta or read_json(OUT / "selected_markets.json")
        phase_history(args, client, meta)
    log.info("requests=%d errors=%d", client.n_requests, client.n_errors)


if __name__ == "__main__":
    main()

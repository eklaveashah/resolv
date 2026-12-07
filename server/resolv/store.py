"""SQLite persistence (stdlib only). One file under ``settings.data_dir``.

Tables
------
price_snapshots  our own recorded observations of venue prices (used to build
                 intraday history and to measure moves around news)
watchlist        user watchlist (single-user local workspace)
paper_positions  hypothetical positions for the paper portfolio
kv               small JSON blobs (e.g. news cache) keyed by name

Every query uses parameter binding; no SQL is ever built from external input.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

from .config import settings

_SCHEMA = """
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS price_snapshots (
    market_id TEXT NOT NULL,
    ts        REAL NOT NULL,
    prob      REAL NOT NULL,
    bid       REAL,
    ask       REAL,
    volume    REAL,
    PRIMARY KEY (market_id, ts)
);
CREATE INDEX IF NOT EXISTS ix_snap_ts ON price_snapshots(ts);
CREATE TABLE IF NOT EXISTS watchlist (
    market_id TEXT PRIMARY KEY,
    added_at  REAL NOT NULL,
    note      TEXT
);
CREATE TABLE IF NOT EXISTS paper_positions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    market_id  TEXT NOT NULL,
    side       TEXT NOT NULL CHECK (side IN ('YES','NO')),
    stake      REAL NOT NULL CHECK (stake > 0),
    entry_prob REAL NOT NULL CHECK (entry_prob > 0 AND entry_prob < 1),
    fee_rate   REAL NOT NULL DEFAULT 0,
    my_prob    REAL,
    opened_at  REAL NOT NULL,
    note       TEXT
);
CREATE TABLE IF NOT EXISTS kv (
    k  TEXT PRIMARY KEY,
    v  TEXT NOT NULL,
    ts REAL NOT NULL
);
"""


class Store:
    def __init__(self, path: Path | str | None = None):
        self.path = str(path or settings.db_path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.executescript(_SCHEMA)

    # ---- generic -----------------------------------------------------------------
    def execute(self, sql: str, args: tuple | list = ()) -> sqlite3.Cursor:
        with self._lock:
            cur = self._conn.execute(sql, args)
            self._conn.commit()
            return cur

    def query(self, sql: str, args: tuple | list = ()) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(r) for r in self._conn.execute(sql, args).fetchall()]

    # ---- price snapshots -----------------------------------------------------------
    def record_snapshots(self, rows: list[tuple[str, float, float, float | None, float | None, float | None]]) -> None:
        if not rows:
            return
        with self._lock:
            self._conn.executemany(
                "INSERT OR IGNORE INTO price_snapshots(market_id, ts, prob, bid, ask, volume) VALUES (?,?,?,?,?,?)", rows)
            self._conn.commit()

    def snapshots(self, market_id: str, since: float = 0.0) -> list[dict[str, Any]]:
        return self.query("SELECT ts, prob FROM price_snapshots WHERE market_id=? AND ts>=? ORDER BY ts", (market_id, since))

    def prune_snapshots(self, older_than_s: float = 14 * 86400) -> None:
        self.execute("DELETE FROM price_snapshots WHERE ts < ?", (time.time() - older_than_s,))

    # ---- kv ------------------------------------------------------------------------
    def kv_set(self, k: str, v: Any) -> None:
        self.execute("INSERT OR REPLACE INTO kv(k, v, ts) VALUES (?,?,?)", (k, json.dumps(v), time.time()))

    def kv_get(self, k: str) -> tuple[Any, float] | None:
        rows = self.query("SELECT v, ts FROM kv WHERE k=?", (k,))
        if not rows:
            return None
        return json.loads(rows[0]["v"]), rows[0]["ts"]

    # ---- watchlist -----------------------------------------------------------------
    def watchlist(self) -> list[dict[str, Any]]:
        return self.query("SELECT market_id, added_at, note FROM watchlist ORDER BY added_at DESC")

    def watch_add(self, market_id: str, note: str | None = None) -> None:
        self.execute("INSERT OR REPLACE INTO watchlist(market_id, added_at, note) VALUES (?,?,?)",
                     (market_id, time.time(), note))

    def watch_remove(self, market_id: str) -> None:
        self.execute("DELETE FROM watchlist WHERE market_id=?", (market_id,))

    # ---- paper positions -----------------------------------------------------------
    def positions(self) -> list[dict[str, Any]]:
        return self.query("SELECT * FROM paper_positions ORDER BY opened_at DESC")

    def position_add(self, market_id: str, side: str, stake: float, entry_prob: float, fee_rate: float,
                     my_prob: float | None, note: str | None) -> int:
        cur = self.execute(
            "INSERT INTO paper_positions(market_id, side, stake, entry_prob, fee_rate, my_prob, opened_at, note)"
            " VALUES (?,?,?,?,?,?,?,?)", (market_id, side, stake, entry_prob, fee_rate, my_prob, time.time(), note))
        return int(cur.lastrowid)

    def position_remove(self, pid: int) -> None:
        self.execute("DELETE FROM paper_positions WHERE id=?", (pid,))


_store: Store | None = None


def get_store() -> Store:
    global _store
    if _store is None:
        _store = Store()
    return _store


def set_store(s: Store) -> None:
    global _store
    _store = s

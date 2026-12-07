"""Shared helpers for the Resolv research pipeline (acquisition + processing).

Everything here is deliberately dependency-light (requests, numpy, pandas).
Raw API responses are cached verbatim as JSON under data/raw/<source>/ so that
every downstream step can be re-run offline and acquisition is resumable.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from pathlib import Path
from typing import Any

import requests

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
PROCESSED = ROOT / "data" / "processed"
REPORTS = ROOT / "research" / "reports"
LOGS = ROOT / "research" / "logs"

USER_AGENT = "resolv-research/0.1 (historical forecasting study)"


def get_logger(name: str) -> logging.Logger:
    LOGS.mkdir(parents=True, exist_ok=True)
    log = logging.getLogger(name)
    if not log.handlers:
        log.setLevel(logging.INFO)
        fmt = logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s")
        fh = logging.FileHandler(LOGS / f"{name}.log")
        fh.setFormatter(fmt)
        sh = logging.StreamHandler()
        sh.setFormatter(fmt)
        log.addHandler(fh)
        log.addHandler(sh)
    return log


class PacedClient:
    """Thread-safe GET client with a minimum interval between requests and
    exponential backoff on 429/5xx. Honours ``x-ratelimit-reset``/``Retry-After``."""

    def __init__(self, min_interval: float, log: logging.Logger, max_retries: int = 6, timeout: float = 30):
        self.min_interval = min_interval
        self.log = log
        self.max_retries = max_retries
        self.timeout = timeout
        self._lock = threading.Lock()
        self._next = 0.0
        self._local = threading.local()
        self.n_requests = 0
        self.n_errors = 0

    def _session(self) -> requests.Session:
        s = getattr(self._local, "s", None)
        if s is None:
            s = requests.Session()
            s.headers["User-Agent"] = USER_AGENT
            self._local.s = s
        return s

    def _wait_turn(self) -> None:
        with self._lock:
            now = time.monotonic()
            wait = self._next - now
            self._next = max(now, self._next) + self.min_interval
        if wait > 0:
            time.sleep(wait)

    def get_json(self, url: str, params: dict | None = None) -> tuple[int, Any]:
        delay = 1.0
        for attempt in range(self.max_retries):
            self._wait_turn()
            try:
                r = self._session().get(url, params=params, timeout=self.timeout)
                self.n_requests += 1
            except requests.RequestException as e:  # network hiccup
                self.n_errors += 1
                self.log.warning("network error %s (%s), retry in %.1fs", url, e, delay)
                time.sleep(delay)
                delay = min(delay * 2, 60)
                continue
            if r.status_code == 429 or r.status_code >= 500:
                self.n_errors += 1
                ra = r.headers.get("retry-after") or r.headers.get("x-ratelimit-reset")
                try:
                    wait = max(float(ra), delay) if ra else delay
                except ValueError:
                    wait = delay
                self.log.warning("HTTP %s on %s, backing off %.1fs", r.status_code, url, wait)
                time.sleep(wait)
                delay = min(delay * 2, 60)
                continue
            try:
                return r.status_code, r.json()
            except ValueError:
                return r.status_code, {"_non_json": r.text[:500]}
        return -1, None


def write_json(path: Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w") as f:
        json.dump(obj, f)
    os.replace(tmp, path)


def read_json(path: Path) -> Any:
    with open(path) as f:
        return json.load(f)

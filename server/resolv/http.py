"""Outbound HTTP with per-host pacing, timeouts, bounded retries and size caps.

All external data is treated as untrusted: responses are size-capped, JSON is
parsed defensively by callers, and hosts are restricted to an allowlist so a
crafted URL in external data can never make the server fetch arbitrary hosts
(SSRF).
"""
from __future__ import annotations

import asyncio
import logging
import random
import time
from urllib.parse import urlparse

import httpx

from .config import settings

log = logging.getLogger("resolv.http")

# Hosts the server is allowed to contact, with minimum spacing between requests (s).
HOST_POLICY: dict[str, float] = {
    "api.elections.kalshi.com": 0.35,
    "gamma-api.polymarket.com": 0.15,
    "clob.polymarket.com": 0.15,
    "data-api.polymarket.com": 0.2,
    "api.manifold.markets": 0.1,
    "api.gdeltproject.org": 6.0,  # GDELT asks for <= 1 request / 5 s
    "www.federalreserve.gov": 1.0,
    "www.bls.gov": 1.0,
    "www.sec.gov": 1.0,
    "feeds.bbci.co.uk": 1.0,
    "feeds.npr.org": 1.0,
    "www.theguardian.com": 1.0,
    "rss.nytimes.com": 1.0,
    "www.cnbc.com": 1.0,
    "search.cnbc.com": 1.0,
    "www.cftc.gov": 1.0,
    "home.treasury.gov": 1.0,
    "www.aljazeera.com": 1.0,
    "www.whitehouse.gov": 1.0,
    "api.anthropic.com": 0.0,
}

MAX_BYTES = 24 * 1024 * 1024


class FetchError(Exception):
    def __init__(self, msg: str, status: int | None = None):
        super().__init__(msg)
        self.status = status


class OfflineError(FetchError):
    pass


class _HostPacer:
    def __init__(self) -> None:
        self._locks: dict[str, asyncio.Lock] = {}
        self._next: dict[str, float] = {}
        self._penalty_until: dict[str, float] = {}

    async def wait(self, host: str) -> None:
        lock = self._locks.setdefault(host, asyncio.Lock())
        async with lock:
            now = time.monotonic()
            t = max(self._next.get(host, 0.0), self._penalty_until.get(host, 0.0))
            if t > now:
                await asyncio.sleep(t - now)
            self._next[host] = time.monotonic() + HOST_POLICY.get(host, 1.0)

    def penalize(self, host: str, seconds: float) -> None:
        self._penalty_until[host] = max(self._penalty_until.get(host, 0.0), time.monotonic() + seconds)


_pacer = _HostPacer()
_client: httpx.AsyncClient | None = None


def client() -> httpx.AsyncClient:
    global _client
    if _client is None or _client.is_closed:
        _client = httpx.AsyncClient(
            timeout=httpx.Timeout(20.0, connect=10.0),
            headers={"User-Agent": settings.user_agent, "Accept-Encoding": "gzip, deflate"},
            follow_redirects=False,
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        )
    return _client


async def aclose() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
        _client = None


def host_allowed(url: str) -> bool:
    p = urlparse(url)
    return p.scheme == "https" and (p.hostname or "") in HOST_POLICY


async def fetch(url: str, *, params: dict | None = None, retries: int = 3, accept: str = "application/json",
                method: str = "GET", json_body: dict | None = None, headers: dict | None = None) -> httpx.Response:
    """Fetch with pacing and exponential backoff on 429/5xx/network errors."""
    if settings.offline:
        raise OfflineError("offline mode")
    if not host_allowed(url):
        raise FetchError(f"host not allowed: {urlparse(url).hostname}")
    host = urlparse(url).hostname or ""
    last: Exception | None = None
    for attempt in range(retries + 1):
        await _pacer.wait(host)
        t0 = time.monotonic()
        try:
            h = {"Accept": accept, **(headers or {})}
            r = await client().request(method, url, params=params, headers=h, json=json_body)
            if r.status_code == 429 or r.status_code >= 500:
                ra = r.headers.get("retry-after")
                delay = float(ra) if ra and ra.isdigit() else min(30.0, 1.5 * 2 ** attempt) + random.random()
                _pacer.penalize(host, delay)
                last = FetchError(f"{host} HTTP {r.status_code}", r.status_code)
                log.warning("retryable status", extra={"source": host, "status": r.status_code})
                continue
            if len(r.content) > MAX_BYTES:
                raise FetchError(f"{host} response too large")
            if r.status_code >= 400:
                raise FetchError(f"{host} HTTP {r.status_code}", r.status_code)
            log.debug("fetched", extra={"source": host, "duration_ms": int((time.monotonic() - t0) * 1000)})
            return r
        except (httpx.TimeoutException, httpx.TransportError) as e:
            last = FetchError(f"{host} network error: {type(e).__name__}")
            _pacer.penalize(host, min(20.0, 1.0 * 2 ** attempt))
    raise last or FetchError(f"{host} failed")


async def get_json(url: str, **kw):
    r = await fetch(url, **kw)
    try:
        return r.json()
    except ValueError as e:
        raise FetchError(f"invalid JSON from {urlparse(url).hostname}") from e

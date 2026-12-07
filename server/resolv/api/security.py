"""HTTP hardening: security headers, simple per-client rate limiting, body-size cap."""
from __future__ import annotations

import hmac
import ipaddress
import time
from collections import defaultdict, deque
from urllib.parse import urlparse

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

TERMINAL_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; "
    "base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'"
)

MAX_BODY = 64 * 1024
WRITE_PREFIXES = ("/api/watchlist", "/api/portfolio/positions")


def _is_loopback(host: str | None) -> bool:
    try:
        return ipaddress.ip_address(host or "").is_loopback
    except ValueError:
        return host in ("localhost", "testclient")


class WriteGuard(BaseHTTPMiddleware):
    """Protects state-changing endpoints.

    * Cross-site requests: a present Origin must be one of our allowed hosts (CSRF).
    * POST bodies must be JSON (blocks "simple" cross-site form/text posts).
    * Authorization: with RESOLV_WRITE_TOKEN set, the X-Resolv-Token header must match;
      otherwise writes are accepted from loopback clients only.
    """

    def __init__(self, app, allowed_hosts: tuple[str, ...], token: str | None):
        super().__init__(app)
        self.allowed = {h.strip("[]").lower() for h in allowed_hosts}
        self.token = token

    async def dispatch(self, request: Request, call_next) -> Response:
        if request.method in ("POST", "DELETE", "PUT", "PATCH") and request.url.path.startswith(WRITE_PREFIXES):
            origin = request.headers.get("origin")
            if origin and (urlparse(origin).hostname or "").lower() not in self.allowed:
                return JSONResponse({"error": "cross-origin write rejected"}, status_code=403)
            if request.method == "POST" and "application/json" not in request.headers.get("content-type", ""):
                return JSONResponse({"error": "JSON body required"}, status_code=415)
            if self.token:
                if not hmac.compare_digest(request.headers.get("x-resolv-token", ""), self.token):
                    return JSONResponse({"error": "write token required"}, status_code=401)
            elif not _is_loopback(request.client.host if request.client else None):
                return JSONResponse({"error": "writes are disabled for non-local clients; set RESOLV_WRITE_TOKEN"}, status_code=403)
        return await call_next(request)


class SecurityHeaders(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:
        cl = request.headers.get("content-length")
        if cl and cl.isdigit() and int(cl) > MAX_BODY:
            return JSONResponse({"error": "request body too large"}, status_code=413)
        resp = await call_next(request)
        h = resp.headers
        h.setdefault("X-Content-Type-Options", "nosniff")
        h.setdefault("X-Frame-Options", "DENY")
        h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        h.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
        h.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        if request.url.path.startswith("/api/"):
            h.setdefault("Cache-Control", "no-store")
        elif "text/html" in h.get("content-type", "") and not request.url.path.startswith("/site/"):
            # /site/ pages carry their own meta CSP (inline-script hash, GDELT); everything else is the terminal.
            h.setdefault("Content-Security-Policy", TERMINAL_CSP)
        return resp


class RateLimiter:
    """Sliding-window limiter keyed by client IP. In-memory: fine for a single process."""

    def __init__(self, limit: int, window_s: float):
        self.limit, self.window = limit, window_s
        self.hits: dict[str, deque] = defaultdict(deque)

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        q = self.hits[key]
        while q and now - q[0] > self.window:
            q.popleft()
        if len(q) >= self.limit:
            return False
        q.append(now)
        if len(self.hits) > 10000:
            self.hits.pop(next(iter(self.hits)))
        return True


def client_key(request: Request) -> str:
    return request.client.host if request.client else "unknown"

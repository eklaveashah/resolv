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
from pydantic import BaseModel, ConfigDict

TERMINAL_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; "
    "base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'"
)

MAX_BODY = 64 * 1024
WRITE_PREFIXES = ("/api/watchlist", "/api/portfolio/positions")


class RequestModel(BaseModel):
    """Base for request bodies: NaN/Infinity are rejected (they slip past numeric bounds) and unknown keys are ignored."""
    model_config = ConfigDict(allow_inf_nan=False)


def _media_type(value: str) -> str:
    """The MIME essence of a Content-Type header ("application/json; charset=utf-8" -> "application/json")."""
    return value.split(";", 1)[0].strip().lower()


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
            if request.method == "POST" and _media_type(request.headers.get("content-type", "")) != "application/json":
                return JSONResponse({"error": "JSON body required"}, status_code=415)
            if self.token:
                if not hmac.compare_digest(request.headers.get("x-resolv-token", ""), self.token):
                    return JSONResponse({"error": "write token required"}, status_code=401)
            elif not _is_loopback(request.client.host if request.client else None):
                return JSONResponse({"error": "writes are disabled for non-local clients; set RESOLV_WRITE_TOKEN"}, status_code=403)
        return await call_next(request)


class BodyLimit:
    """Pure ASGI middleware enforcing MAX_BODY on the bytes actually received.

    The Content-Length check alone is bypassed by chunked uploads (no Content-Length), which would
    otherwise be buffered in full by the JSON parser."""

    def __init__(self, app, limit: int = MAX_BODY):
        self.app, self.limit = app, limit

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        seen = 0
        too_big = False
        replied = False

        async def limited_receive():
            nonlocal seen, too_big
            msg = await receive()
            if msg["type"] == "http.request":
                seen += len(msg.get("body", b""))
                if seen > self.limit:
                    too_big = True
                    raise _BodyTooLarge()
            return msg

        async def guarded_send(msg):
            # Once the cap is hit, whatever the app answers (often a 400 from the JSON parser) becomes a 413.
            nonlocal replied
            if too_big:
                if not replied:
                    replied = True
                    await JSONResponse({"error": "request body too large"}, status_code=413)(scope, receive, send)
                return
            await send(msg)

        try:
            await self.app(scope, limited_receive, guarded_send)
        except Exception:
            if not too_big:
                raise
            if not replied:
                replied = True
                await JSONResponse({"error": "request body too large"}, status_code=413)(scope, receive, send)


class _BodyTooLarge(Exception):
    pass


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

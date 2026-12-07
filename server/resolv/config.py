"""Central configuration. Every setting is read from the environment once, here.

Nothing in this module is secret by default; secrets (e.g. ANTHROPIC_API_KEY) are
only read, never logged or echoed back through the API.
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


def _env_bool(name: str, default: bool) -> bool:
    v = os.environ.get(name)
    if v is None:
        return default
    return v.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    data_dir: Path = field(default_factory=lambda: Path(os.environ.get("RESOLV_DATA_DIR", REPO_ROOT / "data")))
    terminal_dir: Path = REPO_ROOT / "terminal"
    website_dir: Path = REPO_ROOT
    host: str = os.environ.get("RESOLV_HOST", "127.0.0.1")
    port: int = _env_int("RESOLV_PORT", 8000)
    # Market-data refresh cadence (seconds). Venues publish ~15s cache headers.
    market_refresh_s: int = _env_int("RESOLV_MARKET_REFRESH_S", 60)
    news_refresh_s: int = _env_int("RESOLV_NEWS_REFRESH_S", 180)
    # A source is "stale" once its last success is older than this.
    stale_after_s: int = _env_int("RESOLV_STALE_AFTER_S", 300)
    # Disable all outbound network (tests, offline demos).
    offline: bool = _env_bool("RESOLV_OFFLINE", False)
    # Start background refresh loops on app start.
    background: bool = _env_bool("RESOLV_BACKGROUND", True)
    user_agent: str = os.environ.get("RESOLV_USER_AGENT", "ResolvTerminal/0.2 (+https://resolvterminal.com)")
    # Optional LLM for the research analyst. Absent => deterministic extractive analyst.
    anthropic_api_key: str | None = os.environ.get("ANTHROPIC_API_KEY") or None
    anthropic_model: str = os.environ.get("RESOLV_ANALYST_MODEL", "claude-opus-5-5")
    # CORS: comma-separated origins allowed to call the API from a browser.
    cors_origins: tuple[str, ...] = tuple(
        o.strip() for o in os.environ.get("RESOLV_CORS_ORIGINS", "https://resolvterminal.com").split(",") if o.strip()
    )

    # Host headers the server answers to (defends a local server against DNS rebinding).
    allowed_hosts: tuple[str, ...] = tuple(
        h.strip() for h in os.environ.get("RESOLV_ALLOWED_HOSTS", "localhost,127.0.0.1,[::1],testserver").split(",") if h.strip()
    )
    # Optional shared secret for state-changing endpoints (watchlist, paper portfolio).
    # Unset => writes are only accepted from the loopback interface.
    write_token: str | None = os.environ.get("RESOLV_WRITE_TOKEN") or None

    @property
    def db_path(self) -> Path:
        return self.data_dir / "resolv.sqlite"


settings = Settings()

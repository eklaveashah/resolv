"""Safe RSS 2.0 / Atom parsing. External XML is hostile input.

* Documents declaring a DOCTYPE or ENTITY are rejected outright (XXE, billion laughs).
* Summaries are reduced to plain text; no HTML ever leaves this module.
* Links must be absolute http(s); everything is length-capped and control-stripped.
"""
from __future__ import annotations

import hashlib
import html
import re
import xml.etree.ElementTree as ET
from datetime import datetime
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit, urlunsplit

MAX_XML = 4 * 1024 * 1024
_TAG = re.compile(r"<[^>]+>")
_WS = re.compile(r"\s+")
_CTRL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_ATOM = "{http://www.w3.org/2005/Atom}"


class FeedError(ValueError):
    pass


def clean_text(s: str | None, n: int) -> str:
    if not s:
        return ""
    s = html.unescape(_TAG.sub(" ", s))
    s = html.unescape(s)  # double-escaped feeds
    s = _TAG.sub(" ", s)
    s = _WS.sub(" ", _CTRL.sub("", s)).strip()
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def safe_url(u: str | None) -> str | None:
    if not u:
        return None
    u = u.strip()
    try:
        p = urlsplit(u)
    except ValueError:
        return None
    if p.scheme not in ("http", "https") or not p.netloc or len(u) > 1000:
        return None
    # Drop fragments and common tracking params for a canonical id.
    q = "&".join(x for x in p.query.split("&") if x and not x.lower().startswith(("utm_", "at_", "cmpid", "ns_")))
    return urlunsplit((p.scheme, p.netloc.lower(), p.path, q, ""))


def parse_date(s: str | None) -> float | None:
    if not s:
        return None
    s = s.strip()
    try:
        d = parsedate_to_datetime(s)
        if d is not None:
            if d.tzinfo is None:
                from datetime import timezone
                d = d.replace(tzinfo=timezone.utc)
            return d.timestamp()
    except (TypeError, ValueError, IndexError):
        pass
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if d.tzinfo is None:
            from datetime import timezone
            d = d.replace(tzinfo=timezone.utc)
        return d.timestamp()
    except ValueError:
        return None


def item_id(url: str) -> str:
    return hashlib.sha1(url.encode(), usedforsecurity=False).hexdigest()[:16]  # an ID, not a security hash


def parse_feed(data: bytes | str) -> list[dict]:
    """Return [{title, summary, url, published_at}] from RSS 2.0 or Atom bytes."""
    if isinstance(data, str):
        data = data.encode("utf-8", "replace")
    if len(data) > MAX_XML:
        raise FeedError("feed too large")
    head = data[:4096].lower()
    if b"<!doctype" in head or b"<!entity" in data.lower():
        raise FeedError("DOCTYPE/ENTITY declarations are not accepted")
    try:
        root = ET.fromstring(data)
    except ET.ParseError as e:
        raise FeedError(f"malformed XML: {e}") from e
    out = []
    if root.tag == f"{_ATOM}feed":
        for e in root.findall(f"{_ATOM}entry"):
            link = None
            for l in e.findall(f"{_ATOM}link"):
                if l.get("rel") in (None, "alternate"):
                    link = l.get("href")
                    break
            out.append({"title": e.findtext(f"{_ATOM}title"), "summary": e.findtext(f"{_ATOM}summary") or e.findtext(f"{_ATOM}content"),
                        "url": link, "published_at": e.findtext(f"{_ATOM}published") or e.findtext(f"{_ATOM}updated")})
    else:
        ch = root.find("channel")
        items = (ch.findall("item") if ch is not None else []) or root.findall(".//item")
        for it in items:
            out.append({"title": it.findtext("title"), "summary": it.findtext("description"),
                        "url": it.findtext("link") or it.findtext("guid"), "published_at": it.findtext("pubDate")
                        or it.findtext("{http://purl.org/dc/elements/1.1/}date")})
    res = []
    for r in out:
        url = safe_url(r["url"])
        title = clean_text(r["title"], 300)
        if not url or not title:
            continue
        pub = r["published_at"]
        res.append({"title": title, "summary": clean_text(r["summary"], 600), "url": url,
                    "published_at": parse_date(pub) if isinstance(pub, str) else None})
    return res

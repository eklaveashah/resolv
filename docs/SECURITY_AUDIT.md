# Security audit — 2026-12-07

Scope: this repository (service, terminal, research scripts, website) running locally. No testing was performed against third-party platforms beyond normal, paced use of their public APIs.

Tools: `pip-audit` (dependencies), `bandit` (Python static analysis), git-history secret pattern scan, manual review, and live probes against the running server (curl + Playwright). Regression tests for every fix are in `server/tests/test_api.py`.

## Findings

| # | Severity | Finding | Component | Status |
|---|---|---|---|---|
| S1 | High | **Any Host header accepted** → DNS-rebinding: a malicious site could rebind its domain to 127.0.0.1 and read/modify a locally running Resolv (portfolio, watchlist). Reproduced: `curl -H "Host: attacker.example" /api/health` → 200. | `api/app.py` | **Fixed**: `TrustedHostMiddleware` with `RESOLV_ALLOWED_HOSTS` (default loopback names). Now 400. Test `test_untrusted_host_header_rejected`. |
| S2 | High | **Unauthenticated state-changing endpoints** if the server is bound beyond localhost (watchlist, paper portfolio). | `api/routes_extra.py`, `app.py` | **Fixed**: `WriteGuard` — writes accepted only from loopback unless `RESOLV_WRITE_TOKEN` is set, then `X-Resolv-Token` must match (constant-time compare). Test `test_write_guard_blocks_remote_clients_without_token`. |
| S3 | Medium | **CSRF**: cross-site "simple" POST (text/plain) to write endpoints. Was only blocked implicitly by JSON parsing (422). | WriteGuard | **Fixed explicitly**: foreign `Origin` → 403; non-JSON POST → 415. DELETE is preflighted and CORS is restricted. Test `test_write_guard_rejects_cross_origin_and_non_json`. |
| S4 | Medium | **SSRF**: server fetches external URLs. | `http.py` | **Mitigated by design**: only allowlisted hosts over https; no endpoint fetches a client-supplied URL; redirects not followed; 24 MB cap; timeouts. |
| S5 | Medium | **XSS** from untrusted news/market text. | terminal | **Mitigated**: all DOM built with text nodes (`h()`); no HTML-string sinks (CI grep); links via `safeHref` (http/https/relative only, `rel=noopener noreferrer`); CSP `default-src 'none'; script-src 'self'`; `frame-ancestors 'none'`. |
| S6 | Medium | **XML attacks** (bandit B314/B405). | `news/parse.py` | **Mitigated**: DOCTYPE/ENTITY rejected before parsing; 4 MB cap; Python 3.13 expat protections. Accepted residual; `defusedxml` is an option if more feeds are added. Test `test_doctype_rejected`. |
| S7 | Medium | **Prompt injection** via news text in LLM mode. | `analyst/engine.py` | **Mitigated**: sources passed inside a delimited "untrusted data" block with an explicit instruction to ignore embedded instructions; the model has no tools; output rendered as text. Residual: a crafted headline could still bias wording — answers show numbered sources to check. Extractive mode (default) has no LLM. |
| S8 | Low | **Resource exhaustion**. | API | **Mitigated**: bounded query params, 64 KB body cap, per-client rate limits on analyst (12/min) and simulation (30/min), MC ≤ 200k paths × 50 positions, background CPU work off the event loop. Residual: no global rate limit — put a reverse proxy in front of any public deployment. |
| S9 | Low | **Path traversal** on static routes. | `/site`, `/terminal` | **Not exploitable**: `/site/{name}` is an explicit allowlist; `/terminal` uses Starlette `StaticFiles`. Probes returned 404. Test `test_security_headers_and_static_allowlist`. |
| S10 | Low | Weak hash (bandit B324). | `news/parse.py` | **Resolved**: SHA-1 used only as an article ID; marked `usedforsecurity=False`. |
| S11 | Info | Secrets. | repo | No secrets found in git history; `.env` gitignored; `ANTHROPIC_API_KEY` read from env only, never logged or returned. |
| S12 | Info | Dependencies. | `server/requirements.txt` | `pip-audit`: no known vulnerabilities (2026-12-07). Pinned versions; CI re-audits. |
| S13 | Info | Website on GitHub Pages cannot send `_headers` (HSTS, frame-ancestors). | website | Pre-existing, documented in `docs/WEBSITE.md`; the meta CSP still applies. Moving to Cloudflare Pages/Netlify activates the full header set. |
| S14 | Info | Public form endpoint (Formspree ID in `script.js`). | website | Not a secret; spam risk only. |
| S15 | Info | Local SQLite (watchlist, paper positions) is unencrypted. | `data/` | Acceptable for a single-user local tool; contains no credentials. |

## Not tested / out of scope
- Authenticated multi-user deployment (no user accounts exist).
- Venue-side abuse controls (we only use public read endpoints, paced).
- Browser extensions / client machine compromise.

## Re-run
```bash
pip install pip-audit bandit && pip-audit -r server/requirements.txt && bandit -q -r server/resolv
cd server && RESOLV_OFFLINE=1 python -m pytest tests -q -k "guard or host or security or traversal"
```

# Security audit — 2026-12-08 (re-test)

Scope: everything added since the first audit (website live feed + GitHub Action, evidence graph, redesigned
terminal views, research analyst chat) plus a full re-run of the original checks. Own system, local instances only;
no third-party system was attacked.

Method:
- Automated: `pip-audit` (no known vulnerabilities), `bandit` (only the accepted items S6/S10 below and a false
  positive on a regex), secret-pattern scan of all git history and branches (nothing found; no `.env`, keys or
  databases tracked).
- Live attack suite (`httpx`, ~100 probes) against two instances: one on loopback, one bound to the network so a
  non-loopback client could be tested: Host-header/DNS-rebinding, CSRF (foreign/null Origin, form and text/plain
  posts, CORS preflight), remote writes with spoofed `X-Forwarded-For`/`Forwarded`, oversized and chunked bodies,
  deeply nested JSON, path traversal (12 variants incl. encoded `..`, `.git`, `.env`, SQLite), input fuzzing of
  every endpoint (out-of-range, NaN/Infinity, injection strings, unicode/NUL ids), prompt-injection question,
  secret leakage in responses, security headers, rate limits, and 8 concurrent maximum-size simulations
  (API stayed responsive: health answered in 10 ms).
- XSS: the real website and the real terminal were loaded in Chromium with poisoned data (script/img/svg/iframe
  payloads, `javascript:` URLs, attribute break-outs) injected into every external field (headlines, sources,
  market titles, rules, linked markets, analyst sources). Result: nothing executed, no markup or `javascript:` link
  was created, every payload rendered as text — on the public site, in workspace mode, and on the terminal's
  news (both densities), screener, market (all tabs) and analyst views.
- Code review: SQL (all 9 queries parameterised), outbound HTTP (HTTPS-only allowlist, no redirects), API-key
  handling (never logged or returned), GitHub Actions (no untrusted interpolation into `run:`, no
  `pull_request_target`, CI token read-only).

| # | Severity | Finding | Status |
|---|---|---|---|
| T1 | Medium | **Body-size cap bypassed by chunked uploads.** The 64 KB cap only checked `Content-Length`; a chunked request has none, so a large body was read in full (reproduced with 2 MB). Memory-exhaustion vector. | **Fixed**: `BodyLimit` ASGI middleware counts bytes actually received and answers 413. Test `test_chunked_body_over_cap_rejected`. |
| T2 | Medium | **Supply chain: live-feed workflow installed unpinned dependencies (`>=`) with a `contents: write` token**, and `actions/checkout` left the token in `.git/config` during the build. A compromised new release of any dependency could have pushed to the repository. | **Fixed**: `server/requirements.lock` (exact versions + SHA-256 hashes, `pip install --require-hashes`) used by both workflows and the Dockerfile; `persist-credentials: false`. Residual: actions are pinned by tag, not commit SHA. |
| T3 | Low | **NaN/Infinity and out-of-range values caused HTTP 500** (Kelly, simulator, negative/huge `seed`, ragged correlation matrix, 23-digit position id). Root cause: numeric bounds don't reject NaN, and FastAPI's default 422 handler echoes the input, which can't be serialised as JSON. Generic error only — no stack trace leaked, server stayed up. | **Fixed**: `RequestModel` base (`allow_inf_nan=False`) for all request bodies; seed `0..2³²−1`; matrix shape checked; position id `1..2⁶²`; custom 422 handler that never echoes submitted values. Tests `test_nan_and_infinity_rejected_not_500`, `test_simulate_rejects_bad_seed_and_ragged_correlation`, `test_position_delete_rejects_out_of_range_id`. |
| T4 | Low | **Content-Type check was a substring match**: `text/plain; x=application/json` (a CORS-"simple" type) passed as JSON. Not exploitable alone because browsers always send `Origin` on cross-site POSTs (rejected), but it weakened the CSRF defence-in-depth. | **Fixed**: MIME essence compared exactly. Test `test_write_guard_parses_content_type_essence`. |
| T5 | Low | `testserver` (a test-only name) was in the default Host allowlist. | **Fixed**: removed from defaults; tests set it explicitly. Test `test_default_allowed_hosts_exclude_test_names`. |
| T6 | Info | `Server: uvicorn` header disclosed the server software. | **Fixed**: `--no-server-header` in `scripts/run.sh` and the Dockerfile. |
| T7 | Info | Reverse-proxy deployments: writes are allowed from loopback, so a proxy on the same host that does **not** set `X-Forwarded-For` would make every remote client look local. | **Documented**: behind any proxy, set `RESOLV_WRITE_TOKEN`. Spoofed forwarding headers from a remote client were tested and do not unlock writes. |

Confirmed holding from the first audit: S1 DNS rebinding (5 hostile Host values → 400), S2 remote writes (403, incl. spoofed
forwarding headers), S3 CSRF (foreign/null Origin → 403, form/text → 415, no CORS grant), S5 XSS (see above), S7 prompt
injection (extractive mode answers from records only), S8 rate limits (analyst 429 after 12/min, simulator after 30/min),
S9 path traversal (all 12 probes 404), S11 secrets, S12 dependencies.

Re-run the live suite: start the server, then run the probes described above; unit/regression tests:
`cd server && RESOLV_OFFLINE=1 python -m pytest tests -q` (72 tests). Regenerate the lock after changing
`server/requirements.txt`:
`pip-compile --generate-hashes --strip-extras --allow-unsafe -o server/requirements.lock server/requirements.txt`.

---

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

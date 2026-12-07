# Security policy

Report vulnerabilities privately via GitHub's "Report a vulnerability" (Security tab) for this repository. Please do not open public issues for security reports. Include reproduction steps against a local instance; do not test against third-party venues.

Supported: the latest `main` branch. The current audit is in `docs/SECURITY_AUDIT.md`.

Deployment checklist: bind behind a TLS reverse proxy; set `RESOLV_ALLOWED_HOSTS` to your domain; set `RESOLV_WRITE_TOKEN` (or keep writes loopback-only); keep `RESOLV_CORS_ORIGINS` narrow; never commit `.env`.

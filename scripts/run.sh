#!/usr/bin/env bash
# Start the Resolv service + terminal on http://127.0.0.1:8000/terminal/
# Usage: scripts/run.sh [port]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/server"
# Prefer the project virtualenv (create it with: python3 -m venv .venv && .venv/bin/pip install -r server/requirements.txt)
PY="$ROOT/.venv/bin/python"; [ -x "$PY" ] || PY=python3
"$PY" -c "import sys; assert sys.version_info >= (3, 11), 'Python 3.11+ required'" || exit 1
"$PY" -c "import fastapi, uvicorn, httpx, sklearn" 2>/dev/null || "$PY" -m pip install -r requirements.txt
exec "$PY" -m uvicorn resolv.api.app:app --host "${RESOLV_HOST:-127.0.0.1}" --port "${1:-${RESOLV_PORT:-8000}}" --no-server-header

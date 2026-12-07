#!/usr/bin/env bash
# Start the Resolv service + terminal on http://127.0.0.1:8000/terminal/
# Usage: scripts/run.sh [port]
set -euo pipefail
cd "$(dirname "$0")/../server"
python3 -c "import fastapi, uvicorn, httpx, sklearn" 2>/dev/null || pip install -r requirements.txt
exec uvicorn resolv.api.app:app --host "${RESOLV_HOST:-127.0.0.1}" --port "${1:-${RESOLV_PORT:-8000}}"

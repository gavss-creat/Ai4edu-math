#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
PY_BIN="/opt/homebrew/bin/python3.15"
if [ ! -x "$PY_BIN" ]; then
  PY_BIN="$(command -v python3)"
fi

echo "Starting AI4Edu (High School Math Offline Tutor)..."
echo "Web UI: http://127.0.0.1:${AI4EDU_PORT:-8000}"
exec "$PY_BIN" "$ROOT_DIR/backend/server.py"

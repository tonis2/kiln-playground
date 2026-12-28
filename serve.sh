#!/usr/bin/env bash
set -euo pipefail

PORT="${1:-8080}"
ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
echo "Serving Kiln Playground at http://localhost:${PORT}"
exec python3 -m http.server "$PORT" -d "${ROOT_DIR}/web"

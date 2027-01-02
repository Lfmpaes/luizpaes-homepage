#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export STUDIO_HOST="${STUDIO_HOST:-tailscale}"
export STUDIO_PORT="${STUDIO_PORT:-4321}"

exec /home/ubuntu/.bun/bin/bun run "$SCRIPT_DIR/server.ts"

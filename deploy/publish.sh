#!/usr/bin/env bash
# Copies the game into /opt/comuni/app (owned by you after install.sh). No sudo.
# public/ changes are picked up live; a changed server.js needs `sudo systemctl restart comuni`.
set -euo pipefail
cd "$(dirname "$0")/.."
DEST="${DEST:-/opt/comuni}"
mkdir -p "$DEST/app"
rsync -a --delete public/ "$DEST/app/public/"
install -m 644 server.js names.json package.json "$DEST/app/"
echo "[publish] copied to $DEST/app"
curl -fsS -o /dev/null -w "[publish] local check: %{http_code}\n" http://127.0.0.1:8447/ || true

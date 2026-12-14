#!/usr/bin/env bash
# Copies the game into /opt/comuni/app (owned by you after install.sh). No sudo.
# public/ changes are picked up live; a changed server.js needs `sudo systemctl restart comuni`.
set -euo pipefail
cd "$(dirname "$0")/.."
DEST="${DEST:-/opt/comuni}"
mkdir -p "$DEST/app"
rsync -a --delete public/ "$DEST/app/public/"
install -m 644 server.js names.json package.json "$DEST/app/"
# Cache-busting: Cloudflare and browsers keep assets for an hour, so stamp each reference in the
# published index.html with a hash of the file (the copy in the repo stays clean).
node -e '
const fs = require("fs"), crypto = require("crypto"), dir = process.argv[1];
const file = dir + "/index.html";
let html = fs.readFileSync(file, "utf8");
html = html.replace(/(href|src)="\/([\w\/.-]+\.(?:js|css|json))"/g, (m, attr, p) => {
  const h = crypto.createHash("sha256").update(fs.readFileSync(dir + "/" + p)).digest("hex").slice(0, 10);
  return attr + "=\"/" + p + "?v=" + h + "\"";
});
fs.writeFileSync(file, html);
' "$DEST/app/public"
echo "[publish] copied to $DEST/app"
curl -fsS -o /dev/null -w "[publish] local check: %{http_code}\n" http://127.0.0.1:8447/ || true

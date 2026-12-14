#!/usr/bin/env bash
# One-time setup for province.luis.al on this box (run as root: sudo deploy/install.sh):
#  1. /opt/comuni owned by the invoking user: app/ (code) + data/ (state.json) + .env (random IP salt)
#  2. comuni.service on 127.0.0.1:8447 (sandboxed, writes only to /opt/comuni/data)
#  3. Cloudflare tunnel ingress province.luis.al -> 8447 via paperplane's ingress script, then
#     cloudflared restart (the other games blip for a second)
# The DNS record is a separate, non-root step:
#   cloudflared tunnel route dns 08699f4d-500e-4e17-8155-4dd19fa9f944 province.luis.al
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 1; }
HERE="$(cd "$(dirname "$0")/.." && pwd)"
APP_USER="${SUDO_USER:?run via sudo from your user}"
APP_DIR=/opt/comuni
NODE="$(command -v node)"

install -d -o "$APP_USER" -g "$APP_USER" -m 755 "$APP_DIR" "$APP_DIR/app"
install -d -o "$APP_USER" -g "$APP_USER" -m 700 "$APP_DIR/data"
if [ ! -f "$APP_DIR/.env" ]; then
  umask 077
  echo "IP_HASH_SALT=$(head -c 24 /dev/urandom | base64)" > "$APP_DIR/.env"
  chown "$APP_USER:$APP_USER" "$APP_DIR/.env"
fi
sudo -u "$APP_USER" DEST="$APP_DIR" "$HERE/deploy/publish.sh" >/dev/null || true
sed -e "s|@APP_USER@|$APP_USER|g" -e "s|@APP_DIR@|$APP_DIR|g" -e "s|@NODE@|$NODE|g" \
  "$HERE/deploy/comuni.service" > /etc/systemd/system/comuni.service
systemctl daemon-reload
systemctl enable --now comuni.service
systemctl restart comuni.service
sleep 1
curl -fsS -o /dev/null -w "[install] comuni.service answers %{http_code}\n" http://127.0.0.1:8447/

HOSTNAME_PUBLIC=province.luis.al SERVICE_URL=http://127.0.0.1:8447 "/home/$APP_USER/paperplane/deploy/cloudflare-ingress.sh"
echo "[install] done"

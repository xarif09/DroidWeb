#!/usr/bin/env bash
# ติดตั้ง DroidWeb relay เป็นบริการ systemd บน Linux (ทดสอบกับ Raspberry Pi OS / Debian)
# รันจากโฟลเดอร์ relay/ ของ repo:  sudo bash install.sh
# - ฟังที่ 127.0.0.1:8770 เท่านั้น (ให้ reverse proxy หรือ Tailscale Funnel เปิดออกภายนอกเอง)
# - สร้างรหัส relay แบบสุ่มไว้ที่ /etc/droidweb-relay.env (อ่านได้เฉพาะ root) ถ้ายังไม่มี
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "ต้องรันด้วย sudo"; exit 1; }
SRC="$(cd "$(dirname "$0")" && pwd)"
DEST=/opt/droidweb-relay
ENVF=/etc/droidweb-relay.env
PORT="${RELAY_PORT:-8770}"
NODE="$(command -v node)" || { echo "ไม่พบ Node.js"; exit 1; }

id droidweb-relay >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin droidweb-relay
install -d -o root -g root -m 755 "$DEST"
install -m 644 "$SRC/server.js" "$SRC/package.json" "$DEST/"
[ -f "$SRC/package-lock.json" ] && install -m 644 "$SRC/package-lock.json" "$DEST/"
if [ -f "$DEST/package-lock.json" ]; then (cd "$DEST" && npm ci --omit=dev --no-audit --no-fund --silent); else (cd "$DEST" && npm install --omit=dev --no-audit --no-fund --silent); fi

if [ ! -f "$ENVF" ]; then
  umask 077
  printf 'RELAY_KEY=%s\nRELAY_HOST=127.0.0.1\nRELAY_PORT=%s\n' "$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | head -c 32)" "$PORT" > "$ENVF"
  chmod 600 "$ENVF"
  echo "สร้างรหัส relay ใหม่แล้วที่ $ENVF"
else
  echo "ใช้รหัส relay เดิมใน $ENVF"
fi

cat > /etc/systemd/system/droidweb-relay.service <<UNIT
[Unit]
Description=DroidWeb relay
After=network-online.target
Wants=network-online.target

[Service]
User=droidweb-relay
EnvironmentFile=$ENVF
WorkingDirectory=$DEST
ExecStart=$NODE $DEST/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now droidweb-relay.service
sleep 1
systemctl --no-pager --lines=3 status droidweb-relay.service || true
echo
echo "ตรวจ:  curl -s http://127.0.0.1:$PORT/health"
echo "ดูรหัส relay (ใช้กรอกในหน้าเว็บ DroidWeb ครั้งเดียว):  sudo grep RELAY_KEY $ENVF"

#!/usr/bin/env bash
# Installs the Dexter relay and its TURN server (coturn) on Ubuntu.
#   sudo bash install.sh <public IP or domain of this server>
# Running it again updates the relay and keeps your relay link.
#   sudo NEW_KEY=1 bash install.sh <address>    makes a new link (the old one stops working)
set -euo pipefail

APP=/opt/dexter-relay
ETC=/etc/dexter-relay
CONFIG="$ETC/config.env"
TURN_CONF=/etc/turnserver.conf
MARK='# managed by dexter-relay'
HERE="$(cd "$(dirname "$0")" && pwd)"
HOST="${1:-}"
PORT="${PORT:-41880}"

stop() { echo "ERROR: $*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || stop "run with sudo."
[[ "$HOST" =~ ^[A-Za-z0-9.-]+$ ]] || stop "give this server's public IP or domain: sudo bash install.sh 203.0.113.10"
[[ "$PORT" =~ ^[0-9]+$ ]] || stop "PORT must be a number."
[ -f "$HERE/server.js" ] || stop "server.js must be next to install.sh."

# never take over something that is already running on this server
in_use() { [ -n "$(ss -H -ln "$1" "sport = :$2")" ]; }
if [ ! -f "$CONFIG" ]; then
  ! in_use -t "$PORT" || stop "port $PORT is already in use. Choose another: sudo PORT=41999 bash install.sh $HOST"
  ! in_use -t 3478 && ! in_use -u 3478 || stop "port 3478 is in use (another TURN server?). Nothing was changed."
fi
if [ -f "$TURN_CONF" ] && ! grep -qF "$MARK" "$TURN_CONF" && grep -qE '^[[:space:]]*[^#[:space:]]' "$TURN_CONF"; then
  stop "$TURN_CONF already has your own coturn settings. Nothing was changed."
fi

echo "== Installing packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq coturn openssl >/dev/null

node_ok() { [ -x "$1" ] && [ "$("$1" -p 'process.versions.node.split(".")[0]')" -ge 18 ]; }
find_node() {
  for candidate in /usr/bin/node /usr/local/bin/node /snap/node/current/bin/node; do
    if node_ok "$candidate"; then echo "$candidate"; return 0; fi
  done
  return 1
}
if ! NODE="$(find_node)"; then
  apt-get install -y -qq nodejs >/dev/null || true
  if ! NODE="$(find_node)"; then
    echo "== This Ubuntu's Node.js is too old; installing the official Node.js snap"
    command -v snap >/dev/null || stop "install Node.js 18 or newer, then run this again."
    snap install node --classic --channel=22
    NODE="$(find_node)" || stop "could not install Node.js 18 or newer."
  fi
fi
echo "   using $NODE ($("$NODE" -v))"

echo "== Settings"
id dexter-relay >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin dexter-relay
mkdir -p "$APP" "$ETC"
install -m 644 "$HERE/server.js" "$APP/server.js"

KEY=""; TURN_SECRET=""
if [ -f "$CONFIG" ]; then
  KEY="$(sed -n 's/^RELAY_KEY=//p' "$CONFIG")"
  TURN_SECRET="$(sed -n 's/^TURN_SECRET=//p' "$CONFIG")"
fi
if [ -z "$KEY" ] || [ "${NEW_KEY:-}" = 1 ]; then
  KEY="$(openssl rand -hex 24)"
  TURN_SECRET="$(openssl rand -hex 32)"
fi
if [ ! -f "$ETC/cert.pem" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=dexter-relay" \
    -keyout "$ETC/key.pem" -out "$ETC/cert.pem" 2>/dev/null
fi

umask 027
cat > "$CONFIG" <<EOF
RELAY_HOST=$HOST
RELAY_PORT=$PORT
RELAY_KEY=$KEY
TURN_SECRET=$TURN_SECRET
TLS_CERT=$ETC/cert.pem
TLS_KEY=$ETC/key.pem
EOF
chown -R root:dexter-relay "$ETC"
chmod 750 "$ETC"
chmod 640 "$CONFIG" "$ETC/key.pem" "$ETC/cert.pem"

cat > /etc/systemd/system/dexter-relay.service <<EOF
[Unit]
Description=Dexter relay
After=network-online.target
Wants=network-online.target

[Service]
User=dexter-relay
Group=dexter-relay
EnvironmentFile=$CONFIG
ExecStart=$NODE $APP/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
MemoryMax=300M

[Install]
WantedBy=multi-user.target
EOF
chmod 644 /etc/systemd/system/dexter-relay.service

echo "== TURN server (screen video when PCs cannot connect directly)"
# on cloud servers behind NAT, coturn must be told both addresses
EXTERNAL=""
PUBLIC_IP="$(getent ahostsv4 "$HOST" | awk 'NR==1{print $1}')"
LOCAL_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.*src \([0-9.]*\).*/\1/p')"
if [ -n "$PUBLIC_IP" ] && [ -n "$LOCAL_IP" ] && ! ip -4 addr show | grep -qF "inet $PUBLIC_IP/"; then
  EXTERNAL="external-ip=$PUBLIC_IP/$LOCAL_IP"
fi
cat > "$TURN_CONF" <<EOF
$MARK
listening-port=3478
min-port=49160
max-port=49400
fingerprint
use-auth-secret
static-auth-secret=$TURN_SECRET
realm=dexter-relay
$EXTERNAL
no-tls
no-dtls
no-cli
no-multicast-peers
total-quota=100
user-quota=40
# never let the TURN server reach private or internal addresses
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=::1
denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff
EOF
chown root:turnserver "$TURN_CONF" 2>/dev/null || true
chmod 640 "$TURN_CONF"
id turnserver >/dev/null 2>&1 || chmod 644 "$TURN_CONF"
[ -f /etc/default/coturn ] && sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn

if command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; then
  echo "== Opening firewall ports (ufw)"
  ufw allow "$PORT/tcp" >/dev/null
  ufw allow 3478 >/dev/null
  ufw allow 49160:49400/udp >/dev/null
fi

echo "== Starting"
systemctl daemon-reload
systemctl enable dexter-relay coturn >/dev/null 2>&1
systemctl restart coturn dexter-relay
sleep 2
systemctl is-active --quiet dexter-relay || stop "the relay did not start. See: journalctl -u dexter-relay -n 30"
systemctl is-active --quiet coturn || stop "coturn did not start. See: journalctl -u coturn -n 30"

LINK="$(set -a; . "$CONFIG"; set +a; "$NODE" "$APP/server.js" --link)"
echo
echo "Done. The relay is running."
echo
echo "Open these ports in your VPS provider's firewall too:"
echo "   $PORT/tcp    3478/tcp    3478/udp    49160-49400/udp"
echo
echo "Your relay link (keep it private, like a password):"
echo
echo "   $LINK"
echo
echo "On the admin PC: Team board > Account & backup > Outside access, paste it and Save."

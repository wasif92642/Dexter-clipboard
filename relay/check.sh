#!/usr/bin/env bash
# Checks an installed Dexter relay and says what is wrong.  Usage: sudo bash check.sh
# Changes nothing and never prints your relay link.
CONFIG=/etc/dexter-relay/config.env
fail=0
ok()  { echo "  OK    $*"; }
bad() { echo "  FAIL  $*"; fail=1; }

[ "$(id -u)" = 0 ] || { echo "Run with sudo: sudo bash check.sh"; exit 1; }
[ -f "$CONFIG" ] || { echo "  FAIL  the relay is not installed. Run: sudo bash install.sh <public IP>"; exit 1; }
HOST="$(sed -n 's/^RELAY_HOST=//p' "$CONFIG")"
PORT="$(sed -n 's/^RELAY_PORT=//p' "$CONFIG")"

echo "Services"
for s in dexter-relay coturn; do
  if systemctl is-active --quiet "$s"; then ok "$s is running"; else bad "$s is not running. See: journalctl -u $s -n 30"; fi
done

echo "Listening ports"
if [ -n "$(ss -H -ltn "sport = :$PORT")" ]; then ok "$PORT/tcp (relay)"; else bad "nothing listens on $PORT/tcp"; fi
if [ -n "$(ss -H -ltn "sport = :3478")" ]; then ok "3478/tcp (TURN)"; else bad "nothing listens on 3478/tcp"; fi
if [ -n "$(ss -H -lun "sport = :3478")" ]; then ok "3478/udp (TURN)"; else bad "nothing listens on 3478/udp"; fi

echo "Relay answers on this server"
if command -v curl >/dev/null; then
  if curl -ksS --max-time 5 "https://127.0.0.1:$PORT/health" | grep -q '"ok":true'; then ok "health check"; else bad "no health answer on port $PORT"; fi
else
  echo "  SKIP  install curl for this check"
fi

echo "Firewall on this server"
if command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; then
  rules="$(ufw status)"
  for p in "$PORT/tcp" 3478 49160:49400/udp; do
    if echo "$rules" | grep -E "^$p([[:space:]]|/)" | grep -q ALLOW; then ok "ufw allows $p"; else bad "ufw does not allow $p. Run: sudo ufw allow $p"; fi
  done
else
  ok "ufw is not blocking (inactive)"
fi

echo
if [ "$fail" = 0 ]; then echo "This server looks good."; else echo "Fix the FAIL lines above."; fi
cat <<MSG

This cannot see your provider's firewall. Test from a Windows PC (PowerShell):
  Test-NetConnection $HOST -Port $PORT
TcpTestSucceeded : True means the port is open. False means: allow it in the
provider's control panel ($PORT/tcp, 3478/tcp and udp, 49160-49400/udp).
MSG
exit "$fail"

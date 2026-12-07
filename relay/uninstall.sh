#!/usr/bin/env bash
# Removes the Dexter relay. coturn and Node.js stay installed.
#   sudo bash uninstall.sh
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo." >&2; exit 1; }

systemctl disable --now dexter-relay 2>/dev/null || true
rm -f /etc/systemd/system/dexter-relay.service
systemctl daemon-reload
if grep -qF '# managed by dexter-relay' /etc/turnserver.conf 2>/dev/null; then
  systemctl disable --now coturn 2>/dev/null || true
  rm -f /etc/turnserver.conf
fi
rm -rf /opt/dexter-relay /etc/dexter-relay
userdel dexter-relay 2>/dev/null || true
echo "Removed. Close the firewall ports if nothing else uses them."

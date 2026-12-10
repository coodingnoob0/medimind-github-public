#!/usr/bin/env bash
# Installs the Node.js major version the app runs on, if the server doesn't
# have it yet. setup-server.sh and deploy.sh both run it, so a deploy also
# upgrades Node. Keep NODE_MAJOR in step with the Dockerfiles and CI.
# Node 24's timezone data includes British Columbia staying on daylight
# time from November 2026; older versions put Vancouver an hour off.
set -euo pipefail
NODE_MAJOR=24

if command -v node >/dev/null && node -v | grep -q "^v${NODE_MAJOR}\."; then
  exit 0
fi
echo "== Node ${NODE_MAJOR} (was $(node -v 2>/dev/null || echo 'not installed'))"
curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | sudo -E bash - >/dev/null
sudo apt-get install -y -qq nodejs >/dev/null
# PM2's daemon keeps running on the old Node until it's restarted; this
# saves the process list, restarts the daemon and brings the apps back.
if command -v pm2 >/dev/null; then
  pm2 update >/dev/null
fi
node -v

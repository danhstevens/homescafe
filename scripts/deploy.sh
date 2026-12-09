#!/usr/bin/env bash
# Deploy to the Vultr box. Usage: scripts/deploy.sh [--env]   (--env also uploads local .env)
set -euo pipefail
HOST=${DEPLOY_HOST:-homescafe}
DOMAIN=${DOMAIN:-45-77-6-101.sslip.io}
cd "$(dirname "$0")/.."

rsync -az --delete \
  --exclude /node_modules --exclude /data --exclude /.env --exclude /.git --exclude /.claude --exclude '*.sqlite*' \
  ./ "$HOST:/opt/homescafe/app/"

if [[ "${1:-}" == "--env" ]]; then
  # Straight from this machine to the server; the keys never pass through anything else.
  grep -vE '^(PUBLIC_URL|PORT|CACHE_PATH|PLACES_PATH|NODE_ENV|RENTCAST_MONTHLY_CAP|RENTCAST_CYCLE_DAY)=' .env | ssh "$HOST" 'cat > /opt/homescafe/app/.env && chmod 640 /opt/homescafe/app/.env'
fi

ssh "$HOST" DOMAIN="$DOMAIN" 'bash -s' <<'REMOTE'
set -euo pipefail
cd /opt/homescafe/app
/usr/local/bin/bun install --frozen-lockfile --production >/dev/null
sudo chgrp -R homescafe /opt/homescafe/app && sudo chmod -R g+rX /opt/homescafe/app
sed "s/__DOMAIN__/$DOMAIN/g" deploy/homescafe.service | sudo tee /etc/systemd/system/homescafe.service >/dev/null
sed "s/__DOMAIN__/$DOMAIN/g" deploy/Caddyfile | sudo tee /etc/caddy/Caddyfile >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now homescafe >/dev/null 2>&1
sudo systemctl restart homescafe
sudo systemctl reload caddy || sudo systemctl restart caddy
sleep 2
curl -fsS localhost:8787/health && echo
REMOTE
echo "Deployed: https://$DOMAIN/mcp"

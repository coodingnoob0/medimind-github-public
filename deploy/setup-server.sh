#!/usr/bin/env bash
# One-time setup of the EC2 instance (Ubuntu 24.04, ca-central-1), run from
# the cloned repo: deploy/setup-server.sh. Safe to re-run. See docs/deployment.md.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

echo "== 2 GiB swap (t3.micro has 1 GiB of RAM; builds need headroom)"
if ! swapon --show | grep -q /swapfile; then
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile >/dev/null && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

echo "== packages: Docker, Node 24, PM2, AWS CLI"
sudo apt-get update -qq
sudo apt-get install -y -qq ca-certificates curl git openssl docker.io docker-compose-v2 unzip >/dev/null
sudo usermod -aG docker "$USER"
deploy/ensure-node.sh
command -v pm2 >/dev/null || sudo npm install -g pm2 --silent
if ! command -v aws >/dev/null; then
  curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip" -o /tmp/awscliv2.zip
  (cd /tmp && unzip -q -o awscliv2.zip && sudo ./aws/install >/dev/null)
fi

echo "== secrets"
deploy/make-secrets.sh
if grep -q '^TUNNEL_TOKEN=$' deploy/secrets/compose.env; then
  echo "Add the Cloudflare tunnel token to deploy/secrets/compose.env, then re-run this script." >&2
  exit 1
fi

echo "== backend/.env"
if [ ! -f backend/.env ]; then
  source <(grep -E '^(MONGO_APP_PASSWORD|MEILI_MASTER_KEY)=' deploy/secrets/compose.env)
  rnd() { openssl rand -hex 32; }
  sed -e "s|__MONGO_APP_PASSWORD__|$MONGO_APP_PASSWORD|" -e "s|__MEILI_MASTER_KEY__|$MEILI_MASTER_KEY|" -e "s|__ROOT__|$root|g" \
    deploy/env.production.example > backend/.env
  while grep -q '__RANDOM__' backend/.env; do sed -i "0,/__RANDOM__/s//$(rnd)/" backend/.env; done
  chmod 600 backend/.env
  echo "created backend/.env"
fi
for key in MONGO_URI JWT_ACCESS_SECRET JWT_REFRESH_SECRET ADMIN_PASSWORD; do
  if ! grep -qE "^${key}=." backend/.env; then
    echo "backend/.env has no ${key}, so this script didn't create it. Move it aside" >&2
    echo "(mv backend/.env backend/.env.mine) and re-run; then copy your own values back." >&2
    exit 1
  fi
done
# Production won't start without email (provider setup links, invites).
if ! grep -qE '^RESEND_API_KEY=.' backend/.env; then
  echo "Fill in RESEND_API_KEY, MAIL_FROM, OPS_ALERT_EMAIL and BACKUP_BUCKET in backend/.env" >&2
  echo "(nano backend/.env), then re-run this script." >&2
  exit 1
fi

echo "== database, search, tunnel"
sudo deploy/compose.sh up -d
for _ in $(seq 1 30); do
  [ "$(sudo docker inspect -f '{{.State.Health.Status}}' medimind-mongo-1 2>/dev/null)" = healthy ] && break
  sleep 5
done

echo "== app"
(cd backend && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
(cd frontend && npm ci --no-audit --no-fund --loglevel=error && npm run build --silent)
pm2 startOrReload deploy/ecosystem.config.cjs --update-env
pm2 save --force >/dev/null
sudo env PATH="$PATH" pm2 startup systemd -u "$USER" --hp "$HOME" >/dev/null
deploy/healthcheck.sh
echo "Done. Admin login: ADMIN_EMAIL / ADMIN_PASSWORD in backend/.env"

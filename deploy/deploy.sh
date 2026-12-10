#!/usr/bin/env bash
# Deploy main on the server: pull, install, build the frontend, reload PM2,
# health-check through medimind.medimap.online, roll back on failure. GitHub Actions
# runs it through SSM after every push to main (.github/workflows/deploy.yml);
# it can also be run by hand on the server.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "Working tree has local changes; refusing to deploy over them." >&2
  exit 1
fi

prev="$(git rev-parse HEAD)"
git fetch --quiet origin main
git checkout --quiet main
git merge --quiet --ff-only origin/main
next="$(git rev-parse HEAD)"
echo "Deploying $(git log -1 --format='%h %s' "$next") (was ${prev:0:7})"

# Brings Node up to the version the app needs (a no-op when it's current).
deploy/ensure-node.sh

build() {
  (cd backend && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
  (cd frontend && npm ci --no-audit --no-fund --loglevel=error && npm run build --silent)
}

build
pm2 startOrReload deploy/ecosystem.config.cjs --update-env

if deploy/healthcheck.sh; then
  pm2 save --force >/dev/null
  echo "Deployed ${next:0:7}."
  exit 0
fi

echo "Health check failed. Rolling back to ${prev:0:7}." >&2
git checkout --quiet --detach "$prev"
build
pm2 startOrReload deploy/ecosystem.config.cjs --update-env
if deploy/healthcheck.sh; then
  echo "Rolled back to ${prev:0:7}. Fix main, then deploy again (this leaves a detached HEAD)." >&2
else
  echo "Rollback health check ALSO failed. Check: pm2 logs medimind; deploy/compose.sh ps" >&2
fi
exit 1

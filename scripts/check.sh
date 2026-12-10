#!/usr/bin/env bash
# Pre-merge checks, run locally before opening a pull request. GitHub
# Actions runs the same lint, tests, build and audit (.github/workflows/ci.yml)
# on every pull request and before every deploy. Runs inside the dev
# containers so results match the Node version used everywhere else.
#   scripts/check.sh          lint, tests, build, audit
#   scripts/check.sh --e2e    ...plus the Playwright end-to-end flows
set -euo pipefail
cd "$(dirname "$0")/.."
step() { printf '\n== %s\n' "$1"; }

docker compose ps --status running --services | grep -qx backend || { echo "Start the stack first: docker compose up -d" >&2; exit 1; }

step "backend: lint";   docker compose exec -T backend npm run lint --silent
step "backend: tests";  docker compose exec -T backend npm test --silent
step "backend: audit";  docker compose exec -T backend npm audit --audit-level=high
step "frontend: lint";  docker compose exec -T frontend npm run lint --silent
step "frontend: build"; docker compose exec -T frontend npm run build --silent
step "frontend: audit"; docker compose exec -T frontend npm audit --audit-level=high

if [ "${1:-}" = "--e2e" ]; then
  step "end-to-end (Playwright)"
  docker compose --profile e2e run --rm e2e
fi
printf '\nAll checks passed.\n'

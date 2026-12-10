#!/usr/bin/env bash
# docker compose for the production services, with their secrets.
#   deploy/compose.sh up -d        deploy/compose.sh ps        deploy/compose.sh logs mongo
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
exec docker compose --env-file "$dir/secrets/compose.env" -f "$dir/docker-compose.prod.yml" "$@"

#!/usr/bin/env bash
# Passes when the API answers locally with the database up over TLS and,
# if PUBLIC_HEALTHCHECK_URL is set in backend/.env, also through the
# Cloudflare tunnel. Retries for up to 60 s while the process starts.
set -uo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
public="$(grep -E '^PUBLIC_HEALTHCHECK_URL=' "$root/backend/.env" 2>/dev/null | cut -d= -f2-)"
port="$(grep -E '^PORT=' "$root/backend/.env" 2>/dev/null | cut -d= -f2-)"
local_url="http://127.0.0.1:${port:-4000}/api/health"

check() {
  body="$(curl -fsS --max-time 5 "$1" 2>/dev/null)" || return 1
  [[ "$body" == *'"db":"up"'* && "$body" == *'"dbTls":true'* ]]
}

for _ in $(seq 1 30); do
  if check "$local_url"; then
    echo "local health ok: $local_url"
    if [ -z "$public" ]; then exit 0; fi
    for _ in $(seq 1 10); do
      if check "$public"; then echo "public health ok: $public"; exit 0; fi
      sleep 3
    done
    echo "public health FAILED: $public (is cloudflared running? deploy/compose.sh ps)"
    exit 1
  fi
  sleep 2
done
echo "local health FAILED: $local_url (pm2 logs medimind --lines 50)"
exit 1

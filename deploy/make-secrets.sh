#!/usr/bin/env bash
# One-time: generates everything in deploy/secrets/ (gitignored):
#   compose.env    database and search passwords, Cloudflare tunnel token
#   mongo-keyfile  replica-set internal auth key
#   tls/           a private CA and the MongoDB server certificate
# Re-running keeps existing files, so passwords never change underneath data.
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)/secrets"
mkdir -p "$dir/tls"
umask 077
rand() { openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c "$1"; }

if [ ! -f "$dir/compose.env" ]; then
  cat > "$dir/compose.env" <<ENV
MONGO_ROOT_PASSWORD=$(rand 32)
MONGO_APP_PASSWORD=$(rand 32)
MEILI_MASTER_KEY=$(rand 40)
# From Cloudflare Zero Trust > Networks > Tunnels > your tunnel > token
TUNNEL_TOKEN=
ENV
  echo "created secrets/compose.env (add TUNNEL_TOKEN)"
fi

if [ ! -f "$dir/mongo-keyfile" ]; then
  openssl rand -base64 756 > "$dir/mongo-keyfile"
  echo "created secrets/mongo-keyfile"
fi

if [ ! -f "$dir/tls/ca.pem" ]; then
  openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj "/CN=MediMind internal CA" \
    -keyout "$dir/tls/ca.key" -out "$dir/tls/ca.pem" 2>/dev/null
  openssl req -newkey rsa:3072 -nodes -subj "/CN=localhost" \
    -keyout "$dir/tls/mongo.key" -out "$dir/tls/mongo.csr" 2>/dev/null
  printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' > "$dir/tls/ext.cnf"
  openssl x509 -req -in "$dir/tls/mongo.csr" -CA "$dir/tls/ca.pem" -CAkey "$dir/tls/ca.key" -CAcreateserial \
    -days 3650 -extfile "$dir/tls/ext.cnf" -out "$dir/tls/mongo.crt" 2>/dev/null
  cat "$dir/tls/mongo.crt" "$dir/tls/mongo.key" > "$dir/tls/mongo.pem"
  rm -f "$dir/tls/mongo.csr" "$dir/tls/ext.cnf" "$dir/tls/mongo.key" "$dir/tls/mongo.crt" "$dir/tls/ca.srl"
  echo "created secrets/tls (CA + MongoDB server certificate)"
fi

# mongod runs as uid 999 in the container and refuses a keyfile others can
# read. sudo for both steps: after the first run uid 999 owns these files, so
# a re-run as ubuntu can't chmod them.
sudo chown 999:999 "$dir/mongo-keyfile" "$dir/tls/mongo.pem"
sudo chmod 400 "$dir/mongo-keyfile" "$dir/tls/mongo.pem"
chmod 400 "$dir/tls/ca.key"
chmod 444 "$dir/tls/ca.pem"
echo "secrets ready in $dir"

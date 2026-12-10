#!/usr/bin/env bash
# Nightly MongoDB backup to S3 (technology plan §4.4, S1), in the bucket's
# region: BACKUP_REGION in backend/.env, else the instance's own region.
# Encrypted at rest by S3 (SSE, AES-256). Needs the instance IAM role to
# allow s3:PutObject on the bucket, and BACKUP_BUCKET in backend/.env.
#   crontab:  15 3 * * * /opt/medimind/deploy/backup.sh >> /var/log/medimind-backup.log 2>&1
# Also run it by hand before powering the instance off.
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
source <(grep -E '^(MONGO_ROOT_PASSWORD|MONGO_PORT)=' "$dir/secrets/compose.env")
bucket="$(grep -E '^BACKUP_BUCKET=' "$dir/../backend/.env" | cut -d= -f2- || true)"
region="$(grep -E '^BACKUP_REGION=' "$dir/../backend/.env" | cut -d= -f2- || true)"
if [ -z "$region" ]; then
  token="$(curl -fsS -m 2 -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60')"
  region="$(curl -fsS -m 2 -H "X-aws-ec2-metadata-token: $token" http://169.254.169.254/latest/meta-data/placement/region)"
fi
[ -n "$bucket" ] || { echo "BACKUP_BUCKET is not set in backend/.env" >&2; exit 1; }
port="${MONGO_PORT:-27017}"
key="medimind/$(date -u +%Y/%m/%Y-%m-%dT%H%MZ).archive.gz"

"$dir/compose.sh" exec -T mongo mongodump --quiet --archive --gzip \
  --uri "mongodb://root:${MONGO_ROOT_PASSWORD}@localhost:${port}/?authSource=admin&tls=true&tlsCAFile=/etc/mongo/tls/ca.pem&directConnection=true" \
  | aws s3 cp - "s3://${bucket}/${key}" --sse AES256 --region "$region" --only-show-errors

echo "$(date -u +%FT%TZ) backup ok: s3://${bucket}/${key}"

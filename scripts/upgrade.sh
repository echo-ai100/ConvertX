#!/usr/bin/env bash
set -euo pipefail
# Upgrade: backup DB, pull new image, recreate. Migrations run automatically via PRAGMA user_version.
cd "$(dirname "$0")/.."

STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p backups
echo "==> Backing up database before upgrade"
if [ -f data/mydb.sqlite ]; then
  # Use the 'backup' sidecar (it has sqlite3 and a writable /backups) so we get a
  # crash-consistent .backup snapshot instead of a hot `cp` that can miss the -wal file.
  if docker compose --env-file .env.production -f compose.prod.yaml exec -T backup \
      sqlite3 /data/mydb.sqlite ".backup '/backups/pre-upgrade-$STAMP.sqlite'"; then
    gzip "backups/pre-upgrade-$STAMP.sqlite"
    echo "==> Backup done: backups/pre-upgrade-$STAMP.sqlite.gz"
  else
    echo "WARNING: pre-upgrade backup via the 'backup' service failed (is it running? try 'docker compose --env-file .env.production -f compose.prod.yaml up -d backup'). Continuing upgrade WITHOUT a fresh pre-upgrade backup; the most recent daily backup in ./backups is your fallback." >&2
  fi
fi
echo "==> Pulling new image"
docker compose --env-file .env.production -f compose.prod.yaml pull app
echo "==> Recreating app"
docker compose --env-file .env.production -f compose.prod.yaml up -d app
sleep 10
docker compose --env-file .env.production -f compose.prod.yaml ps
echo "==> Upgrade complete"

#!/usr/bin/env bash
set -euo pipefail
# Upgrade: backup DB, pull new image, recreate. Migrations run automatically via PRAGMA user_version.
cd "$(dirname "$0")/.."

STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p backups
echo "==> Backing up database before upgrade"
if [ -f data/mydb.sqlite ]; then
  if docker compose -f compose.prod.yaml exec -T app sh -c "command -v sqlite3 >/dev/null 2>&1"; then
    docker compose -f compose.prod.yaml exec -T app sqlite3 /app/data/mydb.sqlite ".backup '/app/data/pre-upgrade-$STAMP.sqlite'"
  else
    cp data/mydb.sqlite "backups/pre-upgrade-$STAMP.sqlite"
  fi
  echo "==> Backup done"
fi
echo "==> Pulling new image"
docker compose -f compose.prod.yaml pull app
echo "==> Recreating app"
docker compose -f compose.prod.yaml up -d app
sleep 10
docker compose -f compose.prod.yaml ps
echo "==> Upgrade complete"

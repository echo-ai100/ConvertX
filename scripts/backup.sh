#!/bin/sh
set -eu
# Daily consistent SQLite backup with 14-day retention.
DB_PATH="${DB_PATH:-/data/mydb.sqlite}"
BACKUP_DIR="${BACKUP_DIR:-/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

mkdir -p "$BACKUP_DIR"
while true; do
  STAMP="$(date +%Y%m%d-%H%M%S)"
  OUT="$BACKUP_DIR/convertx-$STAMP.sqlite"
  if [ -f "$DB_PATH" ]; then
    if sqlite3 "$DB_PATH" ".backup '$OUT'" && gzip "$OUT"; then
      echo "[backup] wrote $OUT.gz"
      find "$BACKUP_DIR" -name 'convertx-*.sqlite.gz' -mtime +"$RETENTION_DAYS" -delete
    else
      echo "[backup] FAILED at $STAMP" >&2
    fi
  else
    echo "[backup] db not found at $DB_PATH, skipping"
  fi
  sleep 86400
done

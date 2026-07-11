#!/usr/bin/env bash
set -euo pipefail
# First-time / routine deploy. Run from the repo root on the server.
cd "$(dirname "$0")/.."

if [ ! -f .env.production ]; then
  echo "ERROR: .env.production not found. Copy .env.production.example and fill it in." >&2
  exit 1
fi
if grep -q 'JWT_SECRET=$\|JWT_SECRET=changeme\|JWT_SECRET=aLongAndSecret\|JWT_SECRET=CHANGE_ME_TO_A_LONG_RANDOM_SECRET' .env.production; then
  echo "ERROR: set a real JWT_SECRET in .env.production before deploying." >&2
  exit 1
fi

echo "==> Pulling images"
docker compose --env-file .env.production -f compose.prod.yaml pull
echo "==> Starting stack"
docker compose --env-file .env.production -f compose.prod.yaml up -d
echo "==> Waiting for health"
sleep 10
docker compose --env-file .env.production -f compose.prod.yaml ps
docker compose --env-file .env.production -f compose.prod.yaml exec -T app bun -e "fetch('http://localhost:3000/healthcheck').then(r=>r.json()).then(j=>console.log('health:',j.status)).catch(e=>{console.error(e);process.exit(1)})"
echo "==> Deploy complete"

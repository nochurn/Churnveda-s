#!/bin/sh
set -e

echo "[Churnveda] Starting production server on port ${PORT:-3000}..."

# Run database migrations if bundled migration script exists and not skipped by preDeployCommand
if [ "${SKIP_STARTUP_MIGRATE:-false}" != "true" ] && [ -f "dist/migrate.cjs" ]; then
  echo "[Churnveda] Running versioned database migrations..."
  node dist/migrate.cjs
fi

# Execute production Node server
exec node dist/server.cjs

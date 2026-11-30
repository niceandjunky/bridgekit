#!/bin/bash
# SPDX-License-Identifier: Apache-2.0

set -euo pipefail

DB_PATH="${APP_CONNECTION_STRING:-.data/app.db}"

if [[ ! -f "$DB_PATH" ]]; then
  echo "Database not found. Have you started the app with 'npm run dev'?"
  exit 1
fi

# Create a temporary file with startup commands
STARTUP_COMMANDS=$(mktemp)
trap 'rm -f "$STARTUP_COMMANDS"' EXIT

cat > "$STARTUP_COMMANDS" << 'EOF'
.mode column
.headers on

SELECT 'Connected to APP Database' as 'Status';
SELECT '' as '';
SELECT 'Useful queries:' as '';
SELECT '  SELECT * FROM triggers ORDER BY created_at DESC LIMIT 10;' as '';
SELECT '  SELECT status, COUNT(*) FROM triggers GROUP BY status;' as '';
SELECT '  SELECT * FROM triggers WHERE id = ''transaction-id-here'';' as '';
SELECT '  SELECT * FROM dedup_cache ORDER BY seen_at DESC LIMIT 10;' as '';
SELECT '  Current Poll & Sync operator queries:' as '';
SELECT '  SELECT * FROM sync_schedules ORDER BY next_due_at;' as '';
SELECT '  SELECT id, process_name, phase, attempts, lease_owner, lease_expires_at FROM sync_runs WHERE completed_at IS NULL;' as '';
SELECT '  .schema triggers' as '';
SELECT '  Structured Current/Planned operator guide: docs/technical/database-queries.md' as '';
SELECT '  .quit' as '';
EOF

sqlite3 "$DB_PATH" < "$STARTUP_COMMANDS"
sqlite3 "$DB_PATH"

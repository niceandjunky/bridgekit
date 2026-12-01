// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export type ActionStatus = 'PENDING' | 'SHIPPED' | 'FAILED' | 'PROCESSING';

export type ActionStatusDatabaseConnection = Database.Database;

const ACTION_STATUSES = ['PENDING', 'SHIPPED', 'FAILED', 'PROCESSING'] as const;

export function migrateActionsStatus(db: ActionStatusDatabaseConnection): void {
  const table = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'actions'")
    .get() as { sql: string } | undefined;

  if (!table) {
    return;
  }

  const columns = db.prepare('PRAGMA table_info(actions)').all() as Array<{
    name: string;
    dflt_value: string | null;
  }>;
  const statusColumn = columns.find((column) => column.name === 'status');

  if (!statusColumn) {
    db.exec(`
      ALTER TABLE actions
      ADD COLUMN status TEXT NOT NULL DEFAULT 'PENDING'
    `);
    return;
  }

  const hasPendingDefault =
    statusColumn.dflt_value === "'PENDING'" ||
    statusColumn.dflt_value === '"PENDING"' ||
    statusColumn.dflt_value === 'PENDING';
  if (hasPendingDefault) {
    return;
  }

  const foreignKeysEnabled = db.pragma('foreign_keys', { simple: true }) as number;
  if (foreignKeysEnabled) {
    db.pragma('foreign_keys = OFF');
  }

  db.exec('ALTER TABLE actions RENAME TO actions_status_migration_legacy');
  db.exec(`
    CREATE TABLE actions (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL UNIQUE,
      action_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      raw_payload JSON,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      logged_to_core_at TIMESTAMP,
      FOREIGN KEY (transaction_id) REFERENCES triggers(id)
    )
  `);

  db.exec(`
    INSERT INTO actions (
      id,
      transaction_id,
      action_type,
      status,
      raw_payload,
      created_at,
      logged_to_core_at
    )
    SELECT
      id,
      transaction_id,
      action_type,
      CASE
        WHEN upper(trim(COALESCE(status, ''))) IN ('PENDING', 'SHIPPED', 'FAILED', 'PROCESSING')
          THEN upper(trim(status))
        ELSE 'PENDING'
      END,
      raw_payload,
      created_at,
      logged_to_core_at
    FROM actions_status_migration_legacy
  `);

  db.exec('DROP TABLE actions_status_migration_legacy');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_actions_transaction_id
      ON actions(transaction_id)
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_actions_status
      ON actions(status)
  `);

  if (foreignKeysEnabled) {
    db.pragma('foreign_keys = ON');
  }
}

export { ACTION_STATUSES };

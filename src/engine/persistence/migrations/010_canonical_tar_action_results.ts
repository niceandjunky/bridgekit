// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

/**
 * Migration 10: Canonical TAR actions and results
 *
 * Rebuilds `actions` and `results` so one Trigger can own many Actions and
 * Results, keyed by (transaction_id, action_index). Legacy single-Action rows
 * are preserved with action_index = 0. Legacy fields are copied into the
 * canonical target payload fields before their columns are removed.
 *
 * Idempotent: each table is rebuilt only if its columns are not canonical.
 */
export function migrateCanonicalTarTables(db: Database.Database): void {
  const foreignKeysEnabled = db.pragma('foreign_keys', { simple: true }) as number;
  if (foreignKeysEnabled) {
    db.pragma('foreign_keys = OFF');
  }
  // Without this, RENAME rewrites foreign keys in other tables to the legacy name.
  db.pragma('legacy_alter_table = ON');

  try {
    db.transaction(() => {
      rebuildActionsIfNeeded(db);
      rebuildResultsIfNeeded(db);
    })();
  } finally {
    db.pragma('legacy_alter_table = OFF');
    if (foreignKeysEnabled) {
      db.pragma('foreign_keys = ON');
    }
  }
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return columns.some((c) => c.name === column);
}

function rebuildActionsIfNeeded(db: Database.Database): void {
  const expectedColumns = [
    'id',
    'transaction_id',
    'action_index',
    'target_system',
    'transformed_payload',
    'status',
    'idempotency_key',
    'created_at',
    'updated_at',
    'logged_to_core_at',
  ];
  const columns = tableColumns(db, 'actions');
  if (sameColumns(columns, expectedColumns)) {
    return;
  }

  const hasActionIndex = hasColumn(db, 'actions', 'action_index');
  const hasTargetSystem = hasColumn(db, 'actions', 'target_system');
  const hasTransformedPayload = hasColumn(db, 'actions', 'transformed_payload');
  const hasRawPayload = hasColumn(db, 'actions', 'raw_payload');
  const hasIdempotencyKey = hasColumn(db, 'actions', 'idempotency_key');
  const hasUpdatedAt = hasColumn(db, 'actions', 'updated_at');

  db.exec('ALTER TABLE actions RENAME TO actions_tar_migration_legacy');
  db.exec(`
    CREATE TABLE actions (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL,
      action_index INTEGER NOT NULL DEFAULT 0,
      target_system TEXT,
      transformed_payload JSON,
      status TEXT NOT NULL DEFAULT 'PENDING',
      idempotency_key TEXT UNIQUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      logged_to_core_at TIMESTAMP,
      UNIQUE (transaction_id, action_index),
      FOREIGN KEY (transaction_id) REFERENCES triggers(id)
    )
  `);
  db.exec(`
    INSERT INTO actions (
      id, transaction_id, action_index, target_system, transformed_payload,
      status, idempotency_key, created_at, updated_at, logged_to_core_at
    )
    SELECT
      id,
      transaction_id,
      ${hasActionIndex ? 'action_index' : '0'},
      ${hasTargetSystem ? 'target_system' : 'NULL'},
      ${hasTransformedPayload
        ? `COALESCE(transformed_payload${hasRawPayload ? ', raw_payload' : ''})`
        : (hasRawPayload ? 'raw_payload' : 'NULL')},
      status,
      ${hasIdempotencyKey ? 'idempotency_key' : 'NULL'},
      created_at,
      ${hasUpdatedAt ? 'COALESCE(updated_at, created_at)' : 'created_at'},
      logged_to_core_at
    FROM actions_tar_migration_legacy
  `);
  db.exec('DROP TABLE actions_tar_migration_legacy');

  db.exec('CREATE INDEX IF NOT EXISTS idx_actions_transaction_id ON actions(transaction_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_actions_status ON actions(status)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_actions_status_updated_at ON actions(status, updated_at)');
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS actions_set_updated_at_after_insert
    AFTER INSERT ON actions
    WHEN NEW.updated_at IS NULL
    BEGIN
      UPDATE actions SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
    END
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS actions_set_updated_at_after_status_update
    AFTER UPDATE OF status ON actions
    WHEN NEW.updated_at IS OLD.updated_at
    BEGIN
      UPDATE actions SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
    END
  `);
}

function rebuildResultsIfNeeded(db: Database.Database): void {
  const expectedColumns = [
    'id',
    'transaction_id',
    'action_index',
    'http_status',
    'response_payload',
    'status',
    'message',
    'idempotency_key',
    'created_at',
    'logged_to_core_at',
  ];
  const columns = tableColumns(db, 'results');
  if (sameColumns(columns, expectedColumns)) {
    return;
  }

  const hasActionIndex = hasColumn(db, 'results', 'action_index');
  const hasHttpStatus = hasColumn(db, 'results', 'http_status');
  const hasResponsePayload = hasColumn(db, 'results', 'response_payload');
  const hasRawPayload = hasColumn(db, 'results', 'raw_payload');
  const hasIdempotencyKey = hasColumn(db, 'results', 'idempotency_key');

  db.exec('ALTER TABLE results RENAME TO results_tar_migration_legacy');
  db.exec(`
    CREATE TABLE results (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL,
      action_index INTEGER NOT NULL DEFAULT 0,
      http_status INTEGER,
      response_payload JSON,
      status TEXT DEFAULT 'pending',
      message TEXT,
      idempotency_key TEXT UNIQUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      logged_to_core_at TIMESTAMP,
      UNIQUE (transaction_id, action_index),
      FOREIGN KEY (transaction_id) REFERENCES triggers(id)
    )
  `);
  db.exec(`
    INSERT INTO results (
      id, transaction_id, action_index, http_status, response_payload,
      status, message, idempotency_key, created_at, logged_to_core_at
    )
    SELECT
      id,
      transaction_id,
      ${hasActionIndex ? 'action_index' : '0'},
      ${hasHttpStatus ? 'http_status' : 'NULL'},
      ${hasResponsePayload
        ? `COALESCE(response_payload${hasRawPayload ? ', raw_payload' : ''})`
        : (hasRawPayload ? 'raw_payload' : 'NULL')},
      status,
      message,
      ${hasIdempotencyKey ? 'idempotency_key' : 'NULL'},
      created_at,
      logged_to_core_at
    FROM results_tar_migration_legacy
  `);
  db.exec('DROP TABLE results_tar_migration_legacy');

  db.exec('CREATE INDEX IF NOT EXISTS idx_results_transaction_id ON results(transaction_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_results_status ON results(status)');
}

function tableColumns(db: Database.Database, table: string): string[] {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
  }>;
  return columns.map((column) => column.name);
}

function sameColumns(actual: string[], expected: string[]): boolean {
  return actual.length === expected.length &&
    actual.every((column, index) => column === expected[index]);
}

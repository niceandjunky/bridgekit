import type Database from 'better-sqlite3';

/**
 * Migration 10: Canonical TAR actions and results
 *
 * Rebuilds `actions` and `results` so one Trigger can own many Actions and
 * Results, keyed by (transaction_id, action_index). Legacy single-Action rows
 * are preserved with action_index = 0. Legacy-only columns (action_type,
 * raw_payload, message, action_id) stay nullable for the shipping worker.
 *
 * Idempotent: each table is rebuilt only if it lacks action_index.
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
  if (hasColumn(db, 'actions', 'action_index')) {
    return;
  }

  db.exec('ALTER TABLE actions RENAME TO actions_tar_migration_legacy');
  db.exec(`
    CREATE TABLE actions (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL,
      action_index INTEGER NOT NULL DEFAULT 0,
      action_type TEXT,
      target_system TEXT,
      transformed_payload JSON,
      status TEXT NOT NULL DEFAULT 'PENDING',
      raw_payload JSON,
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
      id, transaction_id, action_index, action_type, status, raw_payload,
      created_at, updated_at, logged_to_core_at
    )
    SELECT
      id, transaction_id, 0, action_type, status, raw_payload,
      created_at, COALESCE(updated_at, created_at), logged_to_core_at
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
  if (hasColumn(db, 'results', 'action_index')) {
    return;
  }

  db.exec('ALTER TABLE results RENAME TO results_tar_migration_legacy');
  db.exec(`
    CREATE TABLE results (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL,
      action_index INTEGER NOT NULL DEFAULT 0,
      action_id TEXT,
      http_status INTEGER,
      response_payload JSON,
      status TEXT DEFAULT 'pending',
      message TEXT,
      raw_payload JSON,
      idempotency_key TEXT UNIQUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      logged_to_core_at TIMESTAMP,
      UNIQUE (transaction_id, action_index),
      FOREIGN KEY (transaction_id) REFERENCES triggers(id),
      FOREIGN KEY (action_id) REFERENCES actions(id)
    )
  `);
  db.exec(`
    INSERT INTO results (
      id, transaction_id, action_index, action_id, status, message, raw_payload,
      created_at, logged_to_core_at
    )
    SELECT
      id, transaction_id, 0, action_id, status, message, raw_payload,
      created_at, logged_to_core_at
    FROM results_tar_migration_legacy
  `);
  db.exec('DROP TABLE results_tar_migration_legacy');

  db.exec('CREATE INDEX IF NOT EXISTS idx_results_transaction_id ON results(transaction_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_results_status ON results(status)');
}

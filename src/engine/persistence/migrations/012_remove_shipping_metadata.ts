// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function removeShippingMetadata(db: Database.Database): void {
  const foreignKeysEnabled = db.pragma('foreign_keys', { simple: true }) as number;
  if (foreignKeysEnabled) {
    db.pragma('foreign_keys = OFF');
  }
  db.pragma('legacy_alter_table = ON');

  try {
    db.transaction(() => {
      rebuildTriggers(db);
      rebuildActions(db);
      rebuildResults(db);
    })();
  } finally {
    db.pragma('legacy_alter_table = OFF');
    if (foreignKeysEnabled) {
      db.pragma('foreign_keys = ON');
    }
  }
}

function rebuildTriggers(db: Database.Database): void {
  if (!hasShippingColumn(db, 'triggers')) {
    return;
  }

  db.exec('ALTER TABLE triggers RENAME TO triggers_shipping_migration_legacy');
  db.exec(`
    CREATE TABLE triggers (
      id TEXT PRIMARY KEY,
      source_system TEXT NOT NULL,
      event_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      raw_payload JSON NOT NULL,
      idempotency_key TEXT UNIQUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      status TEXT DEFAULT 'pending',
      processing_started_at TIMESTAMP,
      UNIQUE(source_system, source_id)
    )
  `);
  db.exec(`
    INSERT INTO triggers (
      id, source_system, event_type, source_id, raw_payload, idempotency_key,
      created_at, status, processing_started_at
    )
    SELECT
      id, source_system, event_type, source_id, raw_payload, idempotency_key,
      created_at, status, processing_started_at
    FROM triggers_shipping_migration_legacy
  `);
  db.exec('DROP TABLE triggers_shipping_migration_legacy');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_triggers_source_created
      ON triggers(source_system, created_at)
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_triggers_status ON triggers(status)');
}

function rebuildActions(db: Database.Database): void {
  if (!hasShippingColumn(db, 'actions')) {
    return;
  }

  db.exec('ALTER TABLE actions RENAME TO actions_shipping_migration_legacy');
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
      UNIQUE (transaction_id, action_index),
      FOREIGN KEY (transaction_id) REFERENCES triggers(id)
    )
  `);
  db.exec(`
    INSERT INTO actions (
      id, transaction_id, action_index, target_system, transformed_payload,
      status,
      idempotency_key, created_at, updated_at
    )
    SELECT
      id, transaction_id, action_index, target_system, transformed_payload,
      CASE WHEN upper(status) = 'SHIPPED' THEN 'PENDING' ELSE status END,
      idempotency_key, created_at, updated_at
    FROM actions_shipping_migration_legacy
  `);
  db.exec('DROP TABLE actions_shipping_migration_legacy');
  recreateActionHelpers(db);
}

function rebuildResults(db: Database.Database): void {
  if (!hasShippingColumn(db, 'results')) {
    return;
  }

  db.exec('ALTER TABLE results RENAME TO results_shipping_migration_legacy');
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
      UNIQUE (transaction_id, action_index),
      FOREIGN KEY (transaction_id) REFERENCES triggers(id)
    )
  `);
  db.exec(`
    INSERT INTO results (
      id, transaction_id, action_index, http_status, response_payload,
      status, message, idempotency_key, created_at
    )
    SELECT
      id, transaction_id, action_index, http_status, response_payload,
      status, message, idempotency_key, created_at
    FROM results_shipping_migration_legacy
  `);
  db.exec('DROP TABLE results_shipping_migration_legacy');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_results_transaction_id
      ON results(transaction_id)
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_results_status ON results(status)');
}

function hasShippingColumn(db: Database.Database, table: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`)
    .all() as Array<{ name: string }>;
  return columns.some(({ name }) =>
    name === 'logged_to_core_at' || name === 'shipped_to_core_at');
}

function recreateActionHelpers(db: Database.Database): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_actions_transaction_id
      ON actions(transaction_id)
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_actions_status ON actions(status)');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_actions_status_updated_at
      ON actions(status, updated_at)
  `);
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

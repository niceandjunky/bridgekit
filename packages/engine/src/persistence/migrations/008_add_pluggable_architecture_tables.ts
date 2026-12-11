// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function migratePluggableArchitectureTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS systems (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CHECK (enabled IN (0, 1))
    );

    CREATE TABLE IF NOT EXISTS entities (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      zod_schema JSON NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS mappings (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL,
      system_id TEXT NOT NULL,
      internal_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      identifier TEXT,
      state TEXT NOT NULL DEFAULT 'UNMAPPED',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      archived_at TIMESTAMP,
      CHECK (state IN ('UNMAPPED', 'PENDING_MANUAL_REVIEW', 'MAPPED', 'ARCHIVED')),
      UNIQUE(entity_id, system_id, internal_id, external_id),
      FOREIGN KEY (entity_id) REFERENCES entities(id),
      FOREIGN KEY (system_id) REFERENCES systems(id)
    );

    CREATE TABLE IF NOT EXISTS sync_logs (
      id TEXT PRIMARY KEY,
      system_id TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      identifier TEXT,
      payload JSON,
      sync_run_id TEXT NOT NULL,
      reconciliation_state TEXT NOT NULL DEFAULT 'UNMAPPED',
      reconciled_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CHECK (reconciliation_state IN ('UNMAPPED', 'PENDING_MANUAL_REVIEW', 'MAPPED')),
      UNIQUE(system_id, entity_id, external_id, sync_run_id),
      FOREIGN KEY (system_id) REFERENCES systems(id),
      FOREIGN KEY (entity_id) REFERENCES entities(id)
    );

    CREATE TABLE IF NOT EXISTS polling_runs (
      id TEXT PRIMARY KEY,
      system_id TEXT NOT NULL,
      entity_id TEXT,
      started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMP,
      record_count INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      status TEXT NOT NULL DEFAULT 'RUNNING',
      CHECK (status IN ('RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED')),
      FOREIGN KEY (system_id) REFERENCES systems(id),
      FOREIGN KEY (entity_id) REFERENCES entities(id)
    );

    CREATE TABLE IF NOT EXISTS reconciliation_runs (
      id TEXT PRIMARY KEY,
      source_system_id TEXT NOT NULL,
      target_system_id TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMP,
      matched_count INTEGER NOT NULL DEFAULT 0,
      unmapped_count INTEGER NOT NULL DEFAULT 0,
      pending_manual_review_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'RUNNING',
      policy_satisfied INTEGER,
      status_message TEXT,
      CHECK (status IN ('RUNNING', 'SUCCESS', 'PARTIAL')),
      CHECK (policy_satisfied IN (0, 1) OR policy_satisfied IS NULL),
      FOREIGN KEY (source_system_id) REFERENCES systems(id),
      FOREIGN KEY (target_system_id) REFERENCES systems(id),
      FOREIGN KEY (entity_id) REFERENCES entities(id)
    );

    CREATE INDEX IF NOT EXISTS idx_mappings_entity
      ON mappings(entity_id);
    CREATE INDEX IF NOT EXISTS idx_mappings_system
      ON mappings(system_id);
    CREATE INDEX IF NOT EXISTS idx_mappings_lookup
      ON mappings(entity_id, system_id, external_id);
    CREATE INDEX IF NOT EXISTS idx_sync_logs_run
      ON sync_logs(sync_run_id);
    CREATE INDEX IF NOT EXISTS idx_sync_logs_lookup
      ON sync_logs(system_id, entity_id, external_id);
    CREATE INDEX IF NOT EXISTS idx_polling_runs_system
      ON polling_runs(system_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_reconciliation_runs_entity
      ON reconciliation_runs(entity_id, started_at);
  `);
}

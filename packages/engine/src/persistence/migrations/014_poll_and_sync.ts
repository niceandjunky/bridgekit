// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function migratePollAndSync(db: Database.Database): void {
  db.transaction(() => {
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

      CREATE TABLE IF NOT EXISTS polling_runs (
        id TEXT PRIMARY KEY,
        system_id TEXT NOT NULL,
        entity_id TEXT,
        started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        completed_at TIMESTAMP,
        checkpoint JSON,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TIMESTAMP,
        diagnostics JSON,
        record_count INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        status TEXT NOT NULL DEFAULT 'RUNNING',
        CHECK (status IN ('RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED')),
        FOREIGN KEY (system_id) REFERENCES systems(id),
        FOREIGN KEY (entity_id) REFERENCES entities(id)
      );

      CREATE TABLE IF NOT EXISTS polling_pages (
        polling_run_id TEXT NOT NULL,
        page_index INTEGER NOT NULL,
        checkpoint_before JSON,
        checkpoint_after JSON,
        records JSON NOT NULL,
        committed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (polling_run_id, page_index),
        FOREIGN KEY (polling_run_id) REFERENCES polling_runs(id)
      );
    `);

    const pollingColumns = new Set(
      db.prepare('PRAGMA table_info(polling_runs)')
        .all() as Array<{ name: string }>,
    );
    const existingPollingColumns = new Set(
      Array.from(pollingColumns, (column) => column.name),
    );
    for (const [name, definition] of [
      ['checkpoint', 'JSON'],
      ['attempt_count', 'INTEGER NOT NULL DEFAULT 0'],
      ['next_attempt_at', 'TIMESTAMP'],
      ['diagnostics', 'JSON'],
    ] as const) {
      if (!existingPollingColumns.has(name)) {
        db.exec(`ALTER TABLE polling_runs ADD COLUMN ${name} ${definition}`);
      }
    }

    const legacySyncLogs = db.prepare(`
      SELECT 1
      FROM sqlite_master
      WHERE type = 'table' AND name = 'sync_logs'
    `).get();
    if (legacySyncLogs !== undefined) {
      db.exec('ALTER TABLE sync_logs RENAME TO sync_logs_before_poll_publication');
    }

    db.exec(`
      CREATE TABLE sync_logs (
        id TEXT PRIMARY KEY,
        system_id TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        external_id TEXT NOT NULL,
        identifier TEXT,
        payload JSON,
        identity_projection JSON NOT NULL,
        transfer_projection JSON NOT NULL,
        source_representation JSON NOT NULL,
        observation_metadata JSON,
        sync_run_id TEXT NOT NULL,
        polling_run_id TEXT NOT NULL,
        reconciliation_state TEXT NOT NULL DEFAULT 'UNMAPPED',
        reconciled_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CHECK (
          reconciliation_state IN (
            'UNMAPPED',
            'PENDING_MANUAL_REVIEW',
            'MAPPED'
          )
        ),
        UNIQUE(system_id, entity_id, external_id, sync_run_id),
        UNIQUE(polling_run_id, external_id),
        FOREIGN KEY (system_id) REFERENCES systems(id),
        FOREIGN KEY (entity_id) REFERENCES entities(id),
        FOREIGN KEY (polling_run_id) REFERENCES polling_runs(id)
      );

    `);

    if (legacySyncLogs !== undefined) {
      db.exec(`
        INSERT OR IGNORE INTO polling_runs (
        id, system_id, entity_id, started_at, completed_at,
        record_count, error_message, status
        )
        SELECT
          'legacy-' || hex(sync_run_id || ':' || system_id || ':' || entity_id),
          system_id,
          entity_id,
          MIN(created_at),
          MAX(created_at),
          COUNT(*),
          'Legacy Sync Logs were not verified as a complete snapshot',
          'PARTIAL'
        FROM sync_logs_before_poll_publication
        GROUP BY sync_run_id, system_id, entity_id;

        INSERT INTO sync_logs (
          id, system_id, entity_id, external_id, identifier, payload,
          identity_projection, transfer_projection, source_representation,
          observation_metadata, sync_run_id, polling_run_id,
          reconciliation_state, reconciled_at, created_at
        )
        SELECT
          legacy.id,
          legacy.system_id,
          legacy.entity_id,
          legacy.external_id,
          legacy.identifier,
          legacy.payload,
          json_object('legacyIdentifier', legacy.identifier),
          COALESCE(legacy.payload, json_object()),
          COALESCE(legacy.payload, json_object()),
          json_object('migrated', 1),
          legacy.sync_run_id,
          'legacy-' || hex(
            legacy.sync_run_id || ':' ||
            legacy.system_id || ':' || legacy.entity_id
          ),
          legacy.reconciliation_state,
          legacy.reconciled_at,
          legacy.created_at
        FROM sync_logs_before_poll_publication AS legacy;

        DROP TABLE sync_logs_before_poll_publication;
      `);
    }

    db.exec(`
      CREATE INDEX idx_sync_logs_run ON sync_logs(sync_run_id);
      CREATE INDEX idx_sync_logs_polling_run
        ON sync_logs(polling_run_id);
      CREATE INDEX idx_sync_logs_lookup
        ON sync_logs(system_id, entity_id, external_id);
    `);
  })();
}

// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function migrateSyncBootstrapAwaitingStart(
  db: Database.Database,
): void {
  const table = db.prepare(`
    SELECT sql
    FROM sqlite_master
    WHERE type = 'table' AND name = 'sync_bootstrap_runs'
  `).get() as { sql: string } | undefined;
  if (
    table?.sql.includes("'AWAITING_START'") &&
    db.pragma('table_info(sync_bootstrap_runs)').some(
      (column: { name: string; notnull: number }) =>
        column.name === 'target_system_id' && column.notnull === 0,
    )
  ) {
    return;
  }

  const foreignKeys = db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE sync_bootstrap_runs_next (
          id TEXT PRIMARY KEY,
          process_name TEXT NOT NULL,
          source_system_id TEXT NOT NULL,
          target_system_id TEXT,
          entity_id TEXT,
          sync_run_id TEXT NOT NULL,
          schedule_was_enabled INTEGER,
          source_polling_run_id TEXT,
          target_polling_run_id TEXT,
          status TEXT NOT NULL DEFAULT 'BOOTSTRAPPING',
          report JSON,
          error_message TEXT,
          started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          completed_at TIMESTAMP,
          activated_by TEXT,
          activation_reason TEXT,
          activated_source_polling_run_id TEXT,
          activated_target_polling_run_id TEXT,
          maximum_snapshot_age_ms INTEGER,
          activated_at TIMESTAMP,
          delivery_status TEXT NOT NULL DEFAULT 'PENDING',
          delivery_error TEXT,
          CHECK (
            status IN (
              'AWAITING_START',
              'BOOTSTRAPPING',
              'AWAITING_REVIEW',
              'AWAITING_ACTIVATION',
              'SUCCESS',
              'FAILED'
            )
          ),
          CHECK (
            schedule_was_enabled IS NULL OR
            schedule_was_enabled IN (0, 1)
          )
        );

        INSERT INTO sync_bootstrap_runs_next (
          id, process_name, source_system_id, target_system_id, entity_id,
          sync_run_id, schedule_was_enabled, source_polling_run_id,
          target_polling_run_id, status, report, error_message, started_at,
          completed_at, activated_by, activation_reason,
          activated_source_polling_run_id,
          activated_target_polling_run_id, maximum_snapshot_age_ms,
          activated_at, delivery_status, delivery_error
        )
        SELECT
          id, process_name, source_system_id, target_system_id, entity_id,
          sync_run_id, schedule_was_enabled, source_polling_run_id,
          target_polling_run_id, status, report, error_message, started_at,
          completed_at, activated_by, activation_reason,
          activated_source_polling_run_id,
          activated_target_polling_run_id, maximum_snapshot_age_ms,
          activated_at, delivery_status, delivery_error
        FROM sync_bootstrap_runs;

        DROP TABLE sync_bootstrap_runs;
        ALTER TABLE sync_bootstrap_runs_next
          RENAME TO sync_bootstrap_runs;

        CREATE INDEX idx_sync_bootstrap_process
          ON sync_bootstrap_runs(process_name, status, started_at);
        CREATE UNIQUE INDEX idx_sync_bootstrap_waiting_start
          ON sync_bootstrap_runs(process_name)
          WHERE status = 'AWAITING_START';
      `);
    })();
  } finally {
    db.pragma(`foreign_keys = ${foreignKeys === 1 ? 'ON' : 'OFF'}`);
  }
}

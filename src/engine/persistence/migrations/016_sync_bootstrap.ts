// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function migrateSyncBootstrap(db: Database.Database): void {
  db.transaction(() => {
    const pollingColumns = db.pragma(
      'table_info(polling_runs)',
    ) as Array<{ name: string }>;
    if (!pollingColumns.some(({ name }) => name === 'sync_run_id')) {
      db.exec('ALTER TABLE polling_runs ADD COLUMN sync_run_id TEXT');
    }
    const scheduleColumns = db.pragma(
      'table_info(sync_schedules)',
    ) as Array<{ name: string }>;
    if (!scheduleColumns.some(
      ({ name }) => name === 'bootstrap_was_enabled',
    )) {
      db.exec(`
        ALTER TABLE sync_schedules
        ADD COLUMN bootstrap_was_enabled INTEGER
      `);
    }
    const bootstrapTable = db.prepare(`
      SELECT 1
      FROM sqlite_master
      WHERE type = 'table' AND name = 'sync_bootstrap_runs'
    `).get();
    if (bootstrapTable !== undefined) {
      const bootstrapColumns = db.pragma(
        'table_info(sync_bootstrap_runs)',
      ) as Array<{ name: string }>;
      if (!bootstrapColumns.some(
        ({ name }) => name === 'schedule_was_enabled',
      )) {
        db.exec(`
          ALTER TABLE sync_bootstrap_runs
          ADD COLUMN schedule_was_enabled INTEGER
        `);
      }
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_polling_runs_snapshot_identity
        ON polling_runs(system_id, entity_id, sync_run_id, status);

      CREATE TABLE IF NOT EXISTS sync_bootstrap_runs (
        id TEXT PRIMARY KEY,
        process_name TEXT NOT NULL,
        source_system_id TEXT NOT NULL,
        target_system_id TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        sync_run_id TEXT NOT NULL,
        schedule_was_enabled INTEGER,
        source_polling_run_id TEXT,
        target_polling_run_id TEXT,
        status TEXT NOT NULL DEFAULT 'BOOTSTRAPPING',
        report JSON,
        error_message TEXT,
        started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        completed_at TIMESTAMP,
        CHECK (
          status IN (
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

      CREATE TABLE IF NOT EXISTS sync_bootstrap_outcomes (
        bootstrap_run_id TEXT NOT NULL,
        system_id TEXT NOT NULL,
        external_id TEXT NOT NULL,
        outcome TEXT NOT NULL,
        reason TEXT NOT NULL,
        candidate_ids JSON NOT NULL,
        PRIMARY KEY (bootstrap_run_id, system_id, external_id),
        CHECK (
          outcome IN (
            'AUTO_MATCH',
            'PLANNED_CREATE',
            'UNMANAGED',
            'PENDING_MANUAL_REVIEW'
          )
        ),
        FOREIGN KEY (bootstrap_run_id)
          REFERENCES sync_bootstrap_runs(id)
          ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS sync_bootstrap_review_cases (
        id TEXT PRIMARY KEY,
        bootstrap_run_id TEXT NOT NULL,
        system_id TEXT NOT NULL,
        external_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        candidate_ids JSON NOT NULL,
        state TEXT NOT NULL DEFAULT 'OPEN',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK (state IN ('OPEN', 'RESOLVED')),
        UNIQUE (bootstrap_run_id, system_id, external_id),
        FOREIGN KEY (bootstrap_run_id)
          REFERENCES sync_bootstrap_runs(id)
          ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_sync_bootstrap_process
        ON sync_bootstrap_runs(process_name, status, started_at);
      CREATE INDEX IF NOT EXISTS idx_sync_bootstrap_review_state
        ON sync_bootstrap_review_cases(state, created_at);
    `);
  })();
}

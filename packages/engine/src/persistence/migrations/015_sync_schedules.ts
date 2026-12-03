// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function migrateSyncSchedules(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS sync_schedules (
        process_name TEXT PRIMARY KEY,
        source_system TEXT NOT NULL,
        event_type TEXT NOT NULL,
        bootstrap_policy TEXT NOT NULL DEFAULT 'none',
        recurrence JSON NOT NULL,
        time_zone TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        next_due_at TIMESTAMP NOT NULL,
        last_occurrence_at TIMESTAMP,
        active_run_id TEXT,
        lease_owner TEXT,
        lease_expires_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK (enabled IN (0, 1)),
        CHECK (bootstrap_policy IN ('none', 'required-once')),
        CHECK (next_due_at > '')
      );

      CREATE TABLE IF NOT EXISTS sync_runs (
        id TEXT PRIMARY KEY,
        process_name TEXT NOT NULL,
        scheduled_occurrence_at TIMESTAMP NOT NULL,
        trigger_id TEXT NOT NULL UNIQUE,
        phase TEXT NOT NULL DEFAULT 'PENDING_POLL',
        attempts INTEGER NOT NULL DEFAULT 0,
        lease_owner TEXT,
        lease_expires_at TIMESTAMP,
        error_message TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        completed_at TIMESTAMP,
        UNIQUE(process_name, scheduled_occurrence_at),
        FOREIGN KEY (process_name) REFERENCES sync_schedules(process_name),
        FOREIGN KEY (trigger_id) REFERENCES triggers(id)
      );

      CREATE INDEX IF NOT EXISTS idx_sync_schedules_due
        ON sync_schedules(enabled, next_due_at);
      CREATE INDEX IF NOT EXISTS idx_sync_runs_active
        ON sync_runs(process_name, completed_at, lease_expires_at);
    `);
  })();
}

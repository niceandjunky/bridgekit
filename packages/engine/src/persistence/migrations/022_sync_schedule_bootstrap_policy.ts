// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function migrateSyncScheduleBootstrapPolicy(
  db: Database.Database,
): void {
  const columns = db.pragma(
    'table_info(sync_schedules)',
  ) as Array<{ name: string }>;
  if (columns.some(({ name }) => name === 'bootstrap_policy')) {
    return;
  }

  db.exec(`
    ALTER TABLE sync_schedules
    ADD COLUMN bootstrap_policy TEXT NOT NULL DEFAULT 'none'
    CHECK (bootstrap_policy IN ('none', 'required-once'))
  `);
}

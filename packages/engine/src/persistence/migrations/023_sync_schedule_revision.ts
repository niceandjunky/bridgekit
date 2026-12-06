// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function migrateSyncScheduleRevision(
  db: Database.Database,
): void {
  const columns = db.pragma(
    'table_info(sync_schedules)',
  ) as Array<{ name: string }>;
  if (columns.some(({ name }) => name === 'revision')) {
    return;
  }

  db.exec(`
    ALTER TABLE sync_schedules
    ADD COLUMN revision INTEGER NOT NULL DEFAULT 0
    CHECK (revision >= 0)
  `);
}

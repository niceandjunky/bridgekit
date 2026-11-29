// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function migrateSyncBootstrapDelivery(db: Database.Database): void {
  const columns = db.pragma(
    'table_info(sync_bootstrap_runs)',
  ) as Array<{ name: string }>;
  if (!columns.some(({ name }) => name === 'delivery_status')) {
    db.exec(`
      ALTER TABLE sync_bootstrap_runs
      ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'PENDING'
    `);
  }
  if (!columns.some(({ name }) => name === 'delivery_error')) {
    db.exec(`
      ALTER TABLE sync_bootstrap_runs
      ADD COLUMN delivery_error TEXT
    `);
  }
}

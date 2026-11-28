// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

/**
 * Migration 11: Trigger processing claim timestamp
 *
 * Adds `processing_started_at` so a Trigger left in `processing` by a crashed
 * worker can be reclaimed after a timeout.
 *
 * Idempotent: the column is added only if it is missing.
 */
export function addTriggerProcessingClaim(db: Database.Database): void {
  const columns = db.prepare('PRAGMA table_info(triggers)').all() as Array<{ name: string }>;
  if (columns.some((column) => column.name === 'processing_started_at')) {
    return;
  }
  db.exec('ALTER TABLE triggers ADD COLUMN processing_started_at TIMESTAMP');
}

// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function enforceMappedIdentityUniqueness(
  db: Database.Database,
): void {
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_mappings_one_mapped_external_record
      ON mappings(entity_id, system_id, external_id)
      WHERE state = 'MAPPED';

    CREATE UNIQUE INDEX IF NOT EXISTS idx_mappings_one_mapped_per_canonical
      ON mappings(entity_id, system_id, internal_id)
      WHERE state = 'MAPPED';
  `);
}

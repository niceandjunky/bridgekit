// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

function addColumn(
  db: Database.Database,
  table: string,
  column: string,
  definition: string,
): void {
  const columns = db.pragma(`table_info(${table})`) as Array<{
    name: string;
  }>;
  if (columns.length === 0) return;
  if (!columns.some((candidate) => candidate.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function migrateSyncGenerations(db: Database.Database): void {
  db.transaction(() => {
    addColumn(db, 'sync_logs', 'source_version_kind', 'TEXT');
    addColumn(db, 'sync_logs', 'source_version', 'TEXT');
    addColumn(db, 'desired_projections', 'source_version_kind', 'TEXT');
    addColumn(db, 'desired_projections', 'source_version', 'TEXT');
    addColumn(
      db,
      'desired_projections',
      'desire_generation',
      'INTEGER NOT NULL DEFAULT 1',
    );
    addColumn(db, 'actions', 'desire_entity_id', 'TEXT');
    addColumn(db, 'actions', 'desire_internal_id', 'TEXT');
    addColumn(db, 'actions', 'desire_source_system_id', 'TEXT');
    addColumn(db, 'actions', 'desire_source_external_id', 'TEXT');
    addColumn(db, 'actions', 'desire_target_system_id', 'TEXT');
    addColumn(db, 'actions', 'desire_generation', 'INTEGER');
    db.exec(`
      CREATE TABLE IF NOT EXISTS desire_observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_id TEXT NOT NULL,
        internal_id TEXT,
        source_system_id TEXT NOT NULL,
        source_external_id TEXT NOT NULL,
        target_system_id TEXT NOT NULL,
        source_version_kind TEXT,
        source_version TEXT,
        observed_at TIMESTAMP NOT NULL,
        complete_snapshot INTEGER NOT NULL,
        desired_signature TEXT NOT NULL,
        generation INTEGER NOT NULL DEFAULT 1,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK (complete_snapshot IN (0, 1)),
        CHECK (
          (source_version_kind IS NULL AND source_version IS NULL)
          OR (
            source_version_kind IN ('timestamp', 'integer')
            AND source_version IS NOT NULL
          )
        ),
        UNIQUE (
          entity_id,
          source_system_id,
          source_external_id,
          target_system_id
        )
      );
      CREATE INDEX IF NOT EXISTS idx_desire_observations_internal
        ON desire_observations(
          entity_id, internal_id, target_system_id, generation
        );
      CREATE INDEX IF NOT EXISTS idx_actions_desire_generation
        ON actions(
          desire_entity_id,
          desire_source_system_id,
          desire_source_external_id,
          desire_target_system_id,
          desire_generation,
          status
        );
    `);
  })();
}

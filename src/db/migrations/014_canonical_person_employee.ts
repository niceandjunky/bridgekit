// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function materialiseCanonicalPersonEmployee(
  db: Database.Database,
): void {
  const mappingColumns = new Set(
    (db.prepare('PRAGMA table_info(mappings)').all() as Array<{ name: string }>)
      .map(({ name }) => name),
  );
  const select = (column: string, fallback: string): string =>
    mappingColumns.has(column) ? column : fallback;
  const createdAt = select('created_at', 'CURRENT_TIMESTAMP');
  const updatedAt = select('updated_at', createdAt);
  const archivedAt = select('archived_at', 'NULL');
  const needsLegacyRegistry =
    !mappingColumns.has('entity_id') || !mappingColumns.has('system_id');

  if (needsLegacyRegistry) {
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
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('entity-employee', 'Employee', '{}')
      ON CONFLICT(id) DO NOTHING;
      INSERT INTO systems (id, name, type)
      VALUES ('system-learning', 'Learning', 'legacy')
      ON CONFLICT(id) DO NOTHING;
    `);
  }

  db.exec(`
    ALTER TABLE mappings RENAME TO mappings_before_canonical_identities;

    CREATE TABLE mappings (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL,
      system_id TEXT NOT NULL,
      internal_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      identifier TEXT,
      state TEXT NOT NULL DEFAULT 'UNMAPPED',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      archived_at TIMESTAMP,
      CHECK (state IN ('UNMAPPED', 'PENDING_MANUAL_REVIEW', 'MAPPED', 'ARCHIVED')),
      FOREIGN KEY (entity_id) REFERENCES entities(id),
      FOREIGN KEY (system_id) REFERENCES systems(id)
    );
  `);

  db.exec(`
    INSERT INTO mappings (
      id, entity_id, system_id, internal_id, external_id, identifier,
      state, created_at, updated_at, archived_at
    )
    SELECT
      id,
      ${select('entity_id', "'entity-employee'")},
      ${select('system_id', "'system-learning'")},
      internal_id,
      external_id,
      ${select('identifier', 'NULL')},
      ${select('state', "'MAPPED'")},
      ${createdAt},
      ${updatedAt},
      CASE
        WHEN ${select('state', "'MAPPED'")} = 'ARCHIVED'
          THEN COALESCE(${archivedAt}, ${updatedAt}, ${createdAt})
      END
    FROM mappings_before_canonical_identities;

    DROP TABLE mappings_before_canonical_identities;
  `);

  db.exec(`
    CREATE INDEX idx_mappings_entity ON mappings(entity_id);
    CREATE INDEX idx_mappings_system ON mappings(system_id);
    CREATE INDEX idx_mappings_lookup
      ON mappings(entity_id, system_id, external_id);
    CREATE UNIQUE INDEX idx_mappings_one_mapped_external_record
      ON mappings(entity_id, system_id, external_id)
      WHERE state = 'MAPPED';
    CREATE UNIQUE INDEX idx_mappings_one_mapped_per_canonical
      ON mappings(entity_id, system_id, internal_id)
      WHERE state = 'MAPPED';

    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY,
      first_name TEXT,
      last_name TEXT,
      email TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      person_id TEXT NOT NULL,
      manager_employee_id TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP,
      FOREIGN KEY (person_id) REFERENCES people(id),
      FOREIGN KEY (manager_employee_id) REFERENCES employees(id)
    );

    CREATE INDEX IF NOT EXISTS idx_people_email
      ON people(email)
      WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_employees_person
      ON employees(person_id)
      WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_employees_manager
      ON employees(manager_employee_id)
      WHERE deleted_at IS NULL;
  `);
}

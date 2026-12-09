// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
  EntityPersistenceDatabase,
} from '@niceandjunky/bridgekit-engine';

export function addCanonicalEmployeeId(
  db: EntityPersistenceDatabase | AsyncEntityPersistenceDatabase,
): void | Promise<void> {
  if ('execute' in db) {
    return addCanonicalEmployeeIdAsync(db);
  }
  const columns = db.prepare('PRAGMA table_info(employees)').all() as Array<{
    name: string;
  }>;
  if (columns.some(({ name }) => name === 'employee_id')) {
    return;
  }
  db.exec(`
    ALTER TABLE employees RENAME TO employees_before_canonical_employee_id;

    CREATE TABLE employees (
      id TEXT PRIMARY KEY,
      employee_id TEXT,
      person_id TEXT NOT NULL,
      manager_employee_id TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP,
      FOREIGN KEY (person_id) REFERENCES people(id),
      FOREIGN KEY (manager_employee_id) REFERENCES employees(id)
    );

    INSERT INTO employees (
      id, person_id, manager_employee_id,
      created_at, updated_at, deleted_at
    )
    SELECT
      id, person_id, manager_employee_id,
      created_at, updated_at, deleted_at
    FROM employees_before_canonical_employee_id;

    DROP TABLE employees_before_canonical_employee_id;

    CREATE INDEX idx_employees_person
      ON employees(person_id)
      WHERE deleted_at IS NULL;
    CREATE INDEX idx_employees_manager
      ON employees(manager_employee_id)
      WHERE deleted_at IS NULL;
  `);
}

async function addCanonicalEmployeeIdAsync(
  db: AsyncEntityPersistenceDatabase,
): Promise<void> {
  const columns = await db.execute<{ name: string }>(
    'PRAGMA table_info(employees)',
  );
  if (columns.rows.some(({ name }) => name === 'employee_id')) return;
  await db.execute(
    'ALTER TABLE employees RENAME TO employees_before_canonical_employee_id',
  );
  await db.execute(`
    CREATE TABLE employees (
      id TEXT PRIMARY KEY,
      employee_id TEXT,
      person_id TEXT NOT NULL,
      manager_employee_id TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP,
      FOREIGN KEY (person_id) REFERENCES people(id),
      FOREIGN KEY (manager_employee_id) REFERENCES employees(id)
    )
  `);
  await db.execute(`
    INSERT INTO employees (
      id, person_id, manager_employee_id,
      created_at, updated_at, deleted_at
    )
    SELECT
      id, person_id, manager_employee_id,
      created_at, updated_at, deleted_at
    FROM employees_before_canonical_employee_id
  `);
  await db.execute('DROP TABLE employees_before_canonical_employee_id');
  await db.execute(`
    CREATE INDEX idx_employees_person
      ON employees(person_id)
      WHERE deleted_at IS NULL
  `);
  await db.execute(`
    CREATE INDEX idx_employees_manager
      ON employees(manager_employee_id)
      WHERE deleted_at IS NULL
  `);
}

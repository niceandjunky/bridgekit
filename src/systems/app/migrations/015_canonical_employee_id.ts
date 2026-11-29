// SPDX-License-Identifier: Apache-2.0
import type {
  EntityPersistenceDatabase,
} from '../../../engine/contracts/entity-persistence.js';

export function addCanonicalEmployeeId(
  db: EntityPersistenceDatabase,
): void {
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

// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type {
  ContractRegistry,
} from '../../src/contracts/contract-registry.js';
import {
  createEntityPersistenceContribution,
  type EntityDeliveryStateInput,
  type EntityMaterializationContext,
  type EntityMaterializationIntent,
  type EntityPersistenceDatabase,
  type EntityRepository,
} from '../../src/contracts/entity-persistence.js';

export interface PersonProjection {
  readonly firstName?: string | null;
  readonly lastName?: string | null;
  readonly email?: string | null;
}

export interface CanonicalPerson extends Required<PersonProjection> {
  readonly id: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface EmployeeProjection {
  readonly employeeId?: string | null;
  readonly personId: string;
  readonly managerEmployeeId?: string | null;
}

export interface CanonicalEmployee {
  readonly id: string;
  readonly employeeId: string | null;
  readonly personId: string;
  readonly managerEmployeeId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

interface PersonRow {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface EmployeeRow {
  id: string;
  employee_id: string | null;
  person_id: string;
  manager_employee_id: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

const personRepository: EntityRepository<
  CanonicalPerson,
  PersonProjection
> = {
  create(database, projection) {
    const sqlite = fixtureDatabase(database);
    const id = randomUUID();
    sqlite.prepare(`
      INSERT INTO people (id, first_name, last_name, email)
      VALUES (?, ?, ?, ?)
    `).run(
      id,
      projection.firstName ?? null,
      projection.lastName ?? null,
      projection.email ?? null,
    );
    const record = personRepository.load(database, id);
    if (record === null) throw new Error(`Created Person ${id} could not be loaded`);
    return record;
  },
  load(database, id) {
    const row = fixtureDatabase(database).prepare(`
      SELECT
        id, first_name, last_name, email,
        created_at, updated_at, deleted_at
      FROM people
      WHERE id = ?
    `).get(id) as PersonRow | undefined;
    return row === undefined ? null : {
      id: row.id,
      firstName: row.first_name,
      lastName: row.last_name,
      email: row.email,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    };
  },
  update(database, id, projection) {
    const updated = fixtureDatabase(database).prepare(`
      UPDATE people
      SET
        first_name = CASE WHEN ? = 1 THEN ? ELSE first_name END,
        last_name = CASE WHEN ? = 1 THEN ? ELSE last_name END,
        email = CASE WHEN ? = 1 THEN ? ELSE email END,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `).run(
      'firstName' in projection ? 1 : 0,
      projection.firstName ?? null,
      'lastName' in projection ? 1 : 0,
      projection.lastName ?? null,
      'email' in projection ? 1 : 0,
      projection.email ?? null,
      id,
    ) as { changes: number };
    if (updated.changes === 0) {
      throw new Error(`Active Person ${id} was not found`);
    }
  },
  softDelete(database, id) {
    const sqlite = fixtureDatabase(database);
    sqlite.transaction(() => {
      const referenced = sqlite.prepare(`
        SELECT 1
        WHERE EXISTS (
          SELECT 1 FROM employees
          WHERE person_id = ? AND deleted_at IS NULL
        ) OR EXISTS (
          SELECT 1 FROM mappings
          WHERE entity_id = 'entity-person'
            AND internal_id = ? AND state = 'MAPPED'
        )
        LIMIT 1
      `).get(id, id);
      if (referenced !== undefined) {
        throw identityConstraintViolation(
          `Person ${id} still has an active role or System Mapping`,
        );
      }
      const deleted = sqlite.prepare(`
        UPDATE people
        SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND deleted_at IS NULL
      `).run(id) as { changes: number };
      if (deleted.changes === 0) {
        throw new Error(`Active Person ${id} was not found`);
      }
    })();
  },
};

const employeeRepository: EntityRepository<
  CanonicalEmployee,
  EmployeeProjection,
  Partial<EmployeeProjection>
> & {
  persistDeliveryState(
    database: unknown,
    input: EntityDeliveryStateInput,
  ): boolean;
} = {
  create(database, projection) {
    const sqlite = fixtureDatabase(database);
    assertActivePerson(sqlite, projection.personId);
    if (
      projection.managerEmployeeId !== undefined &&
      projection.managerEmployeeId !== null
    ) {
      assertActiveEmployee(sqlite, projection.managerEmployeeId);
    }
    const id = randomUUID();
    sqlite.prepare(`
      INSERT INTO employees (
        id, employee_id, person_id, manager_employee_id
      ) VALUES (?, ?, ?, ?)
    `).run(
      id,
      normaliseEmployeeId(projection.employeeId),
      projection.personId,
      projection.managerEmployeeId ?? null,
    );
    const record = employeeRepository.load(database, id);
    if (record === null) {
      throw new Error(`Created Employee ${id} could not be loaded`);
    }
    return record;
  },
  load(database, id) {
    const row = fixtureDatabase(database).prepare(`
      SELECT
        id, employee_id, person_id, manager_employee_id,
        created_at, updated_at, deleted_at
      FROM employees
      WHERE id = ?
    `).get(id) as EmployeeRow | undefined;
    return row === undefined ? null : {
      id: row.id,
      employeeId: row.employee_id,
      personId: row.person_id,
      managerEmployeeId: row.manager_employee_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    };
  },
  update(database, id, projection) {
    const sqlite = fixtureDatabase(database);
    if (projection.personId !== undefined) {
      assertActivePerson(sqlite, projection.personId);
    }
    if (
      projection.managerEmployeeId !== undefined &&
      projection.managerEmployeeId !== null
    ) {
      assertActiveEmployee(sqlite, projection.managerEmployeeId);
    }
    const updated = sqlite.prepare(`
      UPDATE employees
      SET
        employee_id = CASE WHEN ? = 1 THEN ? ELSE employee_id END,
        person_id = CASE WHEN ? = 1 THEN ? ELSE person_id END,
        manager_employee_id = CASE WHEN ? = 1 THEN ?
          ELSE manager_employee_id END,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `).run(
      'employeeId' in projection ? 1 : 0,
      normaliseEmployeeId(projection.employeeId),
      'personId' in projection ? 1 : 0,
      projection.personId ?? null,
      'managerEmployeeId' in projection ? 1 : 0,
      projection.managerEmployeeId ?? null,
      id,
    ) as { changes: number };
    if (updated.changes === 0) {
      throw new Error(`Active Employee ${id} was not found`);
    }
  },
  softDelete(database, id) {
    const sqlite = fixtureDatabase(database);
    sqlite.transaction(() => {
      const referenced = sqlite.prepare(`
        SELECT 1
        WHERE EXISTS (
          SELECT 1 FROM employees
          WHERE manager_employee_id = ? AND deleted_at IS NULL
        ) OR EXISTS (
          SELECT 1 FROM mappings
          WHERE entity_id = 'entity-employee'
            AND internal_id = ? AND state = 'MAPPED'
        )
        LIMIT 1
      `).get(id, id);
      if (referenced !== undefined) {
        throw identityConstraintViolation(
          `Employee ${id} still has an active role or System Mapping`,
        );
      }
      const deleted = sqlite.prepare(`
        UPDATE employees
        SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND deleted_at IS NULL
      `).run(id) as { changes: number };
      if (deleted.changes === 0) {
        throw new Error(`Active Employee ${id} was not found`);
      }
    })();
  },
  persistDeliveryState(database, input) {
    if (input.operation !== 'learning.deactivateEmployee') return false;
    if (
      input.sourceSystem === undefined ||
      input.sourceExternalId === undefined
    ) {
      throw new Error(
        'APP_CLIENT: Deactivation requires source mapping identity',
      );
    }
    finalizeEmployeeAbsence(fixtureDatabase(database), {
      internalId: input.internalId,
      sourceExternalId: input.sourceExternalId,
      targetExternalId: input.externalId,
    });
    return true;
  },
};

export const fixtureEntityPersistence =
  createEntityPersistenceContribution({
    repositories: [
      {
        name: 'PersonRepository',
        entity: 'Person',
        repository: personRepository,
      },
      {
        name: 'EmployeeRepository',
        entity: 'Employee',
        repository: employeeRepository,
      },
    ],
    mappingSystemIds: {
      hr: 'system-hr',
      learning: 'system-learning',
    },
    migrations: [
      {
        name: 'canonical-person-employee',
        adoptedEngineVersion: 14,
        apply: materialiseIdentityTables,
        validate: (database, registry) => {
          validateIdentitySchema(
            database,
            registry as ContractRegistry,
          );
        },
      },
      {
        name: 'canonical-employee-id',
        dependsOn: ['canonical-person-employee'],
        apply: addEmployeeId,
      },
      {
        name: 'canonical-person-employee-system-registry',
        dependsOn: ['canonical-person-employee'],
        apply: seedFixtureRegistry,
      },
      {
        name: 'canonical-employee-desired-projections',
        dependsOn: [
          'canonical-person-employee',
          'canonical-employee-id',
        ],
        apply: createDesiredProjections,
      },
      {
        name: 'canonical-employee-delivered-projections',
        dependsOn: ['canonical-employee-desired-projections'],
        apply: addDeliveredProjections,
      },
    ],
    materializers: [
      {
        name: 'FixtureEmployeeMaterializer',
        entity: 'Employee',
        entityId: 'entity-employee',
        materialize: materializeEmployee,
      },
    ],
  });

export function updateCanonicalEmployeeProjection(
  database: EntityPersistenceDatabase,
  internalId: string,
  projection: Readonly<Record<string, unknown>>,
): void {
  const employee = employeeRepository.load(database, internalId);
  if (employee === null) {
    throw new Error(`Active Employee ${internalId} was not found`);
  }
  personRepository.update(database, employee.personId, {
    ...(typeof projection.firstName === 'string'
      ? { firstName: projection.firstName }
      : {}),
    ...(typeof projection.lastName === 'string'
      ? { lastName: projection.lastName }
      : {}),
    ...(typeof projection.email === 'string'
      ? { email: projection.email }
      : {}),
  });
  employeeRepository.update(database, internalId, {
    ...(typeof projection.employeeId === 'string'
      ? { employeeId: projection.employeeId }
      : {}),
  });
}

function materialiseIdentityTables(
  database: EntityPersistenceDatabase,
): void {
  rebuildMappings(database);
  database.exec(`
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
      employee_id TEXT,
      person_id TEXT NOT NULL,
      manager_employee_id TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP,
      FOREIGN KEY (person_id) REFERENCES people(id),
      FOREIGN KEY (manager_employee_id) REFERENCES employees(id)
    );
    CREATE INDEX IF NOT EXISTS idx_people_email
      ON people(email) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_employees_person
      ON employees(person_id) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_employees_manager
      ON employees(manager_employee_id) WHERE deleted_at IS NULL;
  `);
}

function addEmployeeId(database: EntityPersistenceDatabase): void {
  const columns = database.prepare('PRAGMA table_info(employees)').all() as
    Array<{ name: string }>;
  if (columns.some(({ name }) => name === 'employee_id')) return;
  database.exec(`
    ALTER TABLE employees RENAME TO employees_before_employee_id;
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
      id, person_id, manager_employee_id, created_at, updated_at, deleted_at
    )
    SELECT
      id, person_id, manager_employee_id, created_at, updated_at, deleted_at
    FROM employees_before_employee_id;
    DROP TABLE employees_before_employee_id;
  `);
}

function seedFixtureRegistry(database: EntityPersistenceDatabase): void {
  database.exec(`
    INSERT INTO systems (id, name, type, enabled)
    VALUES ('system-hr', 'Fixture Source', 'postgres', 1)
    ON CONFLICT(id) DO NOTHING;
    INSERT INTO systems (id, name, type, enabled)
    VALUES ('system-learning', 'Fixture Target', 'mysql', 1)
    ON CONFLICT(id) DO NOTHING;
    INSERT INTO entities (id, name, zod_schema)
    VALUES ('entity-person', 'Person', '{}')
    ON CONFLICT(id) DO NOTHING;
    INSERT INTO entities (id, name, zod_schema)
    VALUES ('entity-employee', 'Employee', '{}')
    ON CONFLICT(id) DO NOTHING;

    UPDATE results
    SET
      status = 'RETRY_PENDING',
      message = 'MAPPING_PERSISTENCE: retry pending after APP registry repair'
    WHERE EXISTS (
      SELECT 1
      FROM actions
      WHERE actions.transaction_id = results.transaction_id
        AND actions.action_index = results.action_index
        AND actions.status = 'FAILED'
        AND actions.delivery_phase = 'MAPPING_PERSISTENCE'
        AND actions.delivery_completed_at IS NOT NULL
        AND actions.delivery_external_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM action_delivery_attempts
          WHERE action_delivery_attempts.action_id = actions.id
            AND action_delivery_attempts.phase = 'MAPPING_PERSISTENCE'
            AND action_delivery_attempts.status = 'FAILED'
            AND action_delivery_attempts.message LIKE '%FOREIGN KEY constraint failed%'
        )
    );

    UPDATE actions
    SET
      status = 'PENDING',
      delivery_error = NULL,
      updated_at = CURRENT_TIMESTAMP
    WHERE status = 'FAILED'
      AND delivery_phase = 'MAPPING_PERSISTENCE'
      AND delivery_completed_at IS NOT NULL
      AND delivery_external_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM action_delivery_attempts
        WHERE action_delivery_attempts.action_id = actions.id
          AND action_delivery_attempts.phase = 'MAPPING_PERSISTENCE'
          AND action_delivery_attempts.status = 'FAILED'
          AND action_delivery_attempts.message LIKE '%FOREIGN KEY constraint failed%'
      );
  `);
}

function rebuildMappings(database: EntityPersistenceDatabase): void {
  const columns = new Set(
    (database.prepare('PRAGMA table_info(mappings)').all() as
      Array<{ name: string }>).map(({ name }) => name),
  );
  const fallback = (column: string, value: string): string =>
    columns.has(column) ? column : value;
  const createdAt = fallback('created_at', 'CURRENT_TIMESTAMP');
  const updatedAt = fallback('updated_at', createdAt);
  const archivedAt = fallback('archived_at', 'NULL');
  const needsRegistry = !columns.has('entity_id') || !columns.has('system_id');
  if (needsRegistry) {
    database.exec(`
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
      VALUES ('system-learning', 'Fixture Target', 'legacy')
      ON CONFLICT(id) DO NOTHING;
    `);
  }
  database.exec(`
    ALTER TABLE mappings RENAME TO mappings_before_fixture_migration;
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
      CHECK (
        state IN (
          'UNMAPPED',
          'PENDING_MANUAL_REVIEW',
          'MAPPED',
          'ARCHIVED'
        )
      ),
      FOREIGN KEY (entity_id) REFERENCES entities(id),
      FOREIGN KEY (system_id) REFERENCES systems(id)
    );
    INSERT INTO mappings (
      id, entity_id, system_id, internal_id, external_id, identifier,
      state, created_at, updated_at, archived_at
    )
    SELECT
      id,
      ${fallback('entity_id', "'entity-employee'")},
      ${fallback('system_id', "'system-learning'")},
      internal_id,
      external_id,
      ${fallback('identifier', 'NULL')},
      ${fallback('state', "'MAPPED'")},
      ${createdAt},
      ${updatedAt},
      CASE
        WHEN ${fallback('state', "'MAPPED'")} = 'ARCHIVED'
          THEN COALESCE(${archivedAt}, ${updatedAt}, ${createdAt})
      END
    FROM mappings_before_fixture_migration;
    DROP TABLE mappings_before_fixture_migration;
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
  `);
}

function createDesiredProjections(
  database: EntityPersistenceDatabase,
): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS desired_projections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL,
      internal_id TEXT NOT NULL,
      source_system_id TEXT NOT NULL,
      source_external_id TEXT NOT NULL,
      target_system_id TEXT NOT NULL,
      projection JSON NOT NULL,
      source_present INTEGER NOT NULL,
      polling_run_id TEXT NOT NULL,
      delivered_projection JSON,
      delivered_at TIMESTAMP,
      source_version_kind TEXT,
      source_version TEXT,
      desire_generation INTEGER NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CHECK (source_present IN (0, 1)),
      UNIQUE (
        entity_id, source_system_id, target_system_id, internal_id
      ),
      UNIQUE (
        entity_id, source_system_id, target_system_id, source_external_id
      ),
      FOREIGN KEY (source_system_id) REFERENCES systems(id),
      FOREIGN KEY (target_system_id) REFERENCES systems(id),
      FOREIGN KEY (entity_id) REFERENCES entities(id),
      FOREIGN KEY (polling_run_id) REFERENCES polling_runs(id)
    );
  `);
}

function addDeliveredProjections(
  database: EntityPersistenceDatabase,
): void {
  const columns = database.prepare(
    'PRAGMA table_info(desired_projections)',
  ).all() as Array<{ name: string }>;
  if (!columns.some(({ name }) => name === 'delivered_projection')) {
    database.exec(`
      ALTER TABLE desired_projections
      ADD COLUMN delivered_projection JSON
    `);
  }
  if (!columns.some(({ name }) => name === 'delivered_at')) {
    database.exec(`
      ALTER TABLE desired_projections
      ADD COLUMN delivered_at TIMESTAMP
    `);
  }
}

function validateIdentitySchema(
  database: EntityPersistenceDatabase,
  registry: ContractRegistry,
): void {
  validateTable(
    database,
    registry.getCanonicalEntity('Person').tableName,
    ['id', 'first_name', 'last_name', 'email', 'created_at', 'updated_at', 'deleted_at'],
    [],
  );
  validateTable(
    database,
    registry.getCanonicalEntity('Employee').tableName,
    [
      'id',
      'employee_id',
      'person_id',
      'manager_employee_id',
      'created_at',
      'updated_at',
      'deleted_at',
    ],
    [
      { from: 'person_id', table: 'people' },
      { from: 'manager_employee_id', table: 'employees' },
    ],
  );
}

function validateTable(
  database: EntityPersistenceDatabase,
  table: string,
  expectedColumns: readonly string[],
  expectedForeignKeys: readonly { from: string; table: string }[],
): void {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as
    Array<{ name: string; pk: number; notnull: number }>;
  if (
    columns.length !== expectedColumns.length ||
    columns.some(({ name }, index) => name !== expectedColumns[index])
  ) {
    throw new Error(
      `APP schema drift for ${table}: expected columns ` +
        expectedColumns.join(', '),
    );
  }
  if (columns.find(({ name }) => name === 'id')?.pk !== 1) {
    throw new Error(`APP schema drift for ${table}: id must be a primary key`);
  }
  for (const required of ['created_at', 'updated_at']) {
    if (
      columns.find(({ name }) => name === required)?.notnull !== 1
    ) {
      throw new Error(
        `APP schema drift for ${table}: ${required} must be NOT NULL`,
      );
    }
  }
  const foreignKeys = database.prepare(
    `PRAGMA foreign_key_list(${table})`,
  ).all() as Array<{ from: string; table: string; to: string }>;
  for (const expected of expectedForeignKeys) {
    if (!foreignKeys.some((actual) =>
      actual.from === expected.from &&
      actual.table === expected.table &&
      actual.to === 'id'
    )) {
      throw new Error(
        `APP schema drift for ${table}: missing foreign key ${expected.from}`,
      );
    }
  }
}

function materializeEmployee(
  intent: EntityMaterializationIntent,
  context: EntityMaterializationContext,
): { internalId: string } {
  const person = context.repositoriesByEntity.get('Person') as
    | typeof personRepository
    | undefined;
  const employee = context.repositoriesByEntity.get('Employee') as
    | typeof employeeRepository
    | undefined;
  if (person === undefined || employee === undefined) {
    throw new Error(
      'Person and Employee repositories are required for materialization',
    );
  }
  if (!isPersonProjection(intent.person)) {
    throw new Error('Employee materialization requires a Person projection');
  }
  const database = fixtureDatabase(context.database);
  seedFixtureRegistry(database);
  const createdPerson = person.create(database, intent.person);
  const createdEmployee = employee.create(database, {
    employeeId: typeof intent.employeeId === 'string'
      ? intent.employeeId
      : undefined,
    personId: createdPerson.id,
    managerEmployeeId: typeof intent.managerEmployeeId === 'string'
      ? intent.managerEmployeeId
      : undefined,
  });
  return { internalId: createdEmployee.id };
}

function finalizeEmployeeAbsence(
  database: EntityPersistenceDatabase,
  input: {
    internalId: string;
    sourceExternalId: string;
    targetExternalId: string;
  },
): void {
  database.transaction(() => {
    const desired = database.prepare(`
      SELECT 1
      FROM desired_projections
      WHERE entity_id = 'entity-employee'
        AND internal_id = ?
        AND source_system_id = 'system-hr'
        AND source_external_id = ?
        AND target_system_id = 'system-learning'
        AND source_present = 0
    `).get(input.internalId, input.sourceExternalId);
    if (desired === undefined) {
      throw new Error(
        `Employee ${input.internalId} is not in a delivered-absence state`,
      );
    }
    const archive = database.prepare(`
      UPDATE mappings
      SET state = 'ARCHIVED',
          archived_at = COALESCE(archived_at, CURRENT_TIMESTAMP),
          updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = 'entity-employee'
        AND internal_id = ?
        AND system_id = ?
        AND external_id = ?
        AND state = 'MAPPED'
    `);
    archive.run(input.internalId, 'system-hr', input.sourceExternalId);
    archive.run(
      input.internalId,
      'system-learning',
      input.targetExternalId,
    );
    database.prepare(`
      UPDATE desired_projections
      SET delivered_projection = NULL,
          delivered_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = 'entity-employee'
        AND internal_id = ?
        AND source_system_id = 'system-hr'
        AND source_external_id = ?
        AND target_system_id = 'system-learning'
        AND source_present = 0
    `).run(input.internalId, input.sourceExternalId);
    const remaining = database.prepare(`
      SELECT 1
      FROM mappings
      WHERE entity_id = 'entity-employee'
        AND internal_id = ?
        AND state = 'MAPPED'
      UNION ALL
      SELECT 1
      FROM employees
      WHERE manager_employee_id = ? AND deleted_at IS NULL
      LIMIT 1
    `).get(input.internalId, input.internalId);
    if (remaining !== undefined) return;
    const employee = database.prepare(`
      SELECT person_id
      FROM employees
      WHERE id = ? AND deleted_at IS NULL
    `).get(input.internalId) as { person_id: string } | undefined;
    if (employee === undefined) return;
    database.prepare(`
      UPDATE employees
      SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `).run(input.internalId);
    database.prepare(`
      UPDATE people
      SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM employees
          WHERE person_id = people.id AND deleted_at IS NULL
        )
    `).run(employee.person_id);
  })();
}

function assertActivePerson(
  database: EntityPersistenceDatabase,
  id: string,
): void {
  if (database.prepare(`
    SELECT 1 FROM people WHERE id = ? AND deleted_at IS NULL
  `).get(id) === undefined) {
    throw identityConstraintViolation(`Active Person ${id} was not found`);
  }
}

function assertActiveEmployee(
  database: EntityPersistenceDatabase,
  id: string,
): void {
  if (database.prepare(`
    SELECT 1 FROM employees WHERE id = ? AND deleted_at IS NULL
  `).get(id) === undefined) {
    throw identityConstraintViolation(`Active Employee ${id} was not found`);
  }
}

function isPersonProjection(value: unknown): value is PersonProjection {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const projection = value as Record<string, unknown>;
  return ['firstName', 'lastName', 'email'].every((field) =>
    projection[field] === undefined ||
    projection[field] === null ||
    typeof projection[field] === 'string',
  );
}

function normaliseEmployeeId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new Error('Employee employeeId must be a string');
  }
  const normalised = value.trim().toLowerCase();
  if (normalised.length === 0) {
    throw new Error('Employee employeeId must not be empty');
  }
  return normalised;
}

function fixtureDatabase(database: unknown): EntityPersistenceDatabase {
  return database as EntityPersistenceDatabase;
}

function identityConstraintViolation(
  message: string,
): Error & { code: string } {
  return Object.assign(new Error(message), {
    code: 'SQLITE_CONSTRAINT_IDENTITY',
  });
}

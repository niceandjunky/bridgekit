// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import {
  createEntityPersistenceContribution,
  type EntityMaterializationContext,
  type EntityMaterializationIntent,
  type EntityRepository,
  type EntityPersistenceDatabase,
} from '../../engine/contracts/entity-persistence.js';
import {
  materialiseCanonicalPersonEmployee,
  seedCanonicalPersonEmployeeRegistry,
  validateCanonicalPersonEmployeeSchema,
} from './migrations/014_canonical_person_employee.js';
import {
  addCanonicalEmployeeId,
} from './migrations/015_canonical_employee_id.js';
import type {
  ContractRegistry,
} from '../contracts/types.js';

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

type PersonRepository = EntityRepository<CanonicalPerson, PersonProjection>;
type EmployeeRepository = EntityRepository<
  CanonicalEmployee,
  EmployeeProjection,
  Partial<EmployeeProjection>
>;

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

const personRepository: PersonRepository = {
  create(database, projection) {
    const sqlite = sqliteDatabase(database);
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
    const person = personRepository.load(sqlite, id);
    if (person === null) {
      throw new Error(`Created Person ${id} could not be loaded`);
    }
    return person;
  },
  load(database, id) {
    const row = sqliteDatabase(database).prepare(`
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
    const updated = sqliteDatabase(database).prepare(`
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
    const sqlite = sqliteDatabase(database);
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

const employeeRepository: EmployeeRepository = {
  create(database, projection) {
    const sqlite = sqliteDatabase(database);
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
    const employee = employeeRepository.load(sqlite, id);
    if (employee === null) {
      throw new Error(`Created Employee ${id} could not be loaded`);
    }
    return employee;
  },
  load(database, id) {
    const row = sqliteDatabase(database).prepare(`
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
    const sqlite = sqliteDatabase(database);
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
        manager_employee_id = CASE
          WHEN ? = 1 THEN ?
          ELSE manager_employee_id
        END,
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
    const sqlite = sqliteDatabase(database);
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
};

export const personEmployeeEntityPersistence =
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
        apply: materialiseCanonicalPersonEmployee,
        validate: (database, registry) => {
          validateCanonicalPersonEmployeeSchema(
            database,
            registry as ContractRegistry,
          );
        },
      },
      {
        name: 'canonical-employee-id',
        dependsOn: ['canonical-person-employee'],
        apply: addCanonicalEmployeeId,
      },
      {
        name: 'canonical-person-employee-system-registry',
        dependsOn: ['canonical-person-employee'],
        apply: seedCanonicalPersonEmployeeRegistry,
      },
    ],
    materializers: [
      {
        name: 'PersonEmployeeMaterializer',
        entity: 'Employee',
        entityId: 'entity-employee',
        materialize: materializeEmployee,
      },
    ],
  });

export default personEmployeeEntityPersistence;

function materializeEmployee(
  intent: EntityMaterializationIntent,
  context: EntityMaterializationContext,
): { internalId: string } {
  const person = context.repositoriesByEntity.get('Person');
  const employee = context.repositoriesByEntity.get('Employee');
  if (person === undefined || employee === undefined) {
    throw new Error(
      'Person and Employee repositories are required for materialization',
    );
  }
  if (!isPersonProjection(intent.person)) {
    throw new Error('Employee materialization requires a Person projection');
  }
  const managerEmployeeId = intent.managerEmployeeId;
  const employeeId = intent.employeeId;
  if (
    managerEmployeeId !== undefined &&
    typeof managerEmployeeId !== 'string'
  ) {
    throw new Error(
      'Employee materialization managerEmployeeId must be a string',
    );
  }
  const database = context.database as EntityPersistenceDatabase;
  database.prepare(`
    INSERT OR IGNORE INTO systems (id, name, type, enabled)
    VALUES ('system-hr', 'HR', 'postgres', 1)
  `).run();
  database.prepare(`
    INSERT OR IGNORE INTO entities (id, name, zod_schema)
    VALUES ('entity-person', 'Person', '{}')
  `).run();
  database.prepare(`
    INSERT OR IGNORE INTO entities (id, name, zod_schema)
    VALUES ('entity-employee', 'Employee', ?)
  `).run(JSON.stringify({
    identifierFields: ['employeeId', 'email'],
    externalIdField: 'id',
  }));
  const createdPerson = (person as PersonRepository).create(
    database,
    intent.person,
  );
  const createdEmployee = (employee as EmployeeRepository).create(
    database,
    {
      employeeId: normaliseEmployeeId(employeeId),
      personId: createdPerson.id,
      ...(managerEmployeeId === undefined ? {} : { managerEmployeeId }),
    },
  );
  return { internalId: createdEmployee.id };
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

function sqliteDatabase(database: unknown): EntityPersistenceDatabase {
  return database as EntityPersistenceDatabase;
}

function normaliseEmployeeId(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error('Employee employeeId must be a string');
  }
  const normalised = value.trim().toLowerCase();
  if (normalised.length === 0) {
    throw new Error('Employee employeeId must not be empty');
  }
  return normalised;
}

function assertActivePerson(
  database: EntityPersistenceDatabase,
  id: string,
): void {
  const person = database.prepare(`
    SELECT 1 FROM people WHERE id = ? AND deleted_at IS NULL
  `).get(id);
  if (person === undefined) {
    throw identityConstraintViolation(`Active Person ${id} was not found`);
  }
}

function assertActiveEmployee(
  database: EntityPersistenceDatabase,
  id: string,
): void {
  const employee = database.prepare(`
    SELECT 1 FROM employees WHERE id = ? AND deleted_at IS NULL
  `).get(id);
  if (employee === undefined) {
    throw identityConstraintViolation(`Active Employee ${id} was not found`);
  }
}

function identityConstraintViolation(
  message: string,
): Error & { code: string } {
  return Object.assign(new Error(message), {
    code: 'SQLITE_CONSTRAINT_IDENTITY',
  });
}

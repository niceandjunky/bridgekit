// SPDX-License-Identifier: Apache-2.0
import {
  createEntityPersistenceContribution,
  type EntityMaterializationContext,
  type EntityMaterializationIntent,
  type EntityPersistenceDatabase,
} from '../../engine/contracts/entity-persistence.js';
import {
  materialiseCanonicalPersonEmployee,
  validateCanonicalPersonEmployeeSchema,
} from '../../db/migrations/014_canonical_person_employee.js';
import type {
  ContractRegistry,
} from '../contracts/types.js';
import type {
  AppPersistence,
  CanonicalEmployee,
  CanonicalPerson,
  EmployeeProjection as PersistedEmployeeProjection,
  PersonProjection as PersistedPersonProjection,
} from '../../db/database.js';

interface PersonProjection extends PersistedPersonProjection {
  readonly firstName?: string | null;
  readonly lastName?: string | null;
  readonly email?: string | null;
}

interface EmployeeProjection extends PersistedEmployeeProjection {
  readonly personId: string;
  readonly managerEmployeeId?: string | null;
}

interface PersonRepository {
  create(
    database: EntityPersistenceDatabase,
    projection: PersonProjection,
  ): { id: string };
  load(
    database: EntityPersistenceDatabase,
    id: string,
  ): CanonicalPerson | null;
  update(
    database: EntityPersistenceDatabase,
    id: string,
    projection: PersonProjection,
  ): void;
  softDelete(database: EntityPersistenceDatabase, id: string): void;
}

interface EmployeeRepository {
  create(
    database: EntityPersistenceDatabase,
    projection: EmployeeProjection,
  ): { id: string };
  load(
    database: EntityPersistenceDatabase,
    id: string,
  ): CanonicalEmployee | null;
  update(
    database: EntityPersistenceDatabase,
    id: string,
    projection: Partial<EmployeeProjection>,
  ): void;
  softDelete(database: EntityPersistenceDatabase, id: string): void;
}

const personRepository: PersonRepository = {
  create(database, projection) {
    return persistence(database).createPerson(projection);
  },
  load: (database, id) => persistence(database).loadPerson(id),
  update: (database, id, projection) =>
    persistence(database).updatePersonProjection(id, projection),
  softDelete: (database, id) => persistence(database).softDeletePerson(id),
};

const employeeRepository: EmployeeRepository = {
  create(database, projection) {
    return persistence(database).createEmployee(projection);
  },
  load: (database, id) => persistence(database).loadEmployee(id),
  update: (database, id, projection) =>
    persistence(database).updateEmployeeProjection(id, projection),
  softDelete: (database, id) => persistence(database).softDeleteEmployee(id),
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

function materializeEmployee(
  intent: EntityMaterializationIntent,
  context: EntityMaterializationContext,
): { internalId: string } {
  const person = context.repositories.get('PersonRepository');
  const employee = context.repositories.get('EmployeeRepository');
  if (person === undefined || employee === undefined) {
    throw new Error(
      'Person and Employee repositories are required for materialization',
    );
  }
  if (!isPersonProjection(intent.person)) {
    throw new Error('Employee materialization requires a Person projection');
  }
  const managerEmployeeId = intent.managerEmployeeId;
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
    identifierFields: ['email'],
    externalIdField: 'id',
  }));
  const createdPerson = (person as PersonRepository).create(
    database,
    intent.person,
  );
  const createdEmployee = (employee as EmployeeRepository).create(
    database,
    {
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

function persistence(
  database: EntityPersistenceDatabase,
): AppPersistence {
  return database as unknown as AppPersistence;
}

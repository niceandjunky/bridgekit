// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import { z } from 'zod';
import {
  createEntityPersistenceContribution,
  defineSyncPersistenceContribution,
  type EntityMaterializationContext,
  type EntityMaterializationIntent,
  type EntityDeliveryStateRepository,
  type AsyncEntityPersistenceDatabase,
  type EntityDeliveryStateInput,
  type EntityRepository,
  type AsyncEntityRepository,
  type EntityPersistenceDatabase,
  type AsyncPersistenceModule,
  type SyncPersistenceContribution,
  type SyncPersistenceContributionContext,
  type SyncPersistenceModule,
} from '@niceandjunky/bridgekit-engine';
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
} from '@niceandjunky/bridgekit-engine';
import type {
  EmployeeDesiredProjection,
} from './entities/employee.js';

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
export type AsyncPersonRepository =
  AsyncEntityRepository<CanonicalPerson, PersonProjection>;
interface PersonRepositoryImplementation {
  create(
    database: unknown,
    projection: PersonProjection,
  ): CanonicalPerson | Promise<CanonicalPerson>;
  load(
    database: unknown,
    id: string,
  ): CanonicalPerson | null | Promise<CanonicalPerson | null>;
  update(
    database: unknown,
    id: string,
    projection: PersonProjection,
  ): undefined | Promise<void>;
  softDelete(database: unknown, id: string): undefined | Promise<void>;
}
export interface EmployeeAbsence {
  internalId: string;
  sourceExternalId: string;
  targetExternalId: string;
}

const employeeAbsenceContributionInputSchema = z.object({
  internalId: z.string().min(1),
  sourceExternalId: z.string().min(1),
  targetExternalId: z.string(),
}).strict();
const employeeAbsenceContributionOutcomeSchema = z.object({
  state: z.enum(['RETAINED', 'ALREADY_FINALIZED', 'FINALIZED']),
  invariant: z.object({
    hasActiveMappings: z.boolean(),
    hasActiveRole: z.boolean(),
  }).strict(),
}).strict();
type EmployeeAbsenceInvariant = z.infer<
  typeof employeeAbsenceContributionOutcomeSchema
>['invariant'];
export interface EmployeeRepository extends EntityRepository<
  CanonicalEmployee,
  EmployeeProjection,
  Partial<EmployeeProjection>
>, EntityDeliveryStateRepository {
  updateCanonicalProjection(
    database: unknown,
    internalId: string,
    projection: EmployeeDesiredProjection,
  ): void;
  finalizeEmployeeAbsence(
    database: unknown,
    absence: EmployeeAbsence,
  ): void;
  hasActiveManagedEmployee(database: unknown, internalId: string): boolean;
  finalizeCanonicalIdentity(database: unknown, internalId: string):
    'FINALIZED' | 'ALREADY_FINALIZED';
  reactivateEmployeeIdentity(database: unknown, internalId: string): void;
}
export type AsyncEmployeeRepository = AsyncEntityRepository<
  CanonicalEmployee,
  EmployeeProjection,
  Partial<EmployeeProjection>
>;
interface EmployeeRepositoryImplementation {
  create(
    database: unknown,
    projection: EmployeeProjection,
  ): CanonicalEmployee | Promise<CanonicalEmployee>;
  load(
    database: unknown,
    id: string,
  ): CanonicalEmployee | null | Promise<CanonicalEmployee | null>;
  update(
    database: unknown,
    id: string,
    projection: Partial<EmployeeProjection>,
  ): undefined | Promise<void>;
  softDelete(database: unknown, id: string): undefined | Promise<void>;
  updateCanonicalProjection(
    database: unknown,
    internalId: string,
    projection: EmployeeDesiredProjection,
  ): undefined | Promise<void>;
  finalizeEmployeeAbsence(
    database: unknown,
    absence: EmployeeAbsence,
  ): undefined | Promise<void>;
  hasActiveManagedEmployee(
    database: unknown,
    internalId: string,
  ): boolean | Promise<boolean>;
  finalizeCanonicalIdentity(
    database: unknown,
    internalId: string,
  ): 'FINALIZED' | 'ALREADY_FINALIZED' |
    Promise<'FINALIZED' | 'ALREADY_FINALIZED'>;
  reactivateEmployeeIdentity(
    database: unknown,
    internalId: string,
  ): void | Promise<void>;
  persistDeliveryState(
    database: unknown,
    input: EntityDeliveryStateInput,
  ): boolean | Promise<boolean>;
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

interface EmployeeSyncDatabase {
  sync:
    | SyncPersistenceModule
    | AsyncPersistenceModule<SyncPersistenceModule>;
}

function materialiseDesiredProjections(
  database: EntityPersistenceDatabase | AsyncEntityPersistenceDatabase,
): void | Promise<void> {
  if ('execute' in database) {
    return executeEntitySqlScript(database, `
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
      CREATE INDEX IF NOT EXISTS idx_desired_projections_source_snapshot
        ON desired_projections(
          source_system_id, entity_id, target_system_id, polling_run_id
        );
    `);
  }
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

    CREATE INDEX IF NOT EXISTS idx_desired_projections_source_snapshot
      ON desired_projections(
        source_system_id, entity_id, target_system_id, polling_run_id
      );
  `);
}

function materialiseDeliveredProjections(
  database: EntityPersistenceDatabase | AsyncEntityPersistenceDatabase,
): void | Promise<void> {
  if ('execute' in database) {
    return materialiseDeliveredProjectionsAsync(database);
  }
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

async function materialiseDeliveredProjectionsAsync(
  database: AsyncEntityPersistenceDatabase,
): Promise<void> {
  const columns = await database.execute<{ name: string }>(
    'PRAGMA table_info(desired_projections)',
  );
  if (!columns.rows.some(({ name }) => name === 'delivered_projection')) {
    await database.execute(`
      ALTER TABLE desired_projections
      ADD COLUMN delivered_projection JSON
    `);
  }
  if (!columns.rows.some(({ name }) => name === 'delivered_at')) {
    await database.execute(`
      ALTER TABLE desired_projections
      ADD COLUMN delivered_at TIMESTAMP
    `);
  }
}

async function executeEntitySqlScript(
  database: AsyncEntityPersistenceDatabase,
  sql: string,
): Promise<void> {
  for (const statement of sql.split(';')) {
    if (statement.trim().length > 0) {
      await database.execute(statement);
    }
  }
}

const personRepository: PersonRepositoryImplementation = {
  create(database, projection) {
    if (isAsyncEntityDatabase(database)) {
      return createPersonAsync(database, projection);
    }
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
    const person = personRepository.load(sqlite, id) as CanonicalPerson | null;
    if (person === null) {
      throw new Error(`Created Person ${id} could not be loaded`);
    }
    return person;
  },
  load(database, id) {
    if (isAsyncEntityDatabase(database)) {
      return loadPersonAsync(database, id);
    }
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
    if (isAsyncEntityDatabase(database)) {
      return updatePersonAsync(
        database,
        id,
        projection,
      );
    }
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
    return;
  },
  softDelete(database, id) {
    if (isAsyncEntityDatabase(database)) {
      return softDeletePersonAsync(database, id);
    }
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
    return;
  },
};

const employeeRepository: EmployeeRepositoryImplementation = {
  create(database, projection) {
    if (isAsyncEntityDatabase(database)) {
      return createEmployeeAsync(database, projection);
    }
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
    const employee = employeeRepository.load(
      sqlite,
      id,
    ) as CanonicalEmployee | null;
    if (employee === null) {
      throw new Error(`Created Employee ${id} could not be loaded`);
    }
    return employee;
  },
  load(database, id) {
    if (isAsyncEntityDatabase(database)) {
      return loadEmployeeAsync(
        database,
        id,
      );
    }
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
    if (isAsyncEntityDatabase(database)) {
      return updateEmployeeAsync(
        database,
        id,
        projection,
      );
    }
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
    return;
  },
  softDelete(database, id) {
    if (isAsyncEntityDatabase(database)) {
      return softDeleteEmployeeAsync(database, id);
    }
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
    return;
  },
  updateCanonicalProjection(database, internalId, projection) {
    if (isAsyncEntityDatabase(database)) {
      return updateCanonicalEmployeeProjectionAsync(
        database,
        internalId,
        projection,
      );
    }
    const employee = employeeRepository.load(
      database,
      internalId,
    ) as CanonicalEmployee | null;
    if (employee === null) {
      throw new Error(`Active Employee ${internalId} was not found`);
    }
    personRepository.update(database, employee.personId, {
      ...(projection.firstName === undefined
        ? {}
        : { firstName: projection.firstName }),
      ...(projection.lastName === undefined
        ? {}
        : { lastName: projection.lastName }),
      ...(projection.email === undefined ? {} : { email: projection.email }),
    });
    employeeRepository.update(database, internalId, {
      ...(projection.employeeId === undefined
        ? {}
        : { employeeId: projection.employeeId }),
    });
    return;
  },
  finalizeEmployeeAbsence(database, absence) {
    return requestEmployeeAbsenceFinalization(
      sqliteDatabase(database),
      absence,
    ) as undefined | Promise<void>;
  },
  hasActiveManagedEmployee(database, internalId) {
    if (isAsyncEntityDatabase(database)) {
      return hasActiveManagedEmployeeAsync(
        database,
        internalId,
      );
    }
    return sqliteDatabase(database).prepare(`
      SELECT 1
      FROM employees
      WHERE manager_employee_id = ? AND deleted_at IS NULL
      LIMIT 1
    `).get(internalId) !== undefined;
  },
  finalizeCanonicalIdentity(database, internalId) {
    if (isAsyncEntityDatabase(database)) {
      return finalizeCanonicalIdentityAsync(
        database,
        internalId,
      );
    }
    const sqlite = sqliteDatabase(database);
    const employee = sqlite.prepare(`
      SELECT person_id
      FROM employees
      WHERE id = ? AND deleted_at IS NULL
    `).get(internalId) as { person_id: string } | undefined;
    if (employee === undefined) return 'ALREADY_FINALIZED';
    sqlite.prepare(`
      UPDATE employees
      SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `).run(internalId);
    sqlite.prepare(`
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
    return 'FINALIZED';
  },
  reactivateEmployeeIdentity(database, internalId) {
    if (isAsyncEntityDatabase(database)) {
      return reactivateEmployeeIdentityAsync(
        database,
        internalId,
      );
    }
    const sqlite = sqliteDatabase(database);
    sqlite.transaction(() => {
      const employee = sqlite.prepare(`
        SELECT person_id
        FROM employees
        WHERE id = ?
      `).get(internalId) as { person_id: string } | undefined;
      if (employee === undefined) {
        throw new Error(`Employee identity ${internalId} does not exist`);
      }
      sqlite.prepare(`
        UPDATE people
        SET deleted_at = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(employee.person_id);
      sqlite.prepare(`
        UPDATE employees
        SET deleted_at = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(internalId);
    })();
    return;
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
    const finalization = requestEmployeeAbsenceFinalization(database, {
      internalId: input.internalId,
      sourceExternalId: input.sourceExternalId,
      targetExternalId: input.externalId,
    });
    return isPromiseLike(finalization)
      ? finalization.then(() => true)
      : true;
  },
};

async function createPersonAsync(
  database: AsyncEntityPersistenceDatabase,
  projection: PersonProjection,
): Promise<CanonicalPerson> {
  const id = randomUUID();
  await database.execute(`
    INSERT INTO people (id, first_name, last_name, email)
    VALUES (?, ?, ?, ?)
  `, [
    id,
    projection.firstName ?? null,
    projection.lastName ?? null,
    projection.email ?? null,
  ]);
  const person = await loadPersonAsync(database, id);
  if (person === null) {
    throw new Error(`Created Person ${id} could not be loaded`);
  }
  return person;
}

async function loadPersonAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
): Promise<CanonicalPerson | null> {
  const row = (await database.execute<PersonRow & Record<string, unknown>>(`
    SELECT
      id, first_name, last_name, email,
      created_at, updated_at, deleted_at
    FROM people
    WHERE id = ?
  `, [id])).rows[0];
  return row === undefined ? null : personFromRow(row);
}

async function updatePersonAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
  projection: PersonProjection,
): Promise<void> {
  const updated = await database.execute(`
    UPDATE people
    SET
      first_name = CASE WHEN ? = 1 THEN ? ELSE first_name END,
      last_name = CASE WHEN ? = 1 THEN ? ELSE last_name END,
      email = CASE WHEN ? = 1 THEN ? ELSE email END,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND deleted_at IS NULL
  `, [
    'firstName' in projection ? 1 : 0,
    projection.firstName ?? null,
    'lastName' in projection ? 1 : 0,
    projection.lastName ?? null,
    'email' in projection ? 1 : 0,
    projection.email ?? null,
    id,
  ]);
  if (updated.affectedRows === 0) {
    throw new Error(`Active Person ${id} was not found`);
  }
}

async function createEmployeeAsync(
  database: AsyncEntityPersistenceDatabase,
  projection: EmployeeProjection,
): Promise<CanonicalEmployee> {
  await assertActivePersonAsync(database, projection.personId);
  if (
    projection.managerEmployeeId !== undefined &&
    projection.managerEmployeeId !== null
  ) {
    await assertActiveEmployeeAsync(database, projection.managerEmployeeId);
  }
  const id = randomUUID();
  await database.execute(`
    INSERT INTO employees (
      id, employee_id, person_id, manager_employee_id
    ) VALUES (?, ?, ?, ?)
  `, [
    id,
    normaliseEmployeeId(projection.employeeId),
    projection.personId,
    projection.managerEmployeeId ?? null,
  ]);
  const employee = await loadEmployeeAsync(database, id);
  if (employee === null) {
    throw new Error(`Created Employee ${id} could not be loaded`);
  }
  return employee;
}

async function loadEmployeeAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
): Promise<CanonicalEmployee | null> {
  const row = (await database.execute<EmployeeRow & Record<string, unknown>>(`
    SELECT
      id, employee_id, person_id, manager_employee_id,
      created_at, updated_at, deleted_at
    FROM employees
    WHERE id = ?
  `, [id])).rows[0];
  return row === undefined ? null : employeeFromRow(row);
}

async function updateEmployeeAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
  projection: Partial<EmployeeProjection>,
): Promise<void> {
  if (projection.personId !== undefined) {
    await assertActivePersonAsync(database, projection.personId);
  }
  if (
    projection.managerEmployeeId !== undefined &&
    projection.managerEmployeeId !== null
  ) {
    await assertActiveEmployeeAsync(database, projection.managerEmployeeId);
  }
  const updated = await database.execute(`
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
  `, [
    'employeeId' in projection ? 1 : 0,
    normaliseEmployeeId(projection.employeeId),
    'personId' in projection ? 1 : 0,
    projection.personId ?? null,
    'managerEmployeeId' in projection ? 1 : 0,
    projection.managerEmployeeId ?? null,
    id,
  ]);
  if (updated.affectedRows === 0) {
    throw new Error(`Active Employee ${id} was not found`);
  }
}

function personFromRow(row: PersonRow): CanonicalPerson {
  return {
    id: row.id,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function employeeFromRow(row: EmployeeRow): CanonicalEmployee {
  return {
    id: row.id,
    employeeId: row.employee_id,
    personId: row.person_id,
    managerEmployeeId: row.manager_employee_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

async function assertActivePersonAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
): Promise<void> {
  const person = await database.execute(
    'SELECT 1 FROM people WHERE id = ? AND deleted_at IS NULL',
    [id],
  );
  if (person.rows.length === 0) {
    throw identityConstraintViolation(`Active Person ${id} was not found`);
  }
}

async function assertActiveEmployeeAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
): Promise<void> {
  const employee = await database.execute(
    'SELECT 1 FROM employees WHERE id = ? AND deleted_at IS NULL',
    [id],
  );
  if (employee.rows.length === 0) {
    throw identityConstraintViolation(`Active Employee ${id} was not found`);
  }
}

async function updateCanonicalEmployeeProjectionAsync(
  database: AsyncEntityPersistenceDatabase,
  internalId: string,
  projection: EmployeeDesiredProjection,
): Promise<void> {
  const employee = await loadEmployeeAsync(database, internalId);
  if (employee === null) {
    throw new Error(`Active Employee ${internalId} was not found`);
  }
  await updatePersonAsync(database, employee.personId, {
    ...(projection.firstName === undefined
      ? {}
      : { firstName: projection.firstName }),
    ...(projection.lastName === undefined
      ? {}
      : { lastName: projection.lastName }),
    ...(projection.email === undefined ? {} : { email: projection.email }),
  });
  await updateEmployeeAsync(database, internalId, {
    ...(projection.employeeId === undefined
      ? {}
      : { employeeId: projection.employeeId }),
  });
}

async function softDeletePersonAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
): Promise<void> {
  const referenced = await database.execute(`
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
  `, [id, id]);
  if (referenced.rows.length > 0) {
    throw identityConstraintViolation(
      `Person ${id} still has an active role or System Mapping`,
    );
  }
  const deleted = await database.execute(`
    UPDATE people
    SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND deleted_at IS NULL
  `, [id]);
  if (deleted.affectedRows === 0) {
    throw new Error(`Active Person ${id} was not found`);
  }
}

async function softDeleteEmployeeAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
): Promise<void> {
  const referenced = await database.execute(`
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
  `, [id, id]);
  if (referenced.rows.length > 0) {
    throw identityConstraintViolation(
      `Employee ${id} still has an active role or System Mapping`,
    );
  }
  const deleted = await database.execute(`
    UPDATE employees
    SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND deleted_at IS NULL
  `, [id]);
  if (deleted.affectedRows === 0) {
    throw new Error(`Active Employee ${id} was not found`);
  }
}

async function hasActiveManagedEmployeeAsync(
  database: AsyncEntityPersistenceDatabase,
  internalId: string,
): Promise<boolean> {
  return (await database.execute(`
    SELECT 1
    FROM employees
    WHERE manager_employee_id = ? AND deleted_at IS NULL
    LIMIT 1
  `, [internalId])).rows.length > 0;
}

async function finalizeCanonicalIdentityAsync(
  database: AsyncEntityPersistenceDatabase,
  internalId: string,
): Promise<'FINALIZED' | 'ALREADY_FINALIZED'> {
  const employee = (await database.execute<{ person_id: string }>(`
    SELECT person_id
    FROM employees
    WHERE id = ? AND deleted_at IS NULL
  `, [internalId])).rows[0];
  if (employee === undefined) return 'ALREADY_FINALIZED';
  await database.execute(`
    UPDATE employees
    SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND deleted_at IS NULL
  `, [internalId]);
  await database.execute(`
    UPDATE people
    SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
      AND deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM employees
        WHERE person_id = people.id AND deleted_at IS NULL
      )
  `, [employee.person_id]);
  return 'FINALIZED';
}

async function reactivateEmployeeIdentityAsync(
  database: AsyncEntityPersistenceDatabase,
  internalId: string,
): Promise<void> {
  const employee = (await database.execute<{ person_id: string }>(
    'SELECT person_id FROM employees WHERE id = ?',
    [internalId],
  )).rows[0];
  if (employee === undefined) {
    throw new Error(`Employee identity ${internalId} does not exist`);
  }
  await database.execute(`
    UPDATE people
    SET deleted_at = NULL, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `, [employee.person_id]);
  await database.execute(`
    UPDATE employees
    SET deleted_at = NULL, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `, [internalId]);
}

function isAsyncEntityDatabase(
  database: unknown,
): database is AsyncEntityPersistenceDatabase {
  return typeof database === 'object' &&
    database !== null &&
    'execute' in database &&
    typeof database.execute === 'function';
}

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
        validate: (database, registry) =>
          validateCanonicalPersonEmployeeSchema(
            database,
            registry as ContractRegistry,
          ),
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
      {
        name: 'canonical-employee-desired-projections',
        dependsOn: [
          'canonical-person-employee',
          'canonical-employee-id',
        ],
        apply: materialiseDesiredProjections,
      },
      {
        name: 'canonical-employee-delivered-projections',
        dependsOn: ['canonical-employee-desired-projections'],
        apply: materialiseDeliveredProjections,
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
): { internalId: string } | Promise<{ internalId: string }> {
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
  if (isAsyncEntityDatabase(context.database)) {
    return materializeEmployeeAsync(intent, context, person, employee);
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

async function materializeEmployeeAsync(
  intent: EntityMaterializationIntent,
  context: EntityMaterializationContext,
  person: object,
  employee: object,
): Promise<{ internalId: string }> {
  const database = context.database as AsyncEntityPersistenceDatabase;
  await database.execute(`
    INSERT OR IGNORE INTO systems (id, name, type, enabled)
    VALUES ('system-hr', 'HR', 'postgres', 1)
  `);
  await database.execute(`
    INSERT OR IGNORE INTO entities (id, name, zod_schema)
    VALUES ('entity-person', 'Person', '{}')
  `);
  await database.execute(`
    INSERT OR IGNORE INTO entities (id, name, zod_schema)
    VALUES ('entity-employee', 'Employee', ?)
  `, [JSON.stringify({
    identifierFields: ['employeeId', 'email'],
    externalIdField: 'id',
  })]);
  const createdPerson = await Promise.resolve(
    (person as PersonRepository).create(
      database,
      intent.person as PersonProjection,
    ),
  );
  const createdEmployee = await Promise.resolve(
    (employee as EmployeeRepository).create(database, {
      employeeId: normaliseEmployeeId(intent.employeeId),
      personId: createdPerson.id,
      ...(intent.managerEmployeeId === undefined
        ? {}
        : { managerEmployeeId: intent.managerEmployeeId as string }),
    }),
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

export function updateCanonicalEmployeeProjection(
  database: EntityPersistenceDatabase,
  internalId: string,
  projection: EmployeeDesiredProjection,
): void {
  employeeRepository.updateCanonicalProjection(
    database,
    internalId,
    projection,
  );
}

function sqliteDatabase(database: unknown): EntityPersistenceDatabase {
  return database as EntityPersistenceDatabase;
}

function requestEmployeeAbsenceFinalization(
  database: unknown,
  input: {
    internalId: string;
    sourceExternalId: string;
    targetExternalId: string;
  },
): unknown | Promise<unknown> {
  const sync = (database as EmployeeSyncDatabase).sync;
  return sync.applyFinalizationContribution<
    EmployeeAbsence,
    EmployeeAbsenceInvariant
  >(
    'employee-absence-finalization',
    input.sourceExternalId,
    input,
  );
}

function isPromiseLike<Result>(
  value: Result | Promise<Result>,
): value is Promise<Result> {
  return value !== null
    && (typeof value === 'object' || typeof value === 'function')
    && typeof (value as Promise<Result>).then === 'function';
}

export function createEmployeeAbsenceFinalizationContribution(
  context: SyncPersistenceContributionContext,
): SyncPersistenceContribution<EmployeeAbsence> {
  const employee = context.entities.getRepository<EmployeeRepository>(
    'EmployeeRepository',
  );
  return defineSyncPersistenceContribution({
    kind: 'APPLY_SYNC_FINALIZATION_CONTRIBUTION',
    name: 'employee-absence-finalization',
    inputSchema: employeeAbsenceContributionInputSchema,
    outcomeSchema: employeeAbsenceContributionOutcomeSchema,
    plan: (input) => ({
      finalizeDesiredAbsence: {
        entityId: 'entity-employee',
        internalId: input.internalId,
        sourceSystemId: 'system-hr',
        sourceExternalId: input.sourceExternalId,
        targetSystemId: 'system-learning',
        targetExternalId: input.targetExternalId,
      },
    }),
    verify: (contributionInput, outcome) => {
      const hasActiveMappings =
        context.sync.hasActiveSyncMapping(
          'entity-employee',
          contributionInput.internalId,
        );
      const hasActiveRole =
        employee.hasActiveManagedEmployee(contributionInput.internalId);
      if (
        hasActiveMappings !== outcome.invariant.hasActiveMappings ||
        hasActiveRole !== outcome.invariant.hasActiveRole
      ) {
        throw new Error(
          'Employee absence contribution outcome did not match durable state',
        );
      }
    },
    contribute: (contributionInput) => {
    const hasActiveMappings = context.sync.hasActiveSyncMapping(
      'entity-employee',
      contributionInput.internalId,
    );
    const hasActiveRole =
      employee.hasActiveManagedEmployee(contributionInput.internalId);
    if (hasActiveMappings || hasActiveRole) {
      return {
        state: 'RETAINED',
        invariant: {
          hasActiveMappings,
          hasActiveRole,
        },
      };
    }
    const state =
      employee.finalizeCanonicalIdentity(contributionInput.internalId);
    if (state === 'ALREADY_FINALIZED') {
      return {
        state: 'ALREADY_FINALIZED',
        invariant: { hasActiveMappings, hasActiveRole: false },
      };
    }
    return {
      state: 'FINALIZED',
      invariant: { hasActiveMappings, hasActiveRole: false },
    };
    },
  });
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

// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import {
  createEntityPersistenceContribution,
  type AsyncEntityPersistenceDatabase,
  type AsyncEntityRepository,
  type EntityPersistenceDatabase,
  type EntityRepository,
} from '@niceandjunky/bridgekit-engine';
import { organisationMigration } from './migrations/001_organisation.js';
import { personMigration } from './migrations/002_person.js';

export interface OrganisationProjection {
  readonly name: string;
}

export interface CanonicalOrganisation extends OrganisationProjection {
  readonly id: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface PersonProjection {
  readonly firstName?: string | null;
  readonly lastName?: string | null;
  readonly email?: string | null;
  readonly organisationId: string;
}

export interface CanonicalPerson extends Required<PersonProjection> {
  readonly id: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export type OrganisationRepository = EntityRepository<
  CanonicalOrganisation,
  OrganisationProjection,
  Partial<OrganisationProjection>
>;
export type PersonRepository = EntityRepository<
  CanonicalPerson,
  PersonProjection,
  Partial<PersonProjection>
>;
export type AsyncOrganisationRepository = AsyncEntityRepository<
  CanonicalOrganisation,
  OrganisationProjection,
  Partial<OrganisationProjection>
>;
export type AsyncPersonRepository = AsyncEntityRepository<
  CanonicalPerson,
  PersonProjection,
  Partial<PersonProjection>
>;
interface DualOrganisationRepository {
  create(
    database: unknown,
    projection: OrganisationProjection,
  ): CanonicalOrganisation | Promise<CanonicalOrganisation>;
  load(
    database: unknown,
    id: string,
  ): CanonicalOrganisation | null | Promise<CanonicalOrganisation | null>;
  update(
    database: unknown,
    id: string,
    projection: Partial<OrganisationProjection>,
  ): undefined | Promise<void>;
  softDelete(database: unknown, id: string): undefined | Promise<void>;
}
interface DualPersonRepository {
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
    projection: Partial<PersonProjection>,
  ): undefined | Promise<void>;
  softDelete(database: unknown, id: string): undefined | Promise<void>;
}

const organisationRepository: DualOrganisationRepository = {
  create(database, projection) {
    if (isAsyncDatabase(database)) {
      return createOrganisationAsync(
        database,
        projection,
      );
    }
    const sqlite = database as EntityPersistenceDatabase;
    const id = randomUUID();
    sqlite.prepare(`
      INSERT INTO organisations (id, name) VALUES (?, ?)
    `).run(id, projection.name);
    return requireOrganisation(
      organisationRepository.load(
        sqlite,
        id,
      ) as CanonicalOrganisation | null,
      id,
    );
  },
  load(database, id) {
    if (isAsyncDatabase(database)) {
      return loadOrganisationAsync(
        database,
        id,
      );
    }
    const row = (database as EntityPersistenceDatabase).prepare(`
      SELECT id, name, created_at, updated_at, deleted_at
      FROM organisations
      WHERE id = ?
    `).get(id) as OrganisationRow | undefined;
    return row === undefined ? null : {
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    };
  },
  update(database, id, projection) {
    if (isAsyncDatabase(database)) {
      return updateOrganisationAsync(
        database,
        id,
        projection,
      );
    }
    if (projection.name === undefined) {
      return;
    }
    const updated = (database as EntityPersistenceDatabase).prepare(`
      UPDATE organisations
      SET name = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `).run(projection.name, id) as { changes: number };
    assertUpdated(updated.changes, 'Organisation', id);
    return;
  },
  softDelete(database, id) {
    if (isAsyncDatabase(database)) {
      return softDeleteOrganisationAsync(
        database,
        id,
      );
    }
    const sqlite = database as EntityPersistenceDatabase;
    sqlite.transaction(() => {
      const referenced = sqlite.prepare(`
        SELECT 1
        WHERE EXISTS (
          SELECT 1 FROM people
          WHERE organisation_id = ? AND deleted_at IS NULL
        ) OR EXISTS (
          SELECT 1 FROM mappings
          WHERE entity_id = 'entity-organisation'
            AND internal_id = ? AND state = 'MAPPED'
        )
        LIMIT 1
      `).get(id, id);
      if (referenced !== undefined) {
        throw new Error(
          `Organisation ${id} still has an active role or System Mapping`,
        );
      }
      const deleted = sqlite.prepare(`
        UPDATE organisations
        SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND deleted_at IS NULL
      `).run(id) as { changes: number };
      assertUpdated(deleted.changes, 'Organisation', id);
    })();
    return;
  },
};

const personRepository: DualPersonRepository = {
  create(database, projection) {
    if (isAsyncDatabase(database)) {
      return createPersonAsync(
        database,
        projection,
      );
    }
    const sqlite = database as EntityPersistenceDatabase;
    assertActiveOrganisation(sqlite, projection.organisationId);
    const id = randomUUID();
    sqlite.prepare(`
      INSERT INTO people (
        id, first_name, last_name, email, organisation_id
      ) VALUES (?, ?, ?, ?, ?)
    `).run(
      id,
      projection.firstName ?? null,
      projection.lastName ?? null,
      projection.email ?? null,
      projection.organisationId,
    );
    return requirePerson(
      personRepository.load(sqlite, id) as CanonicalPerson | null,
      id,
    );
  },
  load(database, id) {
    if (isAsyncDatabase(database)) {
      return loadPersonAsync(
        database,
        id,
      );
    }
    const row = (database as EntityPersistenceDatabase).prepare(`
      SELECT
        id, first_name, last_name, email, organisation_id,
        created_at, updated_at, deleted_at
      FROM people
      WHERE id = ?
    `).get(id) as PersonRow | undefined;
    return row === undefined ? null : {
      id: row.id,
      firstName: row.first_name,
      lastName: row.last_name,
      email: row.email,
      organisationId: row.organisation_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    };
  },
  update(database, id, projection) {
    if (isAsyncDatabase(database)) {
      return updatePersonAsync(
        database,
        id,
        projection,
      );
    }
    const sqlite = database as EntityPersistenceDatabase;
    if (projection.organisationId !== undefined) {
      assertActiveOrganisation(sqlite, projection.organisationId);
    }
    const updated = sqlite.prepare(`
      UPDATE people
      SET
        first_name = CASE WHEN ? = 1 THEN ? ELSE first_name END,
        last_name = CASE WHEN ? = 1 THEN ? ELSE last_name END,
        email = CASE WHEN ? = 1 THEN ? ELSE email END,
        organisation_id = CASE WHEN ? = 1 THEN ? ELSE organisation_id END,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `).run(
      'firstName' in projection ? 1 : 0,
      projection.firstName ?? null,
      'lastName' in projection ? 1 : 0,
      projection.lastName ?? null,
      'email' in projection ? 1 : 0,
      projection.email ?? null,
      'organisationId' in projection ? 1 : 0,
      projection.organisationId ?? null,
      id,
    ) as { changes: number };
    assertUpdated(updated.changes, 'Person', id);
    return;
  },
  softDelete(database, id) {
    if (isAsyncDatabase(database)) {
      return softDeletePersonAsync(
        database,
        id,
      );
    }
    const sqlite = database as EntityPersistenceDatabase;
    sqlite.transaction(() => {
      const referenced = sqlite.prepare(`
        SELECT 1 FROM mappings
        WHERE entity_id = 'entity-person'
          AND internal_id = ? AND state = 'MAPPED'
        LIMIT 1
      `).get(id);
      if (referenced !== undefined) {
        throw new Error(
          `Person ${id} still has an active System Mapping`,
        );
      }
      const deleted = sqlite.prepare(`
        UPDATE people
        SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND deleted_at IS NULL
      `).run(id) as { changes: number };
      assertUpdated(deleted.changes, 'Person', id);
    })();
    return;
  },
};

async function createOrganisationAsync(
  database: AsyncEntityPersistenceDatabase,
  projection: OrganisationProjection,
): Promise<CanonicalOrganisation> {
  const id = randomUUID();
  await database.execute(
    'INSERT INTO organisations (id, name) VALUES (?, ?)',
    [id, projection.name],
  );
  return requireOrganisation(
    await loadOrganisationAsync(database, id),
    id,
  );
}

async function loadOrganisationAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
): Promise<CanonicalOrganisation | null> {
  const row = (await database.execute<
    OrganisationRow & Record<string, unknown>
  >(`
    SELECT id, name, created_at, updated_at, deleted_at
    FROM organisations
    WHERE id = ?
  `, [id])).rows[0];
  return row === undefined ? null : {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

async function updateOrganisationAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
  projection: Partial<OrganisationProjection>,
): Promise<void> {
  if (projection.name === undefined) return;
  const updated = await database.execute(`
    UPDATE organisations
    SET name = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND deleted_at IS NULL
  `, [projection.name, id]);
  assertUpdated(updated.affectedRows, 'Organisation', id);
}

async function createPersonAsync(
  database: AsyncEntityPersistenceDatabase,
  projection: PersonProjection,
): Promise<CanonicalPerson> {
  await assertActiveOrganisationAsync(database, projection.organisationId);
  const id = randomUUID();
  await database.execute(`
    INSERT INTO people (
      id, first_name, last_name, email, organisation_id
    ) VALUES (?, ?, ?, ?, ?)
  `, [
    id,
    projection.firstName ?? null,
    projection.lastName ?? null,
    projection.email ?? null,
    projection.organisationId,
  ]);
  return requirePerson(await loadPersonAsync(database, id), id);
}

async function loadPersonAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
): Promise<CanonicalPerson | null> {
  const row = (await database.execute<
    PersonRow & Record<string, unknown>
  >(`
    SELECT
      id, first_name, last_name, email, organisation_id,
      created_at, updated_at, deleted_at
    FROM people
    WHERE id = ?
  `, [id])).rows[0];
  return row === undefined ? null : {
    id: row.id,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    organisationId: row.organisation_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

async function updatePersonAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
  projection: Partial<PersonProjection>,
): Promise<void> {
  if (projection.organisationId !== undefined) {
    await assertActiveOrganisationAsync(database, projection.organisationId);
  }
  const updated = await database.execute(`
    UPDATE people
    SET
      first_name = CASE WHEN ? = 1 THEN ? ELSE first_name END,
      last_name = CASE WHEN ? = 1 THEN ? ELSE last_name END,
      email = CASE WHEN ? = 1 THEN ? ELSE email END,
      organisation_id = CASE WHEN ? = 1 THEN ? ELSE organisation_id END,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND deleted_at IS NULL
  `, [
    'firstName' in projection ? 1 : 0,
    projection.firstName ?? null,
    'lastName' in projection ? 1 : 0,
    projection.lastName ?? null,
    'email' in projection ? 1 : 0,
    projection.email ?? null,
    'organisationId' in projection ? 1 : 0,
    projection.organisationId ?? null,
    id,
  ]);
  assertUpdated(updated.affectedRows, 'Person', id);
}

async function assertActiveOrganisationAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
): Promise<void> {
  const organisation = await database.execute(
    'SELECT 1 FROM organisations WHERE id = ? AND deleted_at IS NULL',
    [id],
  );
  if (organisation.rows.length === 0) {
    throw new Error(`Active Organisation ${id} was not found`);
  }
}

async function softDeleteOrganisationAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
): Promise<void> {
  await inAsyncTransaction(database, async (transaction) => {
    const referenced = await transaction.execute(`
      SELECT 1
      WHERE EXISTS (
        SELECT 1 FROM people
        WHERE organisation_id = ? AND deleted_at IS NULL
      ) OR EXISTS (
        SELECT 1 FROM mappings
        WHERE entity_id = 'entity-organisation'
          AND internal_id = ? AND state = 'MAPPED'
      )
      LIMIT 1
    `, [id, id]);
    if (referenced.rows.length > 0) {
      throw new Error(
        `Organisation ${id} still has an active role or System Mapping`,
      );
    }
    const deleted = await transaction.execute(`
      UPDATE organisations
      SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `, [id]);
    assertUpdated(deleted.affectedRows, 'Organisation', id);
  });
}

async function softDeletePersonAsync(
  database: AsyncEntityPersistenceDatabase,
  id: string,
): Promise<void> {
  await inAsyncTransaction(database, async (transaction) => {
    const referenced = await transaction.execute(`
      SELECT 1 FROM mappings
      WHERE entity_id = 'entity-person'
        AND internal_id = ? AND state = 'MAPPED'
      LIMIT 1
    `, [id]);
    if (referenced.rows.length > 0) {
      throw new Error(
        `Person ${id} still has an active System Mapping`,
      );
    }
    const deleted = await transaction.execute(`
      UPDATE people
      SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `, [id]);
    assertUpdated(deleted.affectedRows, 'Person', id);
  });
}

async function inAsyncTransaction<Result>(
  database: AsyncEntityPersistenceDatabase,
  operation: (
    transaction: AsyncEntityPersistenceDatabase,
  ) => Promise<Result>,
): Promise<Result> {
  const session = database as AsyncEntityPersistenceDatabase & {
    transaction<Result>(
      operation: (
        transaction: AsyncEntityPersistenceDatabase,
      ) => Promise<Result>,
    ): Promise<Result>;
  };
  return session.transaction(operation);
}

function isAsyncDatabase(
  database: unknown,
): database is AsyncEntityPersistenceDatabase {
  return typeof database === 'object' &&
    database !== null &&
    'execute' in database &&
    typeof database.execute === 'function';
}

export const blankEntityPersistence = createEntityPersistenceContribution({
  repositories: [
    {
      name: 'OrganisationRepository',
      entity: 'Organisation',
      repository: organisationRepository,
    },
    {
      name: 'PersonRepository',
      entity: 'Person',
      repository: personRepository,
    },
  ],
  migrations: [
    organisationMigration,
    personMigration,
  ],
});

interface OrganisationRow {
  readonly id: string;
  readonly name: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

interface PersonRow {
  readonly id: string;
  readonly first_name: string | null;
  readonly last_name: string | null;
  readonly email: string | null;
  readonly organisation_id: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted_at: string | null;
}

function assertActiveOrganisation(
  database: EntityPersistenceDatabase,
  id: string,
): void {
  if (database.prepare(`
    SELECT 1
    FROM organisations
    WHERE id = ? AND deleted_at IS NULL
  `).get(id) === undefined) {
    throw new Error(`Active Organisation ${id} was not found`);
  }
}

function assertUpdated(
  changes: number,
  entity: 'Organisation' | 'Person',
  id: string,
): void {
  if (changes === 0) {
    throw new Error(`Active ${entity} ${id} was not found`);
  }
}

function requireOrganisation(
  organisation: CanonicalOrganisation | null,
  id: string,
): CanonicalOrganisation {
  if (organisation === null) {
    throw new Error(`Created Organisation ${id} could not be loaded`);
  }
  return organisation;
}

function requirePerson(
  person: CanonicalPerson | null,
  id: string,
): CanonicalPerson {
  if (person === null) {
    throw new Error(`Created Person ${id} could not be loaded`);
  }
  return person;
}

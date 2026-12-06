// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import {
  createEntityPersistenceContribution,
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

const organisationRepository: OrganisationRepository = {
  create(database, projection) {
    const sqlite = database as EntityPersistenceDatabase;
    const id = randomUUID();
    sqlite.prepare(`
      INSERT INTO organisations (id, name) VALUES (?, ?)
    `).run(id, projection.name);
    return requireOrganisation(
      organisationRepository.load(sqlite, id),
      id,
    );
  },
  load(database, id) {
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
    if (projection.name === undefined) {
      return;
    }
    const updated = (database as EntityPersistenceDatabase).prepare(`
      UPDATE organisations
      SET name = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `).run(projection.name, id) as { changes: number };
    assertUpdated(updated.changes, 'Organisation', id);
  },
  softDelete(database, id) {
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
  },
};

const personRepository: PersonRepository = {
  create(database, projection) {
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
    return requirePerson(personRepository.load(sqlite, id), id);
  },
  load(database, id) {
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
  },
  softDelete(database, id) {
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
  },
};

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

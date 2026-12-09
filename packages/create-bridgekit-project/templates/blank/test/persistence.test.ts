// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createDatabaseAdapter,
} from '@niceandjunky/bridgekit-baseline';
import {
  createContractRegistry,
  EntityPersistenceRegistry,
  openSyncPersistence,
} from '@niceandjunky/bridgekit-engine';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  blankEntityPersistence,
  type CanonicalOrganisation,
  type CanonicalPerson,
  type OrganisationRepository,
  type PersonRepository,
} from '../src/persistence.js';
import {
  organisationEntityDefinition,
} from '../src/entities/organisation.js';
import { personEntityDefinition } from '../src/entities/person.js';

describe('Blank Starter APP persistence', () => {
  let temporaryDirectory: string;
  let databasePath: string;

  beforeEach(async () => {
    temporaryDirectory = mkdtempSync(
      path.join(tmpdir(), 'bridgekit-blank-persistence-'),
    );
    databasePath = path.join(temporaryDirectory, 'app.db');
    const persistence = await openSyncPersistence(
      {
        driver: 'sqlite',
        connection: databasePath,
        entityPersistence: blankEntityPersistence,
      },
      createContractRegistry({
        canonicalEntities: [
          organisationEntityDefinition,
          personEntityDefinition,
        ],
        systems: [],
        contracts: [],
        transforms: [],
      }),
    );
    await persistence.close();
  });

  afterEach(() => {
    rmSync(temporaryDirectory, { recursive: true });
  });

  it('persists and reloads the Person relationship to Organisation', async () => {
    const database = await createDatabaseAdapter({
      type: 'sqlite',
      connectionString: databasePath,
    });
    try {
      const entities = new EntityPersistenceRegistry(
        blankEntityPersistence,
      ).bind(database);
      const organisations =
        entities.getRepository<OrganisationRepository>(
          'OrganisationRepository',
        );
      const people = entities.getRepository<PersonRepository>(
        'PersonRepository',
      );

      const organisation: CanonicalOrganisation = await organisations.create({
        name: 'Example Organisation',
      });
      const person: CanonicalPerson = await people.create({
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.test',
        organisationId: organisation.id,
      });

      expect(await people.load(person.id)).toMatchObject({
        id: person.id,
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.test',
        organisationId: organisation.id,
      });
      expect((await organisations.load(organisation.id))?.name)
        .toBe('Example Organisation');
    } finally {
      await database.close();
    }
  });
});

// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest';
import {
  initializeDatabase as initializeDatabaseWithContribution,
  type AsyncAppPersistence,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import {
  AppDatabaseClient as EngineAppDatabaseClient,
  AppClientError,
} from '../../src/workflows/app-client.js';
import {
  createEntityPersistenceContribution,
  runEntityPersistenceMigrations,
} from '../../src/contracts/entity-persistence.js';
import {
  fixtureEntityPersistence,
} from '../support/fixture-persistence.js';
import {
  getFixtureRegistry,
} from '../support/fixture-contracts.js';
import {
  FixtureAppDatabaseClient as AppDatabaseClient,
  FixtureMockAppClient as MockAppClient,
} from '../support/fixture-app-client.js';
import {
  createOwnedResourceTracker,
} from '../support/owned-resource-tracker.js';

const ownedDatabases = createOwnedResourceTracker();

function initializeDatabase(dbPath: string): DatabaseConnection {
  const database = initializeDatabaseWithContribution(
    dbPath,
    getFixtureRegistry(),
    fixtureEntityPersistence,
  );
  runEntityPersistenceMigrations(
    database,
    fixtureEntityPersistence,
    getFixtureRegistry(),
  );
  ownedDatabases.own(database);
  return database;
}

afterEach(async () => {
  await ownedDatabases.closeAll();
});

function seedAppRegistry(database: DatabaseConnection): void {
  database.prepare(`
    INSERT OR IGNORE INTO systems (id, name, type) VALUES (?, ?, ?)
  `).run('system-destination', 'Destination', 'mysql');
  database.prepare(`
    INSERT OR IGNORE INTO entities (id, name, zod_schema) VALUES (?, ?, ?)
  `).run('entity-profile', 'Profile', '{}');
}

describe('MockAppClient', () => {
  it('returns null for a mapping that does not exist', async () => {
    const client = new MockAppClient();

    await expect(
      client.resolveMapping('entity-profile', 'profile-123', 'destination'),
    ).resolves.toBeNull();
  });

  it('loads fixture mappings', async () => {
    const client = new MockAppClient([{
      entity_id: 'entity-profile',
      internal_id: 'profile-123',
      target_system: 'destination',
      external_id: 'DEST-42',
    }]);

    await expect(
      client.resolveMapping(
        'entity-profile',
        'profile-123',
        'destination',
      ),
    ).resolves.toBe('DEST-42');
  });

  it('creates a mapping idempotently', async () => {
    const client = new MockAppClient();

    await client.replaceMapping(
      'entity-profile',
      'profile-123',
      'destination',
      'DEST-42',
    );
    await client.replaceMapping(
      'entity-profile',
      'profile-123',
      'destination',
      'DEST-42',
    );

    await expect(
      client.resolveMapping(
        'entity-profile',
        'profile-123',
        'destination',
      ),
    ).resolves.toBe('DEST-42');
  });

  it('archives a mock mapping by external identifier', async () => {
    const client = new MockAppClient([{
      entity_id: 'entity-profile',
      internal_id: 'profile-123',
      target_system: 'destination',
      external_id: 'DEST-42',
    }]);

    await client.archiveMappingByExternalId(
      'entity-profile',
      'destination',
      'DEST-42',
    );

    await expect(client.resolveMapping(
      'entity-profile',
      'profile-123',
      'destination',
    )).resolves.toBeNull();
  });
});

describe('AppDatabaseClient errors', () => {
  it('waits for host delivery-state persistence', async () => {
    let releasePersistence: (() => void) | undefined;
    let markPersistenceEntered: (() => void) | undefined;
    const persistenceEntered = new Promise<void>((resolve) => {
      markPersistenceEntered = resolve;
    });
    const persistenceBlocked = new Promise<void>((resolve) => {
      releasePersistence = resolve;
    });
    const database = {} as unknown as AsyncAppPersistence;
    const contribution = createEntityPersistenceContribution({
      repositories: [{
        name: 'RecordRepository',
        entity: 'Record',
        repository: {
          persistDeliveryState() {
            markPersistenceEntered?.();
            return persistenceBlocked.then(() => true);
          },
        },
      }],
      materializers: [{
        name: 'RecordMaterializer',
        entity: 'Record',
        entityId: 'entity-record',
        materialize: () => ({ internalId: 'record-1' }),
      }],
    });
    const client = new EngineAppDatabaseClient(
      database,
      contribution,
    );
    let settled = false;
    const persistence = client.persistDeliveryState(
      'destination.deactivateRecord',
      {
        entityId: 'entity-record',
        internalId: 'record-1',
        targetSystem: 'destination',
        sourceSystem: 'source',
        sourceExternalId: 'SOURCE-1',
      },
      'DEST-1',
      undefined,
    ).then(() => {
      settled = true;
    });

    await persistenceEntered;
    expect(settled).toBe(false);
    releasePersistence?.();
    await persistence;
    expect(settled).toBe(true);
  });

  it('classifies asynchronous persistence failures', async () => {
    const database = {
      async replaceMapping() {
        await Promise.resolve();
        throw Object.assign(new Error('database unavailable'), {
          code: 'DATABASE_UNAVAILABLE',
        });
      },
    } as unknown as AsyncAppPersistence;
    const client = new AppDatabaseClient(database);

    const error = await client
      .replaceMapping('entity-profile', 'profile-123', 'destination', '12')
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AppClientError);
    expect(error).toMatchObject({
      operation: 'replaceMapping',
      reason: 'DATABASE_UNAVAILABLE',
    });
  });

  it('classifies unreadable mappings as DATABASE_UNAVAILABLE', async () => {
    const database = initializeDatabase(':memory:');

    try {
      database.exec('DROP TABLE mappings');
      const client = new AppDatabaseClient(database);

      const error = await client
        .resolveMapping('entity-profile', 'profile-123', 'destination')
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(AppClientError);
      expect(error).toMatchObject({
        operation: 'resolveMapping',
        reason: 'DATABASE_UNAVAILABLE',
      });
    } finally {
      database.close();
    }
  });

  it('classifies constraint failures as CONSTRAINT_VIOLATION', async () => {
    const database = initializeDatabase(':memory:');

    try {
      const client = new AppDatabaseClient(database);

      const error = await client
        .replaceMapping('entity-profile', 'profile-123', 'unknown-system', 'DEST-42')
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(AppClientError);
      expect(error).toMatchObject({
        operation: 'replaceMapping',
        reason: 'CONSTRAINT_VIOLATION',
      });
    } finally {
      database.close();
    }
  });
});

describe('AppDatabaseClient', () => {
  it('persists mappings with the canonical registry on a fresh database', async () => {
    const database = initializeDatabase(':memory:');

    try {
      const client = new AppDatabaseClient(database);

      await client.replaceMapping(
        'entity-profile',
        'profile-1',
        'destination',
        '12',
      );

      await expect(client.resolveMapping(
        'entity-profile',
        'profile-1',
        'destination',
      )).resolves.toBe('12');
    } finally {
      database.close();
    }
  });

  it('maps Destination operations to the canonical Destination System identifier', async () => {
    const database = initializeDatabase(':memory:');

    try {
      seedAppRegistry(database);
      const client = new AppDatabaseClient(database);

      await client.replaceMapping(
        'entity-profile',
        'profile-1',
        'destination',
        '12',
      );

      await expect(client.resolveMapping(
        'entity-profile',
        'profile-1',
        'destination',
      )).resolves.toBe('12');
      await expect(client.resolveCanonicalIdentity(
        'entity-profile',
        'destination',
        '12',
      )).resolves.toBe('profile-1');
    } finally {
      database.close();
    }
  });

  it('uses contributed mapping System identifiers for every mapping path', async () => {
    const database = initializeDatabase(':memory:');

    try {
      seedAppRegistry(database);
      database.prepare(`
        INSERT INTO systems (id, name, type)
        VALUES ('booking-canonical', 'Booking', 'mysql')
      `).run();
      const client = new AppDatabaseClient(
        database,
        createEntityPersistenceContribution({
          mappingSystemIds: {
            booking: 'booking-canonical',
          },
        }),
      );

      await client.replaceMapping(
        'entity-profile',
        'profile-1',
        'booking',
        'BOOKING-1',
      );
      await expect(client.resolveCanonicalIdentity(
        'entity-profile',
        'booking',
        'BOOKING-1',
      )).resolves.toBe('profile-1');
      await client.archiveMapping(
        'entity-profile',
        'profile-1',
        'booking',
      );
      await expect(client.resolveMapping(
        'entity-profile',
        'profile-1',
        'booking',
      )).resolves.toBeNull();
    } finally {
      database.close();
    }
  });

  it('uses a host-supplied entity repository', async () => {
    const database = initializeDatabase(':memory:');
    const identity = {
      id: 'host-identity-1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
    };
    const create = (receivedDatabase: unknown, projection: unknown) => {
      expect(receivedDatabase).toBe(database);
      expect(projection).toEqual({ email: 'ada@example.com' });
      return identity;
    };
    const client = new AppDatabaseClient(
      database,
      createEntityPersistenceContribution({
        repositories: [{
          name: 'IdentityRepository',
          entity: 'Identity',
          repository: { create },
        }],
      }),
    );

    try {
      await expect(client.createIdentity({ email: 'ada@example.com' }))
        .resolves.toBe(identity);
    } finally {
      database.close();
    }
  });

  it('creates and loads UUID-backed Identity and Profile records', async () => {
    const database = initializeDatabase(':memory:');

    try {
      const client = new AppDatabaseClient(database);
      const identity = await client.createIdentity({
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
      });
      const profile = await client.createProfile({ identityId: identity.id });

      expect(identity.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(profile.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      await expect(client.loadIdentity(identity.id)).resolves.toMatchObject({
        id: identity.id,
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        deletedAt: null,
      });
      await expect(client.loadProfile(profile.id)).resolves.toMatchObject({
        id: profile.id,
        identityId: identity.id,
        managerProfileId: null,
        deletedAt: null,
      });
    } finally {
      database.close();
    }
  });

  it('updates only persistent Identity and Profile projections', async () => {
    const database = initializeDatabase(':memory:');

    try {
      const client = new AppDatabaseClient(database);
      const managerIdentity = await client.createIdentity({ email: 'boss@example.com' });
      const manager = await client.createProfile({ identityId: managerIdentity.id });
      const identity = await client.createIdentity({ email: 'old@example.com' });
      const profile = await client.createProfile({ identityId: identity.id });

      await client.updateIdentityProjection(identity.id, {
        firstName: 'Grace',
        email: 'grace@example.com',
      });
      await client.updateProfileProjection(profile.id, {
        managerProfileId: manager.id,
      });

      await expect(client.loadIdentity(identity.id)).resolves.toMatchObject({
        firstName: 'Grace',
        lastName: null,
        email: 'grace@example.com',
      });
      await expect(client.loadProfile(profile.id)).resolves.toMatchObject({
        identityId: identity.id,
        managerProfileId: manager.id,
      });
    } finally {
      database.close();
    }
  });

  it('returns null when a mapping does not exist', async () => {
    const database = initializeDatabase(':memory:');

    try {
      const client = new AppDatabaseClient(database);

      await expect(
        client.resolveMapping(
          'entity-profile',
          'profile-123',
          'destination',
        ),
      ).resolves.toBeNull();
    } finally {
      database.close();
    }
  });

  it('returns null for a mapping that is not mapped', async () => {
    const database = initializeDatabase(':memory:');

    try {
      seedAppRegistry(database);
      database.prepare(`
        INSERT INTO mappings (
          id, entity_id, system_id, internal_id, external_id, state
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        'mapping-1',
        'entity-profile',
        'system-destination',
        'profile-123',
        'DEST-42',
        'PENDING_MANUAL_REVIEW',
      );
      const client = new AppDatabaseClient(database);

      await expect(
        client.resolveMapping(
          'entity-profile',
          'profile-123',
          'destination',
        ),
      ).resolves.toBeNull();
    } finally {
      database.close();
    }
  });

  it('returns an existing mapped external identifier', async () => {
    const database = initializeDatabase(':memory:');

    try {
      seedAppRegistry(database);
      database.prepare(`
        INSERT INTO mappings (
          id, entity_id, system_id, internal_id, external_id, state
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        'mapping-1',
        'entity-profile',
        'system-destination',
        'profile-123',
        'DEST-42',
        'MAPPED',
      );
      const client = new AppDatabaseClient(database);

      await expect(
        client.resolveMapping(
          'entity-profile',
          'profile-123',
          'destination',
        ),
      ).resolves.toBe('DEST-42');
    } finally {
      database.close();
    }
  });

  it('creates a mapping idempotently', async () => {
    const database = initializeDatabase(':memory:');

    try {
      seedAppRegistry(database);
      const client = new AppDatabaseClient(database);

      await client.replaceMapping(
        'entity-profile',
        'profile-123',
        'destination',
        'DEST-42',
      );
      await client.replaceMapping(
        'entity-profile',
        'profile-123',
        'destination',
        'DEST-42',
      );

      await expect(
        client.resolveMapping(
          'entity-profile',
          'profile-123',
          'destination',
        ),
      ).resolves.toBe('DEST-42');
    } finally {
      database.close();
    }
  });

  it('archives replaced mappings and removed external identities', async () => {
    const database = initializeDatabase(':memory:');

    try {
      seedAppRegistry(database);
      const client = new AppDatabaseClient(database);
      const externalSystem = 'destination';

      await client.replaceMapping(
        'entity-profile',
        'profile-123',
        externalSystem,
        'DEST-41',
      );
      await client.replaceMapping(
        'entity-profile',
        'profile-123',
        externalSystem,
        'DEST-42',
      );
      await expect(client.resolveMapping(
        'entity-profile',
        'profile-123',
        externalSystem,
      )).resolves.toBe('DEST-42');

      const beforeArchive = database.prepare(`
        SELECT external_id, state, archived_at
        FROM mappings
        ORDER BY external_id
      `).all();
      expect(beforeArchive).toEqual([
        { external_id: 'DEST-41', state: 'ARCHIVED', archived_at: expect.any(String) },
        { external_id: 'DEST-42', state: 'MAPPED', archived_at: null },
      ]);

      await client.archiveMappingByExternalId(
        'entity-profile',
        externalSystem,
        'DEST-42',
      );
      await expect(client.resolveMapping(
        'entity-profile',
        'profile-123',
        externalSystem,
      )).resolves.toBeNull();
      expect(database.prepare(`
        SELECT external_id, state, archived_at
        FROM mappings
        ORDER BY external_id
      `).all()).toEqual([
        { external_id: 'DEST-41', state: 'ARCHIVED', archived_at: expect.any(String) },
        { external_id: 'DEST-42', state: 'ARCHIVED', archived_at: expect.any(String) },
      ]);
    } finally {
      database.close();
    }
  });

  it('archives the reverse mapping when an external identifier moves', async () => {
    for (const createClient of [
      () => new MockAppClient(),
      () => {
        const database = initializeDatabase(':memory:');
        seedAppRegistry(database);
        return {
          client: new AppDatabaseClient(database),
          close: () => database.close(),
          database,
        };
      },
    ]) {
      const instance = createClient();
      const client = 'client' in instance ? instance.client : instance;
      const database = 'database' in instance ? instance.database : undefined;

      try {
        await client.replaceMapping(
          'entity-profile',
          'profile-1',
          'destination',
          'DEST-42',
        );
        await client.replaceMapping(
          'entity-profile',
          'profile-2',
          'destination',
          'DEST-42',
        );

        await expect(client.resolveMapping(
          'entity-profile',
          'profile-1',
          'destination',
        )).resolves.toBeNull();
        await expect(client.resolveMapping(
          'entity-profile',
          'profile-2',
          'destination',
        )).resolves.toBe('DEST-42');
        if (database !== undefined) {
          expect(database.prepare(`
            SELECT internal_id, state FROM mappings
            ORDER BY internal_id
          `).all()).toEqual([
            { internal_id: 'profile-1', state: 'ARCHIVED' },
            { internal_id: 'profile-2', state: 'MAPPED' },
          ]);
        }
      } finally {
        if ('close' in instance) {
          instance.close();
        }
      }
    }
  });

  it('rejects inactive relationship references', async () => {
    const database = initializeDatabase(':memory:');

    try {
      const client = new AppDatabaseClient(database);
      const identity = await client.createIdentity({});
      await client.softDeleteIdentity(identity.id);

      await expect(client.createProfile({
        identityId: identity.id,
      })).rejects.toMatchObject({
        operation: 'createProfile',
        reason: 'CONSTRAINT_VIOLATION',
      });
    } finally {
      database.close();
    }
  });

  it('scopes active mapping deletion guards by entity', async () => {
    const database = initializeDatabase(':memory:');

    try {
      seedAppRegistry(database);
      database.prepare(`
        INSERT OR IGNORE INTO entities (id, name, zod_schema) VALUES (?, ?, ?)
      `).run('entity-identity', 'Identity', '{}');
      const client = new AppDatabaseClient(database);
      const identity = await client.createIdentity({});
      const profile = await client.createProfile({ identityId: identity.id });
      await client.replaceMapping(
        'entity-identity',
        profile.id,
        'destination',
        'IDENTITY-1',
      );

      await client.softDeleteProfile(profile.id);
      await expect(client.loadProfile(profile.id)).resolves.toMatchObject({
        deletedAt: expect.any(String),
      });
    } finally {
      database.close();
    }
  });

  it('retains identities while required mappings or roles remain active', async () => {
    const database = initializeDatabase(':memory:');

    try {
      seedAppRegistry(database);
      const client = new AppDatabaseClient(database);
      const managerIdentity = await client.createIdentity({ email: 'manager@example.com' });
      const manager = await client.createProfile({ identityId: managerIdentity.id });
      const reportIdentity = await client.createIdentity({ email: 'report@example.com' });
      const report = await client.createProfile({
        identityId: reportIdentity.id,
        managerProfileId: manager.id,
      });
      await client.replaceMapping(
        'entity-profile',
        manager.id,
        'destination',
        'DEST-1',
      );

      await expect(client.softDeleteProfile(manager.id)).rejects.toMatchObject({
        operation: 'softDeleteProfile',
        reason: 'CONSTRAINT_VIOLATION',
      });
      await client.archiveMapping('entity-profile', manager.id, 'destination');
      await expect(client.softDeleteProfile(manager.id)).rejects.toMatchObject({
        reason: 'CONSTRAINT_VIOLATION',
      });
      await expect(client.softDeleteIdentity(managerIdentity.id)).rejects.toMatchObject({
        reason: 'CONSTRAINT_VIOLATION',
      });

      await client.softDeleteProfile(report.id);
      await client.softDeleteProfile(manager.id);
      await client.softDeleteIdentity(managerIdentity.id);
      await client.softDeleteIdentity(reportIdentity.id);

      await expect(client.loadProfile(manager.id)).resolves.toMatchObject({
        deletedAt: expect.any(String),
      });
      await expect(client.loadIdentity(managerIdentity.id)).resolves.toMatchObject({
        deletedAt: expect.any(String),
      });
    } finally {
      database.close();
    }
  });

  it('updates the external identifier for an existing mapping', async () => {
    const database = initializeDatabase(':memory:');

    try {
      seedAppRegistry(database);
      const client = new AppDatabaseClient(database);

      await client.replaceMapping(
        'entity-profile',
        'profile-123',
        'destination',
        'DEST-41',
      );
      await client.replaceMapping(
        'entity-profile',
        'profile-123',
        'destination',
        'DEST-42',
      );

      await expect(
        client.resolveMapping(
          'entity-profile',
          'profile-123',
          'destination',
        ),
      ).resolves.toBe('DEST-42');
    } finally {
      database.close();
    }
  });
});

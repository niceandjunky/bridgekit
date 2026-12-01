// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  initializeDatabase as initializeDatabaseWithContribution,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import {
  AppClientError,
} from '../../src/webhooks/app-client.js';
import {
  createEntityPersistenceContribution,
} from '../../src/contracts/entity-persistence.js';
import {
  personEmployeeEntityPersistence,
} from '../../../../apps/hr-learning/src/systems/app/entity-persistence.js';
import {
  getPersonEmployeeRegistry,
} from '../../../../apps/hr-learning/src/systems/contracts/person-employee.registry.js';
import {
  AppDatabaseClient,
  MockAppClient,
} from '../support/person-employee-app-client.js';

function initializeDatabase(dbPath: string): DatabaseConnection {
  return initializeDatabaseWithContribution(
    dbPath,
    getPersonEmployeeRegistry(),
    personEmployeeEntityPersistence,
  );
}

function seedAppRegistry(database: DatabaseConnection): void {
  database.prepare(`
    INSERT OR IGNORE INTO systems (id, name, type) VALUES (?, ?, ?)
  `).run('system-learning', 'Learning', 'mysql');
  database.prepare(`
    INSERT OR IGNORE INTO entities (id, name, zod_schema) VALUES (?, ?, ?)
  `).run('entity-employee', 'Employee', '{}');
}

describe('MockAppClient', () => {
  it('returns null for a mapping that does not exist', async () => {
    const client = new MockAppClient();

    await expect(
      client.resolveMapping('entity-employee', 'employee-123', 'learning'),
    ).resolves.toBeNull();
  });

  it('loads fixture mappings', async () => {
    const client = new MockAppClient([{
      entity_id: 'entity-employee',
      internal_id: 'employee-123',
      target_system: 'learning',
      external_id: 'LEARN-42',
    }]);

    await expect(
      client.resolveMapping(
        'entity-employee',
        'employee-123',
        'learning',
      ),
    ).resolves.toBe('LEARN-42');
  });

  it('creates a mapping idempotently', async () => {
    const client = new MockAppClient();

    await client.replaceMapping(
      'entity-employee',
      'employee-123',
      'learning',
      'LEARN-42',
    );
    await client.replaceMapping(
      'entity-employee',
      'employee-123',
      'learning',
      'LEARN-42',
    );

    await expect(
      client.resolveMapping(
        'entity-employee',
        'employee-123',
        'learning',
      ),
    ).resolves.toBe('LEARN-42');
  });

  it('archives a mock mapping by external identifier', async () => {
    const client = new MockAppClient([{
      entity_id: 'entity-employee',
      internal_id: 'employee-123',
      target_system: 'learning',
      external_id: 'LEARN-42',
    }]);

    await client.archiveMappingByExternalId(
      'entity-employee',
      'learning',
      'LEARN-42',
    );

    await expect(client.resolveMapping(
      'entity-employee',
      'employee-123',
      'learning',
    )).resolves.toBeNull();
  });
});

describe('AppDatabaseClient errors', () => {
  it('classifies unreadable mappings as DATABASE_UNAVAILABLE', async () => {
    const database = initializeDatabase(':memory:');

    try {
      database.exec('DROP TABLE mappings');
      const client = new AppDatabaseClient(database);

      const error = await client
        .resolveMapping('entity-employee', 'employee-123', 'learning')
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
        .replaceMapping('entity-employee', 'employee-123', 'unknown-system', 'LEARN-42')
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
        'entity-employee',
        'employee-1',
        'learning',
        '12',
      );

      await expect(client.resolveMapping(
        'entity-employee',
        'employee-1',
        'learning',
      )).resolves.toBe('12');
    } finally {
      database.close();
    }
  });

  it('maps Learning operations to the canonical Learning System identifier', async () => {
    const database = initializeDatabase(':memory:');

    try {
      seedAppRegistry(database);
      const client = new AppDatabaseClient(database);

      await client.replaceMapping(
        'entity-employee',
        'employee-1',
        'learning',
        '12',
      );

      await expect(client.resolveMapping(
        'entity-employee',
        'employee-1',
        'learning',
      )).resolves.toBe('12');
      await expect(client.resolveCanonicalIdentity(
        'entity-employee',
        'learning',
        '12',
      )).resolves.toBe('employee-1');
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
        'entity-employee',
        'employee-1',
        'booking',
        'BOOKING-1',
      );
      await expect(client.resolveCanonicalIdentity(
        'entity-employee',
        'booking',
        'BOOKING-1',
      )).resolves.toBe('employee-1');
      await client.archiveMapping(
        'entity-employee',
        'employee-1',
        'booking',
      );
      await expect(client.resolveMapping(
        'entity-employee',
        'employee-1',
        'booking',
      )).resolves.toBeNull();
    } finally {
      database.close();
    }
  });

  it('uses a host-supplied entity repository', async () => {
    const database = initializeDatabase(':memory:');
    const person = {
      id: 'host-person-1',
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
      return person;
    };
    const client = new AppDatabaseClient(
      database,
      createEntityPersistenceContribution({
        repositories: [{
          name: 'PersonRepository',
          entity: 'Person',
          repository: { create },
        }],
      }),
    );

    try {
      await expect(client.createPerson({ email: 'ada@example.com' }))
        .resolves.toBe(person);
    } finally {
      database.close();
    }
  });

  it('creates and loads UUID-backed Person and Employee records', async () => {
    const database = initializeDatabase(':memory:');

    try {
      const client = new AppDatabaseClient(database);
      const person = await client.createPerson({
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
      });
      const employee = await client.createEmployee({ personId: person.id });

      expect(person.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(employee.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      await expect(client.loadPerson(person.id)).resolves.toMatchObject({
        id: person.id,
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        deletedAt: null,
      });
      await expect(client.loadEmployee(employee.id)).resolves.toMatchObject({
        id: employee.id,
        personId: person.id,
        managerEmployeeId: null,
        deletedAt: null,
      });
    } finally {
      database.close();
    }
  });

  it('updates only persistent Person and Employee projections', async () => {
    const database = initializeDatabase(':memory:');

    try {
      const client = new AppDatabaseClient(database);
      const managerPerson = await client.createPerson({ email: 'boss@example.com' });
      const manager = await client.createEmployee({ personId: managerPerson.id });
      const person = await client.createPerson({ email: 'old@example.com' });
      const employee = await client.createEmployee({ personId: person.id });

      await client.updatePersonProjection(person.id, {
        firstName: 'Grace',
        email: 'grace@example.com',
      });
      await client.updateEmployeeProjection(employee.id, {
        managerEmployeeId: manager.id,
      });

      await expect(client.loadPerson(person.id)).resolves.toMatchObject({
        firstName: 'Grace',
        lastName: null,
        email: 'grace@example.com',
      });
      await expect(client.loadEmployee(employee.id)).resolves.toMatchObject({
        personId: person.id,
        managerEmployeeId: manager.id,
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
          'entity-employee',
          'employee-123',
          'learning',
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
        'entity-employee',
        'system-learning',
        'employee-123',
        'LEARN-42',
        'PENDING_MANUAL_REVIEW',
      );
      const client = new AppDatabaseClient(database);

      await expect(
        client.resolveMapping(
          'entity-employee',
          'employee-123',
          'learning',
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
        'entity-employee',
        'system-learning',
        'employee-123',
        'LEARN-42',
        'MAPPED',
      );
      const client = new AppDatabaseClient(database);

      await expect(
        client.resolveMapping(
          'entity-employee',
          'employee-123',
          'learning',
        ),
      ).resolves.toBe('LEARN-42');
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
        'entity-employee',
        'employee-123',
        'learning',
        'LEARN-42',
      );
      await client.replaceMapping(
        'entity-employee',
        'employee-123',
        'learning',
        'LEARN-42',
      );

      await expect(
        client.resolveMapping(
          'entity-employee',
          'employee-123',
          'learning',
        ),
      ).resolves.toBe('LEARN-42');
    } finally {
      database.close();
    }
  });

  it('archives replaced mappings and removed external identities', async () => {
    const database = initializeDatabase(':memory:');

    try {
      seedAppRegistry(database);
      const client = new AppDatabaseClient(database);
      const externalSystem = 'learning';

      await client.replaceMapping(
        'entity-employee',
        'employee-123',
        externalSystem,
        'LEARN-41',
      );
      await client.replaceMapping(
        'entity-employee',
        'employee-123',
        externalSystem,
        'LEARN-42',
      );
      await expect(client.resolveMapping(
        'entity-employee',
        'employee-123',
        externalSystem,
      )).resolves.toBe('LEARN-42');

      const beforeArchive = database.prepare(`
        SELECT external_id, state, archived_at
        FROM mappings
        ORDER BY external_id
      `).all();
      expect(beforeArchive).toEqual([
        { external_id: 'LEARN-41', state: 'ARCHIVED', archived_at: expect.any(String) },
        { external_id: 'LEARN-42', state: 'MAPPED', archived_at: null },
      ]);

      await client.archiveMappingByExternalId(
        'entity-employee',
        externalSystem,
        'LEARN-42',
      );
      await expect(client.resolveMapping(
        'entity-employee',
        'employee-123',
        externalSystem,
      )).resolves.toBeNull();
      expect(database.prepare(`
        SELECT external_id, state, archived_at
        FROM mappings
        ORDER BY external_id
      `).all()).toEqual([
        { external_id: 'LEARN-41', state: 'ARCHIVED', archived_at: expect.any(String) },
        { external_id: 'LEARN-42', state: 'ARCHIVED', archived_at: expect.any(String) },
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
          'entity-employee',
          'employee-1',
          'learning',
          'LEARN-42',
        );
        await client.replaceMapping(
          'entity-employee',
          'employee-2',
          'learning',
          'LEARN-42',
        );

        await expect(client.resolveMapping(
          'entity-employee',
          'employee-1',
          'learning',
        )).resolves.toBeNull();
        await expect(client.resolveMapping(
          'entity-employee',
          'employee-2',
          'learning',
        )).resolves.toBe('LEARN-42');
        if (database !== undefined) {
          expect(database.prepare(`
            SELECT internal_id, state FROM mappings
            ORDER BY internal_id
          `).all()).toEqual([
            { internal_id: 'employee-1', state: 'ARCHIVED' },
            { internal_id: 'employee-2', state: 'MAPPED' },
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
      const person = await client.createPerson({});
      await client.softDeletePerson(person.id);

      await expect(client.createEmployee({
        personId: person.id,
      })).rejects.toMatchObject({
        operation: 'createEmployee',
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
      `).run('entity-person', 'Person', '{}');
      const client = new AppDatabaseClient(database);
      const person = await client.createPerson({});
      const employee = await client.createEmployee({ personId: person.id });
      await client.replaceMapping(
        'entity-person',
        employee.id,
        'learning',
        'PERSON-1',
      );

      await client.softDeleteEmployee(employee.id);
      await expect(client.loadEmployee(employee.id)).resolves.toMatchObject({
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
      const managerPerson = await client.createPerson({ email: 'manager@example.com' });
      const manager = await client.createEmployee({ personId: managerPerson.id });
      const reportPerson = await client.createPerson({ email: 'report@example.com' });
      const report = await client.createEmployee({
        personId: reportPerson.id,
        managerEmployeeId: manager.id,
      });
      await client.replaceMapping(
        'entity-employee',
        manager.id,
        'learning',
        'LEARN-1',
      );

      await expect(client.softDeleteEmployee(manager.id)).rejects.toMatchObject({
        operation: 'softDeleteEmployee',
        reason: 'CONSTRAINT_VIOLATION',
      });
      await client.archiveMapping('entity-employee', manager.id, 'learning');
      await expect(client.softDeleteEmployee(manager.id)).rejects.toMatchObject({
        reason: 'CONSTRAINT_VIOLATION',
      });
      await expect(client.softDeletePerson(managerPerson.id)).rejects.toMatchObject({
        reason: 'CONSTRAINT_VIOLATION',
      });

      await client.softDeleteEmployee(report.id);
      await client.softDeleteEmployee(manager.id);
      await client.softDeletePerson(managerPerson.id);
      await client.softDeletePerson(reportPerson.id);

      await expect(client.loadEmployee(manager.id)).resolves.toMatchObject({
        deletedAt: expect.any(String),
      });
      await expect(client.loadPerson(managerPerson.id)).resolves.toMatchObject({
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
        'entity-employee',
        'employee-123',
        'learning',
        'LEARN-41',
      );
      await client.replaceMapping(
        'entity-employee',
        'employee-123',
        'learning',
        'LEARN-42',
      );

      await expect(
        client.resolveMapping(
          'entity-employee',
          'employee-123',
          'learning',
        ),
      ).resolves.toBe('LEARN-42');
    } finally {
      database.close();
    }
  });
});

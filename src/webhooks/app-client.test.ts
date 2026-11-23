import { describe, expect, it } from 'vitest';
import {
  initializeDatabase,
  type DatabaseConnection,
} from '../db/database.js';
import {
  AppDatabaseClient,
  MockAppClient,
} from './app-client.js';

function seedAppRegistry(database: DatabaseConnection): void {
  database.prepare(`
    INSERT INTO systems (id, name, type) VALUES (?, ?, ?)
  `).run('learning', 'Learning', 'mysql');
  database.prepare(`
    INSERT INTO entities (id, name, zod_schema) VALUES (?, ?, ?)
  `).run('entity-employee', 'Employee', '{}');
}

describe('MockAppClient', () => {
  it('returns null for a mapping that does not exist', async () => {
    const client = new MockAppClient();

    await expect(
      client.getMapping('entity-employee', 'employee-123', 'learning'),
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
      client.getMapping(
        'entity-employee',
        'employee-123',
        'learning',
      ),
    ).resolves.toBe('LEARN-42');
  });

  it('creates a mapping idempotently', async () => {
    const client = new MockAppClient();

    await client.createMapping(
      'entity-employee',
      'employee-123',
      'learning',
      'LEARN-42',
    );
    await client.createMapping(
      'entity-employee',
      'employee-123',
      'learning',
      'LEARN-42',
    );

    await expect(
      client.getMapping(
        'entity-employee',
        'employee-123',
        'learning',
      ),
    ).resolves.toBe('LEARN-42');
  });
});

describe('AppDatabaseClient', () => {
  it('returns null when a mapping does not exist', async () => {
    const database = initializeDatabase(':memory:');

    try {
      const client = new AppDatabaseClient(database);

      await expect(
        client.getMapping(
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
        'learning',
        'employee-123',
        'LEARN-42',
        'PENDING_MANUAL_REVIEW',
      );
      const client = new AppDatabaseClient(database);

      await expect(
        client.getMapping(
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
        'learning',
        'employee-123',
        'LEARN-42',
        'MAPPED',
      );
      const client = new AppDatabaseClient(database);

      await expect(
        client.getMapping(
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

      await client.createMapping(
        'entity-employee',
        'employee-123',
        'learning',
        'LEARN-42',
      );
      await client.createMapping(
        'entity-employee',
        'employee-123',
        'learning',
        'LEARN-42',
      );

      await expect(
        client.getMapping(
          'entity-employee',
          'employee-123',
          'learning',
        ),
      ).resolves.toBe('LEARN-42');
    } finally {
      database.close();
    }
  });

  it('updates the external identifier for an existing mapping', async () => {
    const database = initializeDatabase(':memory:');

    try {
      seedAppRegistry(database);
      const client = new AppDatabaseClient(database);

      await client.createMapping(
        'entity-employee',
        'employee-123',
        'learning',
        'LEARN-41',
      );
      await client.createMapping(
        'entity-employee',
        'employee-123',
        'learning',
        'LEARN-42',
      );

      await expect(
        client.getMapping(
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

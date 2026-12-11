// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest';
import { createDatabaseAdapter } from '@niceandjunky/bridgekit-baseline';
import {
  createAsyncEntityPersistenceContribution,
  createEntityPersistenceContribution,
  EntityPersistenceRegistry,
  mergeEntityPersistenceContributions,
  runAsyncEntityPersistenceMigrations,
  runEntityPersistenceMigrations,
  type EntityMaterializationContext,
  type EntityMaterializationIntent,
  type AsyncEntityPersistenceSession,
  type EntityPersistenceDatabase,
} from './entity-persistence.js';

function createDatabase(): EntityPersistenceDatabase {
  const rows = new Map<string, number | undefined>();
  return {
    exec: (sql) => {
      if (
        sql.includes('CREATE TABLE IF NOT EXISTS _entity_schema_version')
        || sql.includes(
          'ALTER TABLE _entity_schema_version ADD COLUMN version INTEGER',
        )
      ) {
        return undefined;
      }
      throw new Error(`Unexpected exec: ${sql}`);
    },
    prepare: (sql) => ({
      all: () => sql.includes('PRAGMA table_info(_entity_schema_version)')
        ? [{ name: 'name' }, { name: 'version' }]
        : [],
      get: (value?: string | number) => {
        if (sql.includes('FROM _entity_schema_version')) {
          if (typeof value === 'number') {
            const row = [...rows].find(([, version]) => version === value);
            return row === undefined ? undefined : { name: row[0] };
          }
          return rows.has(String(value)) ? { name: value } : undefined;
        }
        return undefined;
      },
      run: (name?: string, version?: number) => {
        if (
          name !== undefined
          && sql.includes('INSERT INTO _entity_schema_version')
        ) {
          rows.set(String(name), version);
        }
        return { changes: 1 };
      },
    }),
    transaction: (operation) => operation,
  };
}

const ownedSessions = new Set<{ close(): Promise<void> }>();

function ownSession<T extends { close(): Promise<void> }>(session: T): T {
  ownedSessions.add(session);
  return session;
}

afterEach(async () => {
  for (const session of ownedSessions) {
    await session.close();
  }
  ownedSessions.clear();
});

describe('entity persistence contribution', () => {
  it('runs reviewed migrations in declaration order before schema validation', () => {
    const calls: string[] = [];
    const contribution = createEntityPersistenceContribution({
      migrations: [
        {
          name: 'base',
          apply: () => calls.push('base'),
        },
        {
          name: 'entities',
          dependsOn: ['base'],
          apply: () => calls.push('entities'),
          validate: () => calls.push('validate'),
        },
      ],
    });

    runEntityPersistenceMigrations(
      createDatabase(),
      contribution,
    );

    expect(calls).toEqual(['base', 'entities', 'validate']);
  });

  it('runs asynchronous migrations in order with normalized values', async () => {
    const session = ownSession(await createDatabaseAdapter({
      type: 'sqlite',
      connectionString: ':memory:',
    }));
    const calls: string[] = [];
    const contribution = createAsyncEntityPersistenceContribution({
      migrations: [
        {
          name: 'records',
          apply: async (database) => {
            calls.push('records');
            await database.execute(`
              CREATE TABLE async_records (
                id INTEGER PRIMARY KEY,
                active BOOLEAN NOT NULL,
                metadata JSON,
                created_at DATETIME NOT NULL
              )
            `);
          },
        },
        {
          name: 'seed',
          dependsOn: ['records'],
          apply: async (database) => {
            calls.push('seed');
            await database.execute(
              `INSERT INTO async_records
                 (id, active, metadata, created_at)
               VALUES (?, ?, ?, ?)`,
              [
                1,
                true,
                { source: 'async' },
                new Date('2026-12-09T20:19:07.448Z'),
              ],
            );
          },
          validate: async (database) => {
            calls.push('validate');
            await database.execute('SELECT * FROM async_records');
          },
        },
      ],
    });

    await runAsyncEntityPersistenceMigrations(session, contribution);
    const records = await session.execute(
      'SELECT active, metadata, created_at FROM async_records',
    );

    expect(calls).toEqual(['records', 'seed', 'validate']);
    expect(records.rows).toEqual([{
      active: true,
      metadata: { source: 'async' },
      created_at: '2026-12-09T20:19:07.448Z',
    }]);
    await session.close();
  });

  it('rolls back a failed asynchronous SQLite migration', async () => {
    const session = ownSession(await createDatabaseAdapter({
      type: 'sqlite',
      connectionString: ':memory:',
    }));
    const contribution = createAsyncEntityPersistenceContribution({
      migrations: [
        {
          name: 'records',
          apply: async (database) => {
            await database.execute(`
              CREATE TABLE rollback_records (id INTEGER PRIMARY KEY)
            `);
          },
        },
        {
          name: 'seed',
          dependsOn: ['records'],
          apply: async (database) => {
            await database.execute(
              'INSERT INTO rollback_records (id) VALUES (?)',
              [1],
            );
            throw new Error('reject migration');
          },
        },
      ],
    });

    await expect(
      runAsyncEntityPersistenceMigrations(session, contribution),
    ).rejects.toThrow('reject migration');
    await expect(session.execute(
      'SELECT id FROM rollback_records',
    )).resolves.toEqual({
      rows: [],
      affectedRows: 0,
    });
    await expect(session.execute(
      'SELECT name FROM _entity_schema_version ORDER BY name',
    )).resolves.toEqual({
      rows: [{ name: 'records' }],
      affectedRows: 0,
    });
    await session.close();
  });

  it('runs Client migration history on PostgreSQL', async () => {
    let executed = false;
    const database: AsyncEntityPersistenceSession = {
      dialect: 'postgres',
      execute: async <Row extends Record<string, unknown>>() => {
        executed = true;
        return { rows: [] as Row[], affectedRows: 0 };
      },
      transaction: async (operation) => operation(database),
    };

    await expect(runAsyncEntityPersistenceMigrations(
      database,
      createAsyncEntityPersistenceContribution({}),
    )).resolves.toBeUndefined();
    expect(executed).toBe(true);
  });

  it.each([
    {
      name: 'duplicate version',
      migrations: [
        {
          version: 1,
          name: 'records-v1',
          apply: () => undefined,
        },
        {
          version: 1,
          name: 'projections-v1',
          apply: () => undefined,
        },
      ],
      message: 'Duplicate migration version 1',
    },
    {
      name: 'missing dependency',
      migrations: [{
        name: 'entities',
        dependsOn: ['missing'],
        apply: () => undefined,
      }],
      message: 'Migration entities references unknown dependency missing',
    },
    {
      name: 'dependency cycle',
      migrations: [
        {
          name: 'records',
          dependsOn: ['projections'],
          apply: () => undefined,
        },
        {
          name: 'projections',
          dependsOn: ['records'],
          apply: () => undefined,
        },
      ],
      message: 'Migration records references dependency projections before it is declared',
    },
  ])('rejects a $name', ({ migrations, message }) => {
    expect(() => createEntityPersistenceContribution({ migrations }))
      .toThrow(message);
  });

  it('invokes a focused host materializer with its declared repository', async () => {
    const repository = {
      create: () => ({ id: 'record-1' }),
    };
    const contribution = createEntityPersistenceContribution({
      repositories: [{
        name: 'RecordRepository',
        entity: 'Record',
        repository,
      }],
      materializers: [{
        name: 'RecordMaterializer',
        entity: 'Record',
        entityId: 'entity-record',
        materialize: (intent, context) => {
          expect(intent).toEqual({ entityId: 'entity-record', value: 42 });
          expect(context.repositories.get('RecordRepository'))
            .toBe(repository);
          return { internalId: 'record-42' };
        },
      }],
    });
    const registry = new EntityPersistenceRegistry(contribution);

    await expect(registry.materialize(
      createDatabase(),
      { entityId: 'entity-record', value: 42 },
    )).resolves.toEqual({ internalId: 'record-42' });
  });

  it('lets host repositories and materializers replace base entries', async () => {
    const baseRepository = { load: () => undefined };
    const hostRepository = { load: () => ({ id: 'host-entity' }) };
    const baseMaterializer = {
      name: 'BaseMaterializer',
      entity: 'Record',
      entityId: 'entity-record',
      materialize: (
        _intent: EntityMaterializationIntent,
        context: EntityMaterializationContext,
      ) => ({
        internalId: context.repositoriesByEntity.get('Record') ===
          hostRepository
          ? 'host'
          : 'base',
      }),
    };

    const merged = mergeEntityPersistenceContributions(
      createEntityPersistenceContribution({
        repositories: [{
          name: 'RecordRepository',
          entity: 'Record',
          repository: baseRepository,
        }],
        materializers: [baseMaterializer],
      }),
      createEntityPersistenceContribution({
        repositories: [{
          name: 'HostRecordRepository',
          entity: 'Record',
          repository: hostRepository,
        }],
        materializers: [],
      }),
    );
    const registry = new EntityPersistenceRegistry(merged);

    expect(registry.getRepositoryForEntity('Record')).toBe(hostRepository);
    await expect(registry.materialize(createDatabase(), {
      entityId: 'entity-record',
    })).resolves.toEqual({ internalId: 'host' });
  });
});

// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  createEntityPersistenceContribution,
  EntityPersistenceRegistry,
  mergeEntityPersistenceContributions,
  runEntityPersistenceMigrations,
  type EntityMaterializationContext,
  type EntityMaterializationIntent,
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

  it('invokes a focused host materializer with its declared repository', () => {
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

    expect(registry.materialize(
      createDatabase(),
      { entityId: 'entity-record', value: 42 },
    )).toEqual({ internalId: 'record-42' });
  });

  it('lets host repositories and materializers replace compatibility entries', () => {
    const compatibilityRepository = { load: () => undefined };
    const hostRepository = { load: () => ({ id: 'host-entity' }) };
    const compatibilityMaterializer = {
      name: 'CompatibilityMaterializer',
      entity: 'Record',
      entityId: 'entity-record',
      materialize: (
        _intent: EntityMaterializationIntent,
        context: EntityMaterializationContext,
      ) => ({
        internalId: context.repositoriesByEntity.get('Record') ===
          hostRepository
          ? 'host'
          : 'compatibility',
      }),
    };

    const merged = mergeEntityPersistenceContributions(
      createEntityPersistenceContribution({
        repositories: [{
          name: 'RecordRepository',
          entity: 'Record',
          repository: compatibilityRepository,
        }],
        materializers: [compatibilityMaterializer],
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
    expect(registry.materialize(createDatabase(), {
      entityId: 'entity-record',
    })).toEqual({ internalId: 'host' });
  });
});

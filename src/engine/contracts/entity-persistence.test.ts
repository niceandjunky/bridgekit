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
  const rows = new Set<string>();
  return {
    exec: (sql) => {
      if (sql.includes('CREATE TABLE IF NOT EXISTS _entity_schema_version')) {
        return undefined;
      }
      throw new Error(`Unexpected exec: ${sql}`);
    },
    prepare: (sql) => ({
      all: () => [],
      get: (name?: string) => {
        if (sql.includes('FROM _entity_schema_version')) {
          return rows.has(String(name)) ? { name } : undefined;
        }
        return undefined;
      },
      run: (name?: string) => {
        if (name !== undefined) {
          rows.add(String(name));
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
          name: 'people',
          dependsOn: ['employees'],
          apply: () => undefined,
        },
        {
          name: 'employees',
          dependsOn: ['people'],
          apply: () => undefined,
        },
      ],
      message: 'Migration people references dependency employees before it is declared',
    },
  ])('rejects a $name', ({ migrations, message }) => {
    expect(() => createEntityPersistenceContribution({ migrations }))
      .toThrow(message);
  });

  it('invokes a focused host materializer with its declared repository', () => {
    const repository = {
      create: () => ({ id: 'employee-1' }),
    };
    const contribution = createEntityPersistenceContribution({
      repositories: [{
        name: 'EmployeeRepository',
        entity: 'Employee',
        repository,
      }],
      materializers: [{
        name: 'EmployeeMaterializer',
        entity: 'Employee',
        entityId: 'entity-employee',
        materialize: (intent, context) => {
          expect(intent).toEqual({ entityId: 'entity-employee', value: 42 });
          expect(context.repositories.get('EmployeeRepository'))
            .toBe(repository);
          return { internalId: 'employee-42' };
        },
      }],
    });
    const registry = new EntityPersistenceRegistry(contribution);

    expect(registry.materialize(
      createDatabase(),
      { entityId: 'entity-employee', value: 42 },
    )).toEqual({ internalId: 'employee-42' });
  });

  it('lets host repositories and materializers replace compatibility entries', () => {
    const compatibilityRepository = { load: () => undefined };
    const hostRepository = { load: () => ({ id: 'host-entity' }) };
    const compatibilityMaterializer = {
      name: 'CompatibilityMaterializer',
      entity: 'Employee',
      entityId: 'entity-employee',
      materialize: (
        _intent: EntityMaterializationIntent,
        context: EntityMaterializationContext,
      ) => ({
        internalId: context.repositoriesByEntity.get('Employee') ===
          hostRepository
          ? 'host'
          : 'compatibility',
      }),
    };

    const merged = mergeEntityPersistenceContributions(
      createEntityPersistenceContribution({
        repositories: [{
          name: 'EmployeeRepository',
          entity: 'Employee',
          repository: compatibilityRepository,
        }],
        materializers: [compatibilityMaterializer],
      }),
      createEntityPersistenceContribution({
        repositories: [{
          name: 'HostEmployeeRepository',
          entity: 'Employee',
          repository: hostRepository,
        }],
        materializers: [],
      }),
    );
    const registry = new EntityPersistenceRegistry(merged);

    expect(registry.getRepositoryForEntity('Employee')).toBe(hostRepository);
    expect(registry.materialize(createDatabase(), {
      entityId: 'entity-employee',
    })).toEqual({ internalId: 'host' });
  });
});

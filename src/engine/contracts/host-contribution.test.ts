// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as enginePublic from '../index.js';
import { ApiDriver } from '../../drivers/api/api-driver.js';
import { SqliteDriver } from '../../drivers/sqlite/sqlite-driver.js';
import { ActionOperationRegistry } from './action-operation.js';
import { ActionDeliveryDriverRegistry } from './action-delivery-driver.js';
import {
  createContractRegistry,
  defineCanonicalEntity,
  defineHostContribution,
  defineSystem,
} from './host-contribution.js';
import {
  createContractRegistry as createCompatibilityContractRegistry,
  defineCanonicalEntity as defineCompatibilityCanonicalEntity,
  defineSystem as defineCompatibilitySystem,
} from '../../systems/contracts/registry.js';

describe('defineHostContribution', () => {
  it('exposes the Engine public contract and Driver set together', () => {
    expect(enginePublic.defineSystem).toBe(defineSystem);
    expect(enginePublic.createContractRegistry).toBe(createContractRegistry);
    expect(enginePublic.ActionOperationRegistry).toBe(ActionOperationRegistry);
    expect(enginePublic.ActionDeliveryDriverRegistry).toBe(
      ActionDeliveryDriverRegistry,
    );
    expect(enginePublic.ApiDriver).toBe(ApiDriver);
    expect(enginePublic.SqliteDriver).toBe(SqliteDriver);
  });

  it('exposes generic registry contracts from the Engine-owned boundary', () => {
    const system = defineSystem({
      name: 'host',
      label: 'Host',
      role: 'source',
    });
    const entity = defineCanonicalEntity({
      name: 'Record',
      tableName: 'records',
      fields: [
        {
          name: 'identifier',
          type: 'string',
          persistence: 'persistent',
          matchingRole: 'full',
          normalisation: 'trim-lowercase',
          authoritativeSystems: ['host'],
        },
      ],
      relationships: [],
    });

    const registry = createContractRegistry({
      systems: [system],
      canonicalEntities: [entity],
      contracts: [],
      transforms: [],
    });

    expect(registry.getSystem('host')).toBe(system);
    expect(registry.getCanonicalEntity('Record')).toBe(entity);
  });

  it('preserves the previous registry access path as an accessor', () => {
    expect(createCompatibilityContractRegistry).toBe(createContractRegistry);
    expect(defineCompatibilityCanonicalEntity).toBe(defineCanonicalEntity);
    expect(defineCompatibilitySystem).toBe(defineSystem);
  });

  it('normalizes a minimal host-owned System contribution', () => {
    const contribution = defineHostContribution({
      systems: [
        {
          name: 'host',
          label: 'Host',
          role: 'bidirectional',
        },
      ],
      canonicalEntities: [],
      contracts: [],
      transforms: [],
    });

    expect(contribution).toEqual({
      systems: [
        {
          name: 'host',
          label: 'Host',
          role: 'bidirectional',
          enabled: true,
        },
      ],
      canonicalEntities: [],
      contracts: [],
      transforms: [],
      operations: [],
      processes: [],
      drivers: [],
      entityRepositories: [],
      migrations: [],
      materializers: [],
      mappingSystemIds: {},
    });
  });

  it('keeps contribution modules independent from global registry state', () => {
    const input = {
      systems: [{
        name: 'host',
        label: 'Host',
        role: 'source' as const,
      }],
      canonicalEntities: [],
      contracts: [],
      transforms: [],
    };

    const first = defineHostContribution(input);
    const second = defineHostContribution(input);

    expect(first).toEqual(second);
    expect(first).not.toBe(second);
  });

  it('preserves host operation contracts', () => {
    const operation = {
      operation: 'host.provisionMember',
      processOutputSchema: z.toJSONSchema(z.object({
        operation: z.literal('host.provisionMember'),
        payload: z.object({ memberId: z.string().min(1) }),
      })),
      driverInputSchema: z.toJSONSchema(z.object({
        operation: z.literal('host.provisionMember'),
        payload: z.object({ memberId: z.string().min(1) }),
      })),
    };

    const contribution = defineHostContribution({
      operations: [operation],
    });

    expect(contribution.operations[0]).toStrictEqual(operation);
  });

  it('preserves host-owned process implementations', () => {
    class SyncProcess {
      readonly kind = 'host-process';

      prepare(): undefined {
        return undefined;
      }

      transform(): { operation: string } {
        return { operation: 'sync' };
      }
    }
    const process = new SyncProcess();

    const contribution = defineHostContribution({
      systems: [{
        name: 'host',
        label: 'Host',
        role: 'source',
      }],
      canonicalEntities: [],
      contracts: [],
      transforms: [],
      processes: [{
        name: 'sync',
        sourceSystem: 'host',
        event: 'created',
        process,
      }],
    });

    expect(contribution.processes[0]?.process).toBe(process);
  });

  it('rejects malformed process contributions', () => {
    expect(() => defineHostContribution({
      systems: [{
        name: 'host',
        label: 'Host',
        role: 'source',
      }],
      canonicalEntities: [],
      contracts: [],
      transforms: [],
      processes: [{
        name: 'sync',
        sourceSystem: 'host',
        event: 'created',
        // @ts-expect-error Runtime validation deliberately receives a malformed process.
        process: {
          prepare: () => undefined,
        },
      }],
    })).toThrow('transform');
  });

  it.each(['app', 'APP', 'App'])(
    'keeps %s as a platform projection rather than an external System',
    (name) => {
    expect(() => defineHostContribution({
      systems: [{
        name,
        label: name,
        role: 'bidirectional',
      }],
    })).toThrow('APP is a platform-owned canonical projection, not a System');
    },
  );

  it('rejects duplicate process names', () => {
    const process = {
      name: 'sync',
      sourceSystem: 'host',
      event: 'created',
      process: {
        prepare: () => undefined,
        transform: () => ({ operation: 'sync' }),
      },
    };

    expect(() => defineHostContribution({
      systems: [{
        name: 'host',
        label: 'Host',
        role: 'source',
      }],
      canonicalEntities: [],
      contracts: [],
      transforms: [],
      processes: [process, process],
    })).toThrow('Duplicate contribution name sync');
  });

  it('rejects an entity repository without callable capabilities', () => {
    expect(() => defineHostContribution({
      systems: [{
        name: 'host',
        label: 'Host',
        role: 'source',
      }],
      canonicalEntities: [{
        name: 'Entity',
        tableName: 'entities',
        fields: [],
        relationships: [],
      }],
      contracts: [],
      transforms: [],
      entityRepositories: [{
        name: 'EntityRepository',
        entity: 'Entity',
        repository: {},
      }],
    })).toThrow('repository must provide at least one callable capability');
  });

  it('rejects duplicate names across contributed capability kinds', () => {
    expect(() => defineHostContribution({
      systems: [{
        name: 'host',
        label: 'Host',
        role: 'source',
      }],
      canonicalEntities: [],
      contracts: [],
      transforms: [],
      processes: [{
        name: 'sync',
        sourceSystem: 'host',
        event: 'created',
        process: {
          prepare: () => undefined,
          transform: () => undefined,
        },
      }],
      drivers: [{
        name: 'sync',
        system: 'host',
        connectionType: 'api',
        requiredRuntimeConfiguration: ['apiUrl', 'apiToken'],
        factory: () => ({
          deliver: async () => ({ status: 'success' }),
        }),
      }],
    })).toThrow('Duplicate contribution name sync');
  });

  it('preserves valid migration declaration order', () => {
    const contribution = defineHostContribution({
      systems: [],
      canonicalEntities: [],
      contracts: [],
      transforms: [],
      migrations: [
        {
          name: 'base',
          apply: () => undefined,
        },
        {
          name: 'entities',
          dependsOn: ['base'],
          apply: () => undefined,
        },
      ],
    });

    expect(contribution.migrations.map(({ name }) => name)).toEqual([
      'base',
      'entities',
    ]);
  });

  it.each([
    {
      name: 'missing migration',
      migrations: [
        {
          name: 'employees',
          dependsOn: ['missing'],
          apply: () => undefined,
        },
      ],
      message: 'Migration employees references unknown dependency missing',
    },
    {
      name: 'later migration',
      migrations: [
        {
          name: 'employees',
          dependsOn: ['base'],
          apply: () => undefined,
        },
        {
          name: 'base',
          apply: () => undefined,
        },
      ],
      message: 'Migration employees references dependency base before it is declared',
    },
  ])('rejects $name dependencies', ({ migrations, message }) => {
    expect(() => defineHostContribution({
      systems: [],
      canonicalEntities: [],
      contracts: [],
      transforms: [],
      migrations,
    })).toThrow(message);
  });

  it.each([
    {
      field: 'process',
      contribution: {
        processes: [{
          name: 'sync',
          sourceSystem: 'missing',
          event: 'created',
          process: {
            prepare: () => undefined,
            transform: () => ({ operation: 'sync' }),
          },
        }],
      },
      message: 'Process sync references unknown source System missing',
    },
    {
      field: 'driver',
      contribution: {
        drivers: [{
          name: 'missing-api',
          system: 'missing',
          connectionType: 'api',
          requiredRuntimeConfiguration: [],
          factory: () => ({
            deliver: () => Promise.resolve({ status: 'success' }),
          }),
        }],
      },
      message: 'Driver missing-api references unknown System missing',
    },
    {
      field: 'entity repository',
      contribution: {
        entityRepositories: [{
          name: 'MissingRepository',
          entity: 'Missing',
          repository: {
            load: () => undefined,
          },
        }],
      },
      message: 'Entity repository MissingRepository references unknown entity Missing',
    },
  ])('rejects an unregistered $field dependency', ({ contribution, message }) => {
    // @ts-expect-error Runtime validation deliberately receives an invalid contribution.
    expect(() => defineHostContribution({
      systems: [{
        name: 'host',
        label: 'Host',
        role: 'source',
      }],
      canonicalEntities: [{
        name: 'Entity',
        tableName: 'entities',
        fields: [],
        relationships: [],
      }],
      contracts: [],
      transforms: [],
      ...contribution,
    })).toThrow(message);
  });
});

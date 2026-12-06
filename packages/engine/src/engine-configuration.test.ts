// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  defineEngineConfiguration,
  type EngineConfigurationInput,
} from './engine-configuration.js';

describe('defineEngineConfiguration', () => {
  const validConfiguration = (): EngineConfigurationInput => ({
    policy: {
      processingIntervalSeconds: 5,
      triggerProcessingMaxAttempts: 4,
      actionDeliveryMaxAttempts: 6,
      stuckThresholdSeconds: 300,
      cleanupIntervalSeconds: 60,
      retentionDays: 30,
      syncLogRetentionDays: 7,
      mockOutbound: false,
    },
    appDatabase: {
      type: 'sqlite',
      connectionString: ':memory:',
    },
    systemConnections: {
      orderSource: {
        type: 'api',
        apiUrl: 'https://orders.example.test',
        apiToken: 'orders-token',
      },
    },
    integration: {
      systems: [
        {
          name: 'orderSource',
          label: 'Order source',
          role: 'source',
        },
        {
          name: 'fulfillment',
          label: 'Fulfillment',
          role: 'destination',
        },
      ],
    },
  });

  it('constructs a domain-neutral Engine Configuration', () => {
    const configuration = defineEngineConfiguration(validConfiguration());

    expect(configuration.policy.processingIntervalSeconds).toBe(5);
    expect(configuration.policy.role).toBe('all');
    expect(configuration.runtimeEnvironment).toBe('development');
    expect(configuration.appDatabase.connectionString).toBe(':memory:');
    expect(configuration.systemConnections.orderSource?.type).toBe('api');
    expect(configuration.integration.systems.map(({ name }) => name)).toEqual([
      'orderSource',
      'fulfillment',
    ]);
  });

  it('preserves the selected runtime environment', () => {
    const input = validConfiguration();
    input.runtimeEnvironment = 'production';

    expect(
      defineEngineConfiguration(input).runtimeEnvironment,
    ).toBe('production');
  });

  it('preserves the selected runtime role', () => {
    const input = validConfiguration();
    input.policy.role = 'workers';

    expect(defineEngineConfiguration(input).policy.role).toBe('workers');
  });

  it('rejects incomplete and unknown System Connections', () => {
    const incomplete = validConfiguration();
    incomplete.systemConnections = {
      orderSource: {
        type: 'api',
        apiUrl: 'https://orders.example.test',
        apiToken: '',
      },
    };
    expect(() => defineEngineConfiguration(incomplete)).toThrow();

    const unknown = validConfiguration();
    unknown.systemConnections = {
      inventory: {
        type: 'sqlite',
        connectionString: '/tmp/inventory.db',
      },
    };
    expect(() => defineEngineConfiguration(unknown)).toThrow(
      'System Connection inventory references unknown System inventory',
    );
  });

  it('requires explicit modules for schedules', () => {
    const scheduled = validConfiguration();
    scheduled.integration = {
      ...scheduled.integration,
      syncSchedules: [{
        processName: 'orders-sync',
        sourceSystem: 'orderSource',
        eventType: 'sync',
        recurrence: {
          type: 'hourly',
          minute: 0,
        },
        timeZone: 'UTC',
      }],
    };

    expect(() => defineEngineConfiguration(scheduled)).toThrow(
      'Integration Definition schedules require syncBootstrapProcessModule and syncProcessModule',
    );
  });

  it('rejects duplicate names, unknown references, and malformed operations', () => {
    const duplicate = validConfiguration();
    duplicate.integration = {
      ...duplicate.integration,
      operations: [
        {
          operation: 'orders.create',
          processOutputSchema: {},
          driverInputSchema: {},
        },
        {
          operation: 'orders.create',
          processOutputSchema: {},
          driverInputSchema: {},
        },
      ],
    };
    expect(() => defineEngineConfiguration(duplicate)).toThrow(
      'DUPLICATE_OPERATION: orders.create',
    );

    const unknownReference = validConfiguration();
    unknownReference.integration = {
      ...unknownReference.integration,
      syncBootstrapProcessModule: '/modules/sync-bootstrap.js',
      syncProcessModule: '/modules/sync-process.js',
      syncSchedules: [{
        processName: 'missing-sync',
        sourceSystem: 'missing',
        eventType: 'sync',
        recurrence: {
          type: 'hourly',
          minute: 0,
        },
        timeZone: 'UTC',
      }],
    };
    expect(() => defineEngineConfiguration(unknownReference)).toThrow(
      'Sync schedule missing-sync references unknown source System missing',
    );

    const malformedOperation = validConfiguration();
    malformedOperation.integration = {
      ...malformedOperation.integration,
      operations: [{
        operation: 'not-namespaced',
        processOutputSchema: {},
        driverInputSchema: {},
      }],
    };
    expect(() => defineEngineConfiguration(malformedOperation)).toThrow(
      'INVALID_OPERATION: not-namespaced must be namespaced',
    );

    const duplicateSchedule = validConfiguration();
    duplicateSchedule.integration = {
      ...duplicateSchedule.integration,
      syncBootstrapProcessModule: '/modules/sync-bootstrap.js',
      syncProcessModule: '/modules/sync-process.js',
      syncSchedules: [
        {
          processName: 'orders-sync',
          sourceSystem: 'orderSource',
          eventType: 'sync',
          recurrence: { type: 'hourly', minute: 0 },
          timeZone: 'UTC',
        },
        {
          processName: 'orders-sync',
          sourceSystem: 'orderSource',
          eventType: 'sync',
          recurrence: { type: 'hourly', minute: 30 },
          timeZone: 'UTC',
        },
      ],
    };
    expect(() => defineEngineConfiguration(duplicateSchedule)).toThrow(
      'Duplicate contribution name orders-sync',
    );

    const unknownMapping = validConfiguration();
    unknownMapping.integration = {
      ...unknownMapping.integration,
      mappingSystemIds: {
        inventory: 'inventoryId',
      },
    };
    expect(() => defineEngineConfiguration(unknownMapping)).toThrow(
      'Mapping System ID inventory references unknown System inventory',
    );
  });

  it('requires callback-bearing contributions to use module references', () => {
    const inlineCallback = {
      ...validConfiguration(),
      integration: {
        ...validConfiguration().integration,
        processes: [{
          name: 'place-order',
          sourceSystem: 'orderSource',
          targetSystem: 'fulfillment',
          event: 'placed',
          process: {
            prepare: () => undefined,
            transform: () => undefined,
          },
        }],
      },
    };
    expect(() => defineEngineConfiguration(
      inlineCallback as unknown as EngineConfigurationInput,
    )).toThrow(
      'integration.processes.0.process.prepare must contain only serializable data',
    );
    expect(() => JSON.stringify(defineEngineConfiguration(
      validConfiguration(),
    ))).not.toThrow();
  });

  it('rejects lossy or malformed serializable values', () => {
    const invalidMapping = validConfiguration();
    invalidMapping.integration = {
      ...invalidMapping.integration,
      contributionModule: 'data:text/javascript,export default {}',
      mappingSystemIds: {
        'bad key': '',
      },
    };
    expect(() => defineEngineConfiguration(invalidMapping)).toThrow();

    const undefinedSchemaValue = {
      ...validConfiguration(),
      integration: {
        ...validConfiguration().integration,
        operations: [{
          operation: 'orders.create',
          processOutputSchema: { const: undefined },
          driverInputSchema: {},
        }],
      },
    } as EngineConfigurationInput;
    expect(() => defineEngineConfiguration(undefinedSchemaValue)).toThrow(
      'configuration.integration.operations.0.processOutputSchema.const must contain only serializable data',
    );
  });
});

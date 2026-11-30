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
    expect(configuration.appDatabase.connectionString).toBe(':memory:');
    expect(configuration.systemConnections.orderSource?.type).toBe('api');
    expect(configuration.integration.systems.map(({ name }) => name)).toEqual([
      'orderSource',
      'fulfillment',
    ]);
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

  it('rejects duplicate names, unknown references, malformed operations, and invalid migrations', () => {
    const duplicate = validConfiguration();
    duplicate.integration = {
      ...duplicate.integration,
      processes: [{
        name: 'duplicate',
        sourceSystem: 'orderSource',
        targetSystem: 'fulfillment',
        event: 'placed',
        process: {
          prepare: () => undefined,
          transform: () => undefined,
        },
      }],
      drivers: [{
        name: 'duplicate',
        system: 'fulfillment',
        connectionType: 'api',
        factory: () => ({
          deliver: async () => ({ status: 'success' }),
        }),
      }],
    };
    expect(() => defineEngineConfiguration(duplicate)).toThrow(
      'Duplicate contribution name duplicate',
    );

    const unknownReference = validConfiguration();
    unknownReference.integration = {
      ...unknownReference.integration,
      processes: [{
        name: 'unknown-source',
        sourceSystem: 'missing',
        event: 'placed',
        process: {
          prepare: () => undefined,
          transform: () => undefined,
        },
      }],
    };
    expect(() => defineEngineConfiguration(unknownReference)).toThrow(
      'Process unknown-source references unknown source System missing',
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

    const invalidMigration = validConfiguration();
    invalidMigration.integration = {
      ...invalidMigration.integration,
      migrations: [{
        name: 'orders',
        dependsOn: ['missing'],
        apply: () => undefined,
      }],
    };
    expect(() => defineEngineConfiguration(invalidMigration)).toThrow(
      'Migration orders references unknown dependency missing',
    );
  });
});

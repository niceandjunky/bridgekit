// SPDX-License-Identifier: Apache-2.0
import { inspect } from 'node:util';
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

  it('normalizes PostgreSQL APP configuration with conservative defaults', () => {
    const input = validConfiguration();
    input.appDatabase = {
      type: 'postgresql',
      connectionString:
        'postgresql://bridgekit:secret@example.test:5432/bridgekit',
    } as unknown as EngineConfigurationInput['appDatabase'];

    expect(defineEngineConfiguration(input).appDatabase).toEqual({
      type: 'postgres',
      connectionString:
        'postgresql://bridgekit:secret@example.test:5432/bridgekit',
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 5,
        acquisitionTimeoutMs: 5000,
        idleTimeoutMs: 30000,
      },
    });
  });

  it('normalizes database aliases for external System Connections', () => {
    const input = validConfiguration();
    input.integration = {
      ...input.integration,
      systems: [
        ...input.integration.systems!,
        {
          name: 'warehouse',
          label: 'Warehouse',
          role: 'destination',
        },
      ],
    };
    input.systemConnections = {
      warehouse: {
        type: 'postgresql',
        connectionString:
          'postgres://bridgekit:secret@warehouse.example.test/bridgekit',
        tls: {
          enabled: true,
          rejectUnauthorized: true,
          caFile: '/run/secrets/warehouse-ca.pem',
          certFile: '/run/secrets/warehouse-cert.pem',
          keyFile: '/run/secrets/warehouse-key.pem',
          serverName: 'warehouse.example.test',
        },
        pool: {
          maxConnections: 3,
          acquisitionTimeoutMs: 4000,
          idleTimeoutMs: 20000,
        },
      },
    } as unknown as EngineConfigurationInput['systemConnections'];

    expect(
      defineEngineConfiguration(input).systemConnections.warehouse,
    ).toEqual({
      type: 'postgres',
      connectionString:
        'postgres://bridgekit:secret@warehouse.example.test/bridgekit',
      tls: {
        enabled: true,
        rejectUnauthorized: true,
        caFile: '/run/secrets/warehouse-ca.pem',
        certFile: '/run/secrets/warehouse-cert.pem',
        keyFile: '/run/secrets/warehouse-key.pem',
        serverName: 'warehouse.example.test',
      },
      pool: {
        maxConnections: 3,
        acquisitionTimeoutMs: 4000,
        idleTimeoutMs: 20000,
      },
    });
  });

  it('rejects mismatched database schemes without exposing credentials', () => {
    const input = validConfiguration();
    const connectionString =
      'postgres://bridgekit:highly-sensitive@database.example.test/bridgekit';
    input.appDatabase = {
      type: 'mysql',
      connectionString,
    } as unknown as EngineConfigurationInput['appDatabase'];

    let message = '';
    try {
      defineEngineConfiguration(input);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain(
      'Database connectionString must match the selected Connection Type',
    );
    expect(message).not.toContain(connectionString);
    expect(message).not.toContain('highly-sensitive');
  });

  it('rejects incomplete TLS and invalid pool policy', () => {
    const incompleteTls = validConfiguration();
    incompleteTls.appDatabase = {
      type: 'postgres',
      connectionString:
        'postgres://bridgekit:secret@database.example.test/bridgekit',
      tls: {
        enabled: true,
        certFile: '/run/secrets/client.pem',
      },
    } as unknown as EngineConfigurationInput['appDatabase'];
    expect(() => defineEngineConfiguration(incompleteTls)).toThrow(
      'TLS client certificate and key files must be configured together',
    );

    const invalidPool = validConfiguration();
    invalidPool.appDatabase = {
      type: 'postgres',
      connectionString:
        'postgres://bridgekit:secret@database.example.test/bridgekit',
      pool: {
        maxConnections: 0,
      },
    } as unknown as EngineConfigurationInput['appDatabase'];
    expect(() => defineEngineConfiguration(invalidPool)).toThrow();

    const embeddedSecret = validConfiguration();
    embeddedSecret.appDatabase = {
      type: 'postgres',
      connectionString:
        'postgres://bridgekit:secret@database.example.test/bridgekit',
      tls: {
        enabled: true,
        keyFile: [
          '-----BEGIN PRIVATE KEY-----',
          'sensitive-material',
          '-----END PRIVATE KEY-----',
        ].join('\n'),
      },
    } as unknown as EngineConfigurationInput['appDatabase'];
    expect(() => defineEngineConfiguration(embeddedSecret)).toThrow(
      'TLS material must reference a file path, not embedded secret content',
    );
  });

  it('rejects TLS URL parameters that conflict with structured policy', () => {
    const input = validConfiguration();
    input.appDatabase = {
      type: 'postgres',
      connectionString:
        'postgres://bridgekit:secret@database.example.test/bridgekit?sslmode=disable',
      tls: {
        enabled: true,
        rejectUnauthorized: true,
      },
    } as unknown as EngineConfigurationInput['appDatabase'];

    expect(() => defineEngineConfiguration(input)).toThrow(
      'TLS URL parameters must not conflict with structured TLS policy',
    );

    const repeated = validConfiguration();
    repeated.appDatabase = {
      type: 'postgres',
      connectionString:
        'postgres://bridgekit:secret@database.example.test/bridgekit?sslmode=require&sslmode=verify-full',
      tls: {
        enabled: true,
        rejectUnauthorized: true,
      },
    } as unknown as EngineConfigurationInput['appDatabase'];
    expect(() => defineEngineConfiguration(repeated)).toThrow(
      'TLS URL parameters must not conflict with structured TLS policy',
    );
  });

  it('allows a disabled TLS URL mode when structured TLS is disabled', () => {
    const input = validConfiguration();
    input.appDatabase = {
      type: 'postgres',
      connectionString:
        'postgres://bridgekit:secret@database.example.test/bridgekit?sslmode=disable',
    } as unknown as EngineConfigurationInput['appDatabase'];

    expect(() => defineEngineConfiguration(input)).not.toThrow();
  });

  it('redacts credential-bearing configuration from diagnostics', () => {
    const input = validConfiguration();
    input.appDatabase = {
      type: 'postgres',
      connectionString:
        'postgres://bridgekit:highly-sensitive@database.example.test/bridgekit',
    } as unknown as EngineConfigurationInput['appDatabase'];

    const configuration = defineEngineConfiguration(input);
    const diagnostics = [
      JSON.stringify(configuration),
      inspect(configuration),
    ];

    expect(configuration.appDatabase.connectionString).toBe(
      'postgres://bridgekit:highly-sensitive@database.example.test/bridgekit',
    );
    for (const diagnostic of diagnostics) {
      expect(diagnostic).not.toContain('highly-sensitive');
      expect(diagnostic).not.toContain('bridgekit:highly-sensitive');
    }

    const sqliteInput = validConfiguration();
    sqliteInput.appDatabase = {
      type: 'sqlite',
      connectionString: 'file:user:sqlite-secret@example.test/app.db',
    };
    const sqliteDiagnostic = JSON.stringify(
      defineEngineConfiguration(sqliteInput),
    );
    expect(sqliteDiagnostic).not.toContain('sqlite-secret');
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

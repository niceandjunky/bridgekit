// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { DatabaseConnection } from '../../packages/engine/src/persistence/database.js';
import { personEmployeeRegistryConfiguration } from './contracts/person-employee.registry.js';
import { createContractRegistry } from '../engine/contracts/contract-registry.js';
import type { ContractRegistry } from '../engine/contracts/contract-types.js';
import { bootstrap, getSystemConnection } from '../../packages/engine/test/support/compatibility-bootstrap.js';

describe('bootstrap', () => {
  it('constructs a domain-neutral Engine from explicit configuration', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const validateSystemConfigs = vi.fn(() => {
      throw new Error('environment configuration must not be used');
    });
    const createWorkerScheduler = vi.fn().mockReturnValue({
      start: vi.fn(),
      stop: vi.fn(),
    });

    const context = await bootstrap({
      configuration: {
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
          fulfillment: {
            type: 'api',
            apiUrl: 'https://fulfillment.example.test',
            apiToken: 'fulfillment-token',
          },
        },
        integration: {
          contributionModule: `data:text/javascript,${
            encodeURIComponent(
              `export default {
                systems: [
                  {
                    name: 'fulfillment',
                    label: 'Fulfillment',
                    role: 'destination'
                  },
                  {
                    name: 'notifications',
                    label: 'Notifications',
                    role: 'destination'
                  }
                ],
                processes: [{
                  name: 'fulfill-order',
                  sourceSystem: 'orderSource',
                  targetSystem: 'fulfillment',
                  event: 'placed',
                  process: {
                    prepare() {},
                    transform() {}
                  }
                }]
              };`,
            )
          }`,
          systems: [{
            name: 'orderSource',
            label: 'Order source',
            role: 'source',
          }],
          mappingSystemIds: {
            fulfillment: 'fulfillment_id',
          },
        },
      },
      dependencies: {
        validateSystemConfigs,
        initializeDatabase: vi.fn().mockReturnValue(database),
        createWorkerScheduler,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(validateSystemConfigs).not.toHaveBeenCalled();
    expect(context.config.registry).toEqual({
      app: { enabled: true },
      orderSource: {
        enabled: true,
        description: 'Order source',
      },
      fulfillment: {
        enabled: true,
        description: 'Fulfillment',
      },
      notifications: {
        enabled: true,
        description: 'Notifications',
      },
    });
    expect(context.config.systems).toEqual({
      app: {
        type: 'sqlite',
        connectionString: ':memory:',
      },
      orderSource: {
        type: 'api',
        apiUrl: 'https://orders.example.test',
        apiToken: 'orders-token',
      },
      fulfillment: {
        type: 'api',
        apiUrl: 'https://fulfillment.example.test',
        apiToken: 'fulfillment-token',
      },
    });
    const jobs = createWorkerScheduler.mock.calls[0]?.[0].jobs;
    expect(jobs.map((worker: { interval: number }) => worker.interval)).toEqual([
      5000,
      5000,
      60000,
    ]);
    expect(jobs.find(
      (worker: { name: string }) => worker.name === 'processing-worker',
    ).worker.workerData).toEqual(expect.objectContaining({
      triggerProcessingMaxAttempts: 4,
      stuckThresholdSeconds: 300,
      registryConfiguration: expect.objectContaining({
        systems: [expect.objectContaining({ name: 'orderSource' })],
      }),
      mappingSystemIds: {
        fulfillment: 'fulfillment_id',
      },
    }));
    expect(jobs.find(
      (worker: { name: string }) => worker.name === 'action-delivery-worker',
    ).worker.workerData).toEqual(expect.objectContaining({
      actionDeliveryMaxAttempts: 6,
      stuckThresholdSeconds: 300,
      mappingSystemIds: {
        fulfillment: 'fulfillment_id',
      },
      systemConnectionAvailability: {
        orderSource: { status: 'connected' },
        fulfillment: { status: 'connected' },
        notifications: {
          status: 'unavailable',
          error: 'No System Connection configured',
        },
      },
    }));
    expect(jobs.find(
      (worker: { name: string }) => worker.name === 'cleanup-worker',
    ).worker.workerData).toEqual(expect.objectContaining({
      retentionDays: 30,
      syncRetentionDays: 7,
    }));
    expect(context.connections.notifications).toEqual({
      status: 'unavailable',
      error: 'No System Connection configured',
    });
    expect(() => getSystemConnection(context, 'notifications')).toThrow(
      'System notifications connection is unavailable: No System Connection configured',
    );
  });

  it('rejects invalid explicit configuration before opening the APP Database', async () => {
    const initializeDatabase = vi.fn();

    await expect(bootstrap({
      configuration: {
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
        systemConnections: {},
        integration: {
          contributionModule: `data:text/javascript,${
            encodeURIComponent(
              `export default {
                migrations: [{
                  name: 'orders',
                  dependsOn: ['missing'],
                  apply() {}
                }]
              };`,
            )
          }`,
          systems: [{
            name: 'orders',
            label: 'Orders',
            role: 'source',
          }],
        },
      },
      dependencies: {
        initializeDatabase,
      },
    })).rejects.toThrow(
      'Bootstrap step 1 (registry validation) failed: Migration orders references unknown dependency missing',
    );

    expect(initializeDatabase).not.toHaveBeenCalled();
  });

  it('validates schedule module exports before opening the APP Database', async () => {
    const initializeDatabase = vi.fn();
    const validBootstrapModule = `data:text/javascript,${
      encodeURIComponent('export async function processSyncBootstrap() {}')
    }`;
    const invalidSyncModule = `data:text/javascript,${
      encodeURIComponent('export const unrelated = true;')
    }`;

    await expect(bootstrap({
      configuration: {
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
        systemConnections: {},
        integration: {
          systems: [{
            name: 'orders',
            label: 'Orders',
            role: 'source',
          }],
          syncBootstrapProcessModule: validBootstrapModule,
          syncProcessModule: invalidSyncModule,
          syncSchedules: [{
            processName: 'orders-sync',
            sourceSystem: 'orders',
            eventType: 'sync',
            recurrence: {
              type: 'hourly',
              minute: 0,
            },
            timeZone: 'UTC',
          }],
        },
      },
      dependencies: {
        initializeDatabase,
      },
    })).rejects.toThrow('does not export processSyncClaim');

    expect(initializeDatabase).not.toHaveBeenCalled();
  });

  it('does not load environment configuration for an explicit Engine', async () => {
    const previousHmacVerify = process.env.HMAC_VERIFY;
    const previousWebhookSecret = process.env.HR_WEBHOOK_SECRET;
    process.env.HMAC_VERIFY = 'true';
    delete process.env.HR_WEBHOOK_SECRET;
    vi.resetModules();

    try {
      const { bootstrap: bootstrapExplicit } = await import(
        '../../packages/engine/test/support/compatibility-bootstrap.js'
      );
      const database = {
        checkHealth: vi.fn(),
        prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
      } as unknown as DatabaseConnection;
      const createWorkerScheduler = vi.fn().mockReturnValue({
        start: vi.fn(),
        stop: vi.fn(),
      });

      await bootstrapExplicit({
        configuration: {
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
          systemConnections: {},
          integration: {
            contributionModule: `data:text/javascript,${
              encodeURIComponent(
                `export default {
                  systems: [{
                    name: 'archive',
                    label: 'Archive',
                    role: 'destination'
                  }]
                };`,
              )
            }`,
            systems: [{
              name: 'orders',
              label: 'Orders',
              role: 'source',
            }],
          },
        },
        dependencies: {
          validateSystemConfigs: vi.fn(() => {
            throw new Error('environment configuration must not be loaded');
          }),
          initializeDatabase: vi.fn().mockReturnValue(database),
          createWorkerScheduler,
          logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        },
      });
      const jobs = createWorkerScheduler.mock.calls[0]?.[0].jobs;
      const processingWorker = jobs.find(
        (worker: { name: string }) => worker.name === 'processing-worker',
      );
      expect(processingWorker.worker.workerData.registryConfiguration.systems)
        .toEqual(expect.arrayContaining([
          expect.objectContaining({ name: 'orders' }),
          expect.objectContaining({ name: 'archive' }),
        ]));
    } finally {
      if (previousHmacVerify === undefined) {
        delete process.env.HMAC_VERIFY;
      } else {
        process.env.HMAC_VERIFY = previousHmacVerify;
      }
      if (previousWebhookSecret === undefined) {
        delete process.env.HR_WEBHOOK_SECRET;
      } else {
        process.env.HR_WEBHOOK_SECRET = previousWebhookSecret;
      }
      vi.resetModules();
    }
  });

  it('constructs a Driver registry from host factories and configured bindings', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const driver = {
      deliver: vi.fn().mockResolvedValue({ status: 'success' }),
    };
    const factory = vi.fn().mockReturnValue(driver);
    const createWorkerScheduler = vi.fn().mockReturnValue({
      start: vi.fn(),
      stop: vi.fn(),
    });

    const context = await bootstrap({
      contribution: {
        drivers: [{
          name: 'learning-api',
          system: 'learning',
          connectionType: 'api',
          requiredRuntimeConfiguration: ['apiUrl', 'apiToken'],
          factory,
        }],
      },
      registry: {
        app: { enabled: true },
        learning: { enabled: true },
      },
      policies: [],
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        MOCK_OUTBOUND: 'false',
        LEARNING_CONNECTION_TYPE: 'api',
        LEARNING_API_URL: 'https://learning.example.test/api',
        LEARNING_API_TOKEN: 'learning-token',
      },
      actionDeliveryDriverModule: '/fixtures/host-contribution.js',
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection: vi.fn().mockResolvedValue({}),
        createWorkerScheduler,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(factory).toHaveBeenCalledWith({
      connection: {
        type: 'api',
        apiUrl: 'https://learning.example.test/api',
        apiToken: 'learning-token',
      },
      mockOutbound: false,
    });
    expect(context.driverRegistry.resolve('learning', 'api')).toBe(driver);
    const jobs = createWorkerScheduler.mock.calls[0]?.[0].jobs;
    const actionDeliveryWorker = jobs.find(
      (worker: { name: string }) => worker.name === 'action-delivery-worker',
    );
    expect(actionDeliveryWorker.worker.workerData).toEqual(expect.objectContaining({
      systemConnections: {
        learning: {
          type: 'api',
          apiUrl: 'https://learning.example.test/api',
          apiToken: 'learning-token',
        },
      },
      actionDeliveryDriverModules: expect.arrayContaining([
        expect.stringMatching(/contribution\.(?:js|ts)$/),
        '/fixtures/host-contribution.js',
      ]),
    }));
    expect(actionDeliveryWorker.worker.workerData).not.toHaveProperty(
      'learningApiUrl',
    );
    expect(actionDeliveryWorker.worker.workerData).not.toHaveProperty(
      'learningApiToken',
    );
  });

  it('passes the required API token to a custom Driver', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const driver = {
      deliver: vi.fn().mockResolvedValue({ status: 'success' }),
    };
    const factory = vi.fn().mockReturnValue(driver);
    const createWorkerScheduler = vi.fn().mockReturnValue({
      start: vi.fn(),
      stop: vi.fn(),
    });

    const context = await bootstrap({
      contribution: {
        drivers: [{
          name: 'learning-oauth',
          system: 'learning',
          connectionType: 'api',
          requiredRuntimeConfiguration: ['apiUrl'],
          factory,
        }],
      },
      registry: {
        app: { enabled: true },
        learning: { enabled: true },
      },
      policies: [],
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        MOCK_OUTBOUND: 'false',
        LEARNING_CONNECTION_TYPE: 'api',
        LEARNING_API_URL: 'https://learning.example.test/api',
        LEARNING_API_TOKEN: 'learning-token',
      },
      actionDeliveryDriverModule: '/fixtures/oauth-contribution.js',
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection: vi.fn().mockResolvedValue({}),
        createWorkerScheduler,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(factory).toHaveBeenCalledWith({
      connection: {
        type: 'api',
        apiUrl: 'https://learning.example.test/api',
        apiToken: 'learning-token',
      },
      mockOutbound: false,
    });
    expect(context.driverRegistry.resolve('learning', 'api')).toBe(driver);
  });

  it('passes operation contracts to both durable worker jobs', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const createWorkerScheduler = vi.fn().mockReturnValue({
      start: vi.fn(),
      stop: vi.fn(),
    });

    const context = await bootstrap({
      contribution: {
        operations: [{
          operation: 'host.provisionMember',
          processOutputSchema: z.toJSONSchema(z.object({
            operation: z.literal('host.provisionMember'),
            payload: z.object({ memberId: z.string().min(1) }),
          })),
          driverInputSchema: z.toJSONSchema(z.object({
            operation: z.literal('host.provisionMember'),
            payload: z.object({ memberId: z.string().min(1) }),
          })),
        }],
      },
      registry: { app: { enabled: true } },
      policies: [],
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
      },
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        createWorkerScheduler,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    const workerOptions = createWorkerScheduler.mock.calls[0]?.[0] as {
      jobs: readonly {
        name: string;
        worker?: { workerData: Record<string, unknown> };
      }[];
    };
    for (const name of ['processing-worker', 'action-delivery-worker']) {
      const job = workerOptions.jobs.find((candidate) => candidate.name === name);
      expect(job?.worker?.workerData.operationContracts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ operation: 'host.provisionMember' }),
        ]),
      );
    }
    expect(context.operationRegistry).toBeDefined();
  });

  it('composes a validated host contribution before APP database initialization', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const contractRegistry = {
      getCanonicalEntity: vi.fn(),
      getSystem: vi.fn(),
      getContract: vi.fn(),
      getField: vi.fn(),
      getRelationship: vi.fn(),
      getTransform: vi.fn(),
    } as unknown as ContractRegistry;
    const createHostContractRegistry = vi.fn().mockReturnValue(contractRegistry);
    const initializeDatabase = vi.fn().mockReturnValue(database);
    const contribution = {
      systems: [
        {
          name: 'host',
          label: 'Host',
          role: 'source',
        },
      ],
      canonicalEntities: [],
      contracts: [],
      transforms: [],
      migrations: [{
        version: 7,
        name: 'host-members',
        apply: vi.fn(),
      }],
    } as const;

    const context = await bootstrap({
      contribution,
      registry: {
        app: { enabled: true },
      },
      policies: [],
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
      },
      workerJobs: [],
      dependencies: {
        createContractRegistry: createHostContractRegistry,
        initializeDatabase,
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(createHostContractRegistry).toHaveBeenCalledWith({
      systems: expect.arrayContaining([
        {
          name: 'host',
          label: 'Host',
          role: 'source',
          enabled: true,
        },
        expect.objectContaining({ name: 'hr' }),
        expect.objectContaining({ name: 'learning' }),
      ]),
      canonicalEntities: expect.arrayContaining([
        expect.objectContaining({ name: 'Person' }),
        expect.objectContaining({ name: 'Employee' }),
      ]),
      contracts: expect.arrayContaining([
        expect.objectContaining({ name: 'hr-employee' }),
        expect.objectContaining({ name: 'learning-employee' }),
      ]),
      transforms: expect.arrayContaining([
        expect.objectContaining({ name: 'person-names-to-display-name' }),
      ]),
    });
    expect(context.contribution?.systems).toEqual([
      {
        name: 'host',
        label: 'Host',
        role: 'source',
        enabled: true,
      },
    ]);
    expect(initializeDatabase).toHaveBeenCalledWith(
      ':memory:',
      contractRegistry,
      expect.objectContaining({
        migrations: expect.arrayContaining([
          expect.objectContaining({
            version: 7,
            name: 'host-members',
          }),
        ]),
        repositories: expect.any(Array),
        materializers: expect.any(Array),
      }),
    );
  });

  it('adds a host contribution beside the legacy HR and Learning contracts', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;

    const context = await bootstrap({
      contribution: {
        systems: [{
          name: 'booking',
          label: 'Booking',
          role: 'source',
        }],
        canonicalEntities: [],
        contracts: [],
        transforms: [],
      },
      registry: {
        app: { enabled: true },
      },
      policies: [],
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
      },
      workerJobs: [],
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(context.contractRegistry.getSystem('booking').label).toBe('Booking');
    expect(context.contractRegistry.getSystem('hr').label).toBe(
      'Human Resources',
    );
    expect(context.contractRegistry.getSystem('learning').label).toBe(
      'Learning',
    );
  });

  it('adds contributed Systems to runtime environment validation', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const validateSystemConfigs = vi.fn().mockReturnValue({
      app: {
        type: 'sqlite',
        connectionString: ':memory:',
      },
    });

    const context = await bootstrap({
      contribution: {
        systems: [{
          name: 'booking',
          label: 'Booking',
          role: 'source',
        }],
        canonicalEntities: [],
        contracts: [],
        transforms: [],
      },
      policies: [],
      workerJobs: [],
      dependencies: {
        validateSystemConfigs,
        initializeDatabase: vi.fn().mockReturnValue(database),
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(validateSystemConfigs).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({
        booking: {
          enabled: true,
          description: 'Booking',
        },
      }),
    );
    expect(context.config.registry.booking).toEqual({
      enabled: true,
      description: 'Booking',
    });
  });

  it('validates a partial contribution against legacy registrations', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;

    const context = await bootstrap({
      contribution: {
        processes: [{
          name: 'hr-created-host-process',
          sourceSystem: 'hr',
          targetSystem: 'learning',
          event: 'created',
          entity: 'Employee',
          process: {
            prepare: () => undefined,
            transform: () => undefined,
          },
        }],
      },
      registry: {
        app: { enabled: true },
      },
      policies: [],
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
      },
      workerJobs: [],
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(context.contribution?.processes[0]?.sourceSystem).toBe('hr');
  });

  it('rejects an invalid host contribution before environment or database initialization', async () => {
    const validateSystemConfigs = vi.fn();
    const initializeDatabase = vi.fn();
    const createWorkerScheduler = vi.fn();

    await expect(bootstrap({
      contribution: {
        systems: [],
        canonicalEntities: [],
        contracts: [],
        transforms: [],
        migrations: [{
          name: 'entities',
          dependsOn: ['missing'],
          apply: () => undefined,
        }],
      },
      dependencies: {
        validateSystemConfigs,
        initializeDatabase,
        createWorkerScheduler,
      },
    })).rejects.toThrow(
      'Bootstrap step 1 (registry validation) failed: Migration entities references unknown dependency missing',
    );

    expect(validateSystemConfigs).not.toHaveBeenCalled();
    expect(initializeDatabase).not.toHaveBeenCalled();
    expect(createWorkerScheduler).not.toHaveBeenCalled();
  });

  it('exposes one validated contract registry for runtime consumers', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const contractRegistry = {
      getCanonicalEntity: vi.fn(),
      getSystem: vi.fn(),
      getContract: vi.fn(),
      getField: vi.fn(),
      getRelationship: vi.fn(),
      getTransform: vi.fn(),
    } as unknown as ContractRegistry;
    const createContractRegistry = vi.fn().mockReturnValue(contractRegistry);
    const initializeDatabase = vi.fn().mockReturnValue(database);

    const context = await bootstrap({
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
      },
      workerJobs: [],
      dependencies: {
        createContractRegistry,
        initializeDatabase,
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(createContractRegistry).toHaveBeenCalledOnce();
    expect(initializeDatabase).toHaveBeenCalledWith(
      ':memory:',
      contractRegistry,
      expect.objectContaining({
        migrations: expect.any(Array),
        repositories: expect.any(Array),
        materializers: expect.any(Array),
      }),
    );
    expect(context.contractRegistry).toBe(contractRegistry);
  });

  it('fails explicitly when a runtime capability lookup is not configured', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;

    const context = await bootstrap({
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
      },
      workerJobs: [],
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(() => getSystemConnection(context, 'learning')).toThrow(
      'System learning has no configured connection',
    );
  });

  it('fails before environment validation when the registry is invalid', async () => {
    const validateSystemConfigs = vi.fn();

    await expect(bootstrap({
      dependencies: {
        validateRegistry: () => {
          throw new Error('APP system must always be enabled');
        },
        validateSystemConfigs,
      },
    })).rejects.toThrow(
      'Bootstrap step 1 (registry validation) failed: APP system must always be enabled',
    );

    expect(validateSystemConfigs).not.toHaveBeenCalled();
  });

  it('fails before environment and scheduler startup for invalid contracts', async () => {
    const validateSystemConfigs = vi.fn();
    const initializeDatabase = vi.fn();
    const createWorkerScheduler = vi.fn();

    await expect(bootstrap({
      dependencies: {
        createContractRegistry: () => createContractRegistry({
          ...personEmployeeRegistryConfiguration,
          canonicalEntities:
            personEmployeeRegistryConfiguration.canonicalEntities.map(
              (entity) => entity.name === 'Employee'
                ? { ...entity, parentEntity: 'MissingParent' }
                : entity,
            ),
        }),
        validateSystemConfigs,
        initializeDatabase,
        createWorkerScheduler,
      },
    })).rejects.toThrow(
      'Bootstrap step 1 (registry validation) failed: Employee references unknown parent entity MissingParent',
    );

    expect(validateSystemConfigs).not.toHaveBeenCalled();
    expect(initializeDatabase).not.toHaveBeenCalled();
    expect(createWorkerScheduler).not.toHaveBeenCalled();
  });

  it('fails fast with a clear environment validation error', async () => {
    const initializeDatabase = vi.fn();

    await expect(bootstrap({
      dependencies: {
        validateSystemConfigs: () => {
          throw new Error('HR_CONNECTION_STRING is required for sqlite system hr');
        },
        initializeDatabase,
      },
    })).rejects.toThrow(
      'Bootstrap step 2 (environment validation) failed: HR_CONNECTION_STRING is required for sqlite system hr',
    );

    expect(initializeDatabase).not.toHaveBeenCalled();
  });

  it('validates environment variables for the injected registry', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;

    const context = await bootstrap({
      registry: {
        app: { enabled: true },
      },
      policies: [],
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
      },
      workerJobs: [],
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection: vi.fn(),
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(Object.keys(context.config.systems)).toEqual(['app']);
  });

  it('initializes and probes the APP database from validated configuration', async () => {
    const queryProbe = vi.fn().mockReturnValue({ ok: 1 });
    const database = {
      checkHealth: queryProbe,
      prepare: vi.fn().mockReturnValue({ get: queryProbe }),
    } as unknown as DatabaseConnection;
    const initializeDatabase = vi.fn().mockReturnValue(database);

    const context = await bootstrap({
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        HR_CONNECTION_TYPE: 'api',
        HR_API_URL: 'https://hr.example.test/api',
        HR_API_TOKEN: 'hr-token',
        LEARNING_CONNECTION_TYPE: 'api',
        LEARNING_API_URL: 'https://learning.example.test/api',
        LEARNING_API_TOKEN: 'learning-token',
      },
      dependencies: {
        initializeDatabase,
        initializeSystemConnection: vi.fn().mockResolvedValue({}),
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(initializeDatabase).toHaveBeenCalledWith(
      ':memory:',
      expect.any(Object),
      expect.objectContaining({
        migrations: expect.any(Array),
        repositories: expect.any(Array),
        materializers: expect.any(Array),
      }),
    );
    expect(queryProbe).toHaveBeenCalledOnce();
    expect(context.database).toBe(database);
    expect(context.config.systems).toEqual({
      app: {
        type: 'sqlite',
        connectionString: ':memory:',
      },
      hr: expect.objectContaining({
        type: 'api',
        apiUrl: 'https://hr.example.test/api',
      }),
      learning: expect.objectContaining({
        type: 'api',
        apiUrl: 'https://learning.example.test/api',
      }),
    });
  });

  it('closes the APP database when its connectivity probe fails', async () => {
    const close = vi.fn();
    const database = {
      checkHealth: vi.fn(() => {
        throw new Error('database is read-only');
      }),
      close,
    } as unknown as DatabaseConnection;

    await expect(bootstrap({
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        HR_CONNECTION_TYPE: 'api',
        HR_API_URL: 'https://hr.example.test/api',
        HR_API_TOKEN: 'hr-token',
        LEARNING_CONNECTION_TYPE: 'api',
        LEARNING_API_URL: 'https://learning.example.test/api',
        LEARNING_API_TOKEN: 'learning-token',
      },
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
      },
    })).rejects.toThrow(
      'Bootstrap step 3 (APP database initialization) failed: database is read-only',
    );

    expect(close).toHaveBeenCalledOnce();
  });

  it('records unavailable external systems without blocking startup', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const initializeSystemConnection = vi.fn()
      .mockResolvedValueOnce({ client: 'hr' })
      .mockRejectedValueOnce(new Error('learning unavailable'));
    const warn = vi.fn();

    const context = await bootstrap({
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection,
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn, error: vi.fn() },
      },
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        HR_CONNECTION_TYPE: 'api',
        HR_API_URL: 'https://hr.example.test/api',
        HR_API_TOKEN: 'hr-token',
        LEARNING_CONNECTION_TYPE: 'api',
        LEARNING_API_URL: 'https://learning.example.test/api',
        LEARNING_API_TOKEN: 'learning-token',
      },
    });

    expect(initializeSystemConnection).toHaveBeenCalledTimes(2);
    expect(context.connections.hr).toEqual({
      status: 'connected',
      connection: { client: 'hr' },
    });
    expect(context.connections.learning).toEqual({
      status: 'unavailable',
      error: 'learning unavailable',
    });
    expect(warn).toHaveBeenCalledWith(
      '[bootstrap] System learning is unavailable: learning unavailable',
    );
  });

  it('starts configured workers and logs the startup summary', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const start = vi.fn();
    const createWorkerScheduler = vi.fn().mockReturnValue({
      start,
      stop: vi.fn(),
    });
    const info = vi.fn();
    const workers = [
      { name: 'poll-hr', path: '/workers/poll-hr.ts', interval: 1000 },
      {
        name: 'reconcile-hr-learning',
        path: '/workers/reconcile-hr-learning.ts',
        interval: 2000,
      },
    ];

    const context = await bootstrap({
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        HR_CONNECTION_TYPE: 'api',
        HR_API_URL: 'https://hr.example.test/api',
        HR_API_TOKEN: 'hr-token',
        LEARNING_CONNECTION_TYPE: 'api',
        LEARNING_API_URL: 'https://learning.example.test/api',
        LEARNING_API_TOKEN: 'learning-token',
      },
      workerJobs: workers,
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection: vi.fn().mockResolvedValue({}),
        createWorkerScheduler,
        logger: { info, warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(createWorkerScheduler).toHaveBeenCalledWith({
      jobs: workers,
      root: expect.any(String),
    });
    expect(start).toHaveBeenCalledOnce();
    expect(context.scheduler).toEqual(expect.objectContaining({
      start: expect.any(Function),
      stop: expect.any(Function),
    }));
    expect(context.workers).toEqual(workers);
    expect(info).toHaveBeenCalledWith(
      '[bootstrap] Enabled systems: app, hr, learning',
    );
    expect(info).toHaveBeenCalledWith(
      '[bootstrap] Sync policies: hr -> learning (Employee)',
    );
    expect(info).toHaveBeenCalledWith(
      '[bootstrap] Workers: poll-hr (1000ms), reconcile-hr-learning (2000ms)',
    );
  });

  it('passes the validated APP database path to default workers', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const createWorkerScheduler = vi.fn().mockReturnValue({
      start: vi.fn(),
      stop: vi.fn(),
    });

    await bootstrap({
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: '/data/custom-bridgekit.db',
        HR_CONNECTION_TYPE: 'api',
        HR_API_URL: 'https://hr.example.test/api',
        HR_API_TOKEN: 'hr-token',
        LEARNING_CONNECTION_TYPE: 'api',
        LEARNING_API_URL: 'https://learning.example.test/api',
        LEARNING_API_TOKEN: 'learning-token',
      },
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection: vi.fn().mockResolvedValue({}),
        createWorkerScheduler,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    const jobs = createWorkerScheduler.mock.calls[0][0].jobs;
    for (const worker of jobs) {
      expect(worker.worker.workerData).toEqual(expect.objectContaining({
        dbPath: '/data/custom-bridgekit.db',
      }));
    }
    expect(jobs.map((worker: { name: string }) => worker.name)).toEqual([
      'processing-worker',
      'action-delivery-worker',
      'cleanup-worker',
    ]);
    expect(jobs.map((worker: { interval: number }) => worker.interval)).toEqual([
      10000,
      10000,
      3600000,
    ]);
    expect(jobs.find(
      (worker: { name: string }) => worker.name === 'action-delivery-worker',
    ).worker.workerData).toEqual(expect.objectContaining({
      dbPath: '/data/custom-bridgekit.db',
      systemConnections: {
        hr: {
          type: 'api',
          apiUrl: 'https://hr.example.test/api',
          apiToken: 'hr-token',
        },
        learning: {
          type: 'api',
          apiUrl: 'https://learning.example.test/api',
          apiToken: 'learning-token',
        },
      },
    }));
    expect(jobs.find(
      (worker: { name: string }) => worker.name === 'action-delivery-worker',
    ).worker.workerData).not.toHaveProperty('learningApiUrl');
    expect(jobs.find(
      (worker: { name: string }) => worker.name === 'action-delivery-worker',
    ).worker.workerData).not.toHaveProperty('learningApiToken');
    expect(jobs.find(
      (worker: { name: string }) => worker.name === 'action-delivery-worker',
    ).worker.workerData).not.toHaveProperty('learningConnectionString');
    expect(jobs.find(
      (worker: { name: string }) => worker.name === 'cleanup-worker',
    ).worker.workerData).toEqual({
      dbPath: '/data/custom-bridgekit.db',
      driver: 'sqlite',
      retentionDays: 30,
      syncRetentionDays: 30,
    });
  });

  it('passes a validated Learning SQLite connection to Action Delivery', async () => {
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const createWorkerScheduler = vi.fn().mockReturnValue({
      start: vi.fn(),
      stop: vi.fn(),
    });

    await bootstrap({
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        LEARNING_CONNECTION_TYPE: 'sqlite',
        LEARNING_CONNECTION_STRING: '/data/learning.db',
      },
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection: vi.fn().mockResolvedValue({}),
        createWorkerScheduler,
      },
    });

    const jobs = createWorkerScheduler.mock.calls[0][0].jobs;
    expect(jobs.find(
      (worker: { name: string }) => worker.name === 'action-delivery-worker',
    ).worker.workerData).toEqual(expect.objectContaining({
      systemConnections: {
        learning: {
          type: 'sqlite',
          connectionString: '/data/learning.db',
        },
      },
    }));
  });

  it('closes the APP database when worker initialization fails', async () => {
    const close = vi.fn();
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
      close,
    } as unknown as DatabaseConnection;

    await expect(bootstrap({
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        HR_CONNECTION_TYPE: 'api',
        HR_API_URL: 'https://hr.example.test/api',
        HR_API_TOKEN: 'hr-token',
        LEARNING_CONNECTION_TYPE: 'api',
        LEARNING_API_URL: 'https://learning.example.test/api',
        LEARNING_API_TOKEN: 'learning-token',
      },
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection: vi.fn().mockResolvedValue({}),
        createWorkerScheduler: () => {
          throw new Error('Bree unavailable');
        },
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    })).rejects.toThrow(
      'Bootstrap step 5 (worker initialization) failed: Bree unavailable',
    );

    expect(close).toHaveBeenCalledOnce();
  });

  it('closes initialized System Connections when worker initialization fails', async () => {
    const connectionClose = vi.fn();
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
      close: vi.fn(),
    } as unknown as DatabaseConnection;

    await expect(bootstrap({
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        HR_CONNECTION_TYPE: 'api',
        HR_API_URL: 'https://hr.example.test/api',
        HR_API_TOKEN: 'hr-token',
      },
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection: vi.fn().mockResolvedValue({
          client: 'hr',
          close: connectionClose,
        }),
        createWorkerScheduler: () => {
          throw new Error('Bree unavailable');
        },
      },
    })).rejects.toThrow('Bree unavailable');

    expect(connectionClose).toHaveBeenCalledOnce();
  });

  it('closes initialized System Connections during normal shutdown', async () => {
    const connectionClose = vi.fn();
    const database = {
      checkHealth: vi.fn(),
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const scheduler = {
      start: vi.fn(),
      stop: vi.fn(function stopWorker(
        this: typeof scheduler,
        name?: string,
      ): Promise<void> {
        if (name === undefined) {
          return this.stop('processing-worker');
        }
        return Promise.resolve();
      }),
    };

    const context = await bootstrap({
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        HR_CONNECTION_TYPE: 'api',
        HR_API_URL: 'https://hr.example.test/api',
        HR_API_TOKEN: 'hr-token',
      },
      startWorkers: false,
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection: vi.fn().mockResolvedValue({
          close: connectionClose,
          client: { live: true },
        }),
        createWorkerScheduler: vi.fn().mockReturnValue(scheduler),
      },
    });

    expect(JSON.parse(JSON.stringify(context.config.systems))).toEqual({
      app: {
        type: 'sqlite',
        connectionString: ':memory:',
      },
      hr: {
        type: 'api',
        apiUrl: 'https://hr.example.test/api',
        apiToken: 'hr-token',
      },
    });

    await context.scheduler.stop();

    expect(scheduler.stop).toHaveBeenCalledTimes(2);
    expect(scheduler.stop).toHaveBeenNthCalledWith(1);
    expect(scheduler.stop).toHaveBeenNthCalledWith(2, 'processing-worker');
    expect(connectionClose).toHaveBeenCalledOnce();
  });
});

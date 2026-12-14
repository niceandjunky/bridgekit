// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { defineEngineConfiguration } from '@niceandjunky/bridgekit-engine';
import { main } from '../../../../src/server.js';
import {
  initializeDatabase as initializeDatabaseWithContribution,
  type DatabaseConnection,
} from '../../../../packages/engine/src/persistence/database.js';
import { AppDatabaseClient } from '../../../../packages/engine/src/workflows/app-client.js';
import {
  createSqliteAsyncAppPersistence,
} from '../../../../packages/engine/src/persistence/database.js';
import {
  EngineWebhookAcceptor,
} from '../../../../packages/engine/src/webhooks/webhook-acceptor.js';
import {
  getSyncEngineTar,
} from '../../../../packages/engine/src/persistence/engine-tar.js';
import { WebhookHandler } from '../../../../packages/engine/src/webhooks/handler.js';
import { PayloadValidator } from '../../../../packages/engine/src/webhooks/payload-validator.js';
import { TriggerProcessor } from '../../../../packages/engine/src/workflows/trigger-processor.js';
import { bootstrap, type BootstrapContext } from '../../test/support/example-bootstrap.js';
import type { ContractRegistry } from '@niceandjunky/bridgekit-engine';
import {
  createBridgekitProcessReactionRegistry,
} from './contribution.js';
import {
  personEmployeeEntityPersistence,
} from './app/entity-persistence.js';
import {
  getPersonEmployeeRegistry,
} from './contracts/person-employee.registry.js';

const environment = {
  APP_CONNECTION_TYPE: 'sqlite',
  APP_CONNECTION_STRING: ':memory:',
};
const inMemoryRegistry = {
  app: { enabled: true },
  source: { enabled: true },
  target: { enabled: true },
} as const;

const runtimes: BootstrapContext[] = [];
const temporaryDirectories: string[] = [];

async function initializeDatabase(
  dbPath?: string,
): Promise<DatabaseConnection> {
  const database = initializeDatabaseWithContribution(
    dbPath ?? ':memory:',
    getPersonEmployeeRegistry(),
    personEmployeeEntityPersistence,
    {},
  );
  await createSqliteAsyncAppPersistence(database).migrate(
    personEmployeeEntityPersistence,
    getPersonEmployeeRegistry(),
  );
  return database;
}

afterEach(() => {
  for (const runtime of runtimes.splice(0)) {
    if (runtime.database.open) {
      runtime.database.close();
    }
    for (const connection of Object.values(runtime.connections)) {
      if (
        connection.status === 'connected'
        && isClosableConnection(connection.connection)
        && connection.connection.open
      ) {
        connection.connection.close();
      }
    }
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true });
  }
});

function isClosableConnection(
  connection: unknown,
): connection is { close(): void; open: boolean } {
  return typeof connection === 'object'
    && connection !== null
    && 'close' in connection
    && typeof connection.close === 'function'
    && 'open' in connection
    && typeof connection.open === 'boolean';
}

describe('bootstrap integration', () => {
  it('materializes Client entities through the async persistence seam', async () => {
    const database = await initializeDatabase();
    const persistence =
      createSqliteAsyncAppPersistence(database);
    const registry = new (
      await import(
        '../../../../packages/engine/src/contracts/entity-persistence.js'
      )
    ).EntityPersistenceRegistry(personEmployeeEntityPersistence);
    const entities = registry.bind(persistence);

    const { internalId } = await entities.materialize({
      entityId: 'entity-employee',
      sourceSystem: 'hr',
      sourceExternalId: 'HR-ASYNC-1',
      employeeId: 'EMP-ASYNC-1',
      person: {
        firstName: 'Async',
        lastName: 'Employee',
        email: 'async.employee@example.test',
      },
    });
    const employee = await entities.getRepositoryForEntity<
      {
        load(id: string): Promise<{
          id: string;
          personId: string;
          employeeId: string | null;
        }>;
      }
    >('Employee').load(internalId);

    expect(employee).toMatchObject({
      id: internalId,
      employeeId: 'emp-async-1',
    });
    await persistence.close();
  });

  it('applies Client entity migrations through the async persistence seam', async () => {
    const registry = getPersonEmployeeRegistry();
    const database = initializeDatabaseWithContribution(
      ':memory:',
      registry,
    );
    const persistence =
      createSqliteAsyncAppPersistence(database);
    const { createAsyncEntityPersistenceContribution } = await import(
      '../../../../packages/engine/src/contracts/entity-persistence.js'
    );

    await persistence.migrate(
      createAsyncEntityPersistenceContribution({
        migrations: personEmployeeEntityPersistence.migrations,
      }),
      registry,
    );

    await expect(persistence.execute(
      'SELECT id FROM employees',
    )).resolves.toEqual({ rows: [], affectedRows: 0 });
    await persistence.close();
  });

  it('serializes complete Action Delivery configuration for isolated workers', async () => {
    const operation = 'fulfillment.createOrder';
    const operationSchema = z.toJSONSchema(z.object({
      targetSystem: z.literal('fulfillment'),
      operation: z.literal(operation),
      payload: z.object({ orderId: z.string().min(1) }),
      idempotencyKey: z.string().min(1),
    }));
    const contributionModule = `data:text/javascript,${
      encodeURIComponent(`
        export default {
          drivers: [{
            name: 'fulfillment-api',
            system: 'fulfillment',
            connectionType: 'api',
            requiredRuntimeConfiguration: ['apiUrl', 'apiToken'],
            factory() {
              return {
                async deliver() {
                  return { status: 'success' };
                }
              };
            }
          }]
        };
      `)
    }`;
    const createWorkerScheduler = vi.fn().mockReturnValue({
      start: vi.fn(),
      stop: vi.fn(),
    });
    const initializeSystemConnection = vi.fn().mockResolvedValue({});
    const context = await bootstrap({
      configuration: {
        policy: {
          processingIntervalSeconds: 17,
          triggerProcessingMaxAttempts: 4,
          actionDeliveryMaxAttempts: 6,
          stuckThresholdSeconds: 301,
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
          fulfillment: {
            type: 'api',
            apiUrl: 'https://fulfillment.example.test/api',
            apiToken: 'fulfillment-token',
          },
        },
        integration: {
          contributionModule,
          systems: [{
            name: 'fulfillment',
            label: 'Fulfillment',
            role: 'destination',
          }],
          operations: [{
            operation,
            processOutputSchema: operationSchema,
            driverInputSchema: operationSchema,
          }],
        },
      },
      dependencies: {
        initializeSystemConnection,
        createWorkerScheduler,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });
    runtimes.push(context);
    const actionDeliveryWorker = context.workers.find(
      ({ name }) => name === 'action-delivery-worker',
    );

    expect(actionDeliveryWorker).toMatchObject({
      interval: 17_000,
      worker: {
        workerData: {
          dbPath: ':memory:',
          driver: 'sqlite',
          systemConnections: {
            fulfillment: {
              type: 'api',
              apiUrl: 'https://fulfillment.example.test/api',
              apiToken: 'fulfillment-token',
            },
          },
          actionDeliveryDriverModules: [contributionModule],
          hostContributionModules: [],
          mockOutbound: false,
          actionDeliveryMaxAttempts: 6,
          stuckThresholdSeconds: 301,
          systemConnectionAvailability: {
            fulfillment: { status: 'connected' },
          },
          mappingSystemIds: {},
          operationContracts: [
            expect.objectContaining({ operation }),
          ],
        },
      },
    });
  });

  it('serializes complete Trigger Processing configuration for isolated workers', async () => {
    const operationSchema = z.toJSONSchema(z.object({
      operation: z.literal('fulfillment.createOrder'),
      payload: z.object({ orderId: z.string().min(1) }),
    }));
    const contributionModule = `data:text/javascript,${
      encodeURIComponent(`
        export default {
          systems: [{
            name: 'fulfillment',
            label: 'Fulfillment',
            role: 'destination',
            enabled: true
          }],
          processes: [{
            name: 'fulfill-order',
            sourceSystem: 'orders',
            event: 'placed',
            targetSystem: 'fulfillment',
            process: {
              prepare() {},
              transform() {
                return {
                  operation: 'fulfillment.createOrder',
                  payload: { orderId: 'order-123' }
                };
              }
            }
          }]
        };
      `)
    }`;
    const context = await bootstrap({
      configuration: {
        policy: {
          processingIntervalSeconds: 17,
          triggerProcessingMaxAttempts: 4,
          actionDeliveryMaxAttempts: 6,
          stuckThresholdSeconds: 301,
          cleanupIntervalSeconds: 60,
          retentionDays: 30,
          syncLogRetentionDays: 7,
          mockOutbound: true,
        },
        appDatabase: {
          type: 'sqlite',
          connectionString: ':memory:',
        },
        systemConnections: {},
        integration: {
          contributionModule,
          systems: [{
            name: 'orders',
            label: 'Orders',
            role: 'source',
          }],
          operations: [{
            operation: 'fulfillment.createOrder',
            processOutputSchema: operationSchema,
            driverInputSchema: operationSchema,
          }],
          mappingSystemIds: {
            fulfillment: 'fulfillment_id',
          },
        },
      },
      dependencies: {
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });
    runtimes.push(context);
    const processingWorker = context.workers.find(
      ({ name }) => name === 'processing-worker',
    );

    expect(processingWorker).toMatchObject({
      interval: 17_000,
      worker: {
        workerData: {
          dbPath: ':memory:',
          driver: 'sqlite',
          processingIntervalSeconds: 17,
          triggerProcessingMaxAttempts: 4,
          stuckThresholdSeconds: 301,
          operationContracts: [
            expect.objectContaining({
              operation: 'fulfillment.createOrder',
            }),
          ],
          registryConfiguration: {
            systems: [
              expect.objectContaining({ name: 'orders' }),
            ],
            canonicalEntities: [],
            contracts: [],
            transforms: [],
          },
          mappingSystemIds: {
            fulfillment: 'fulfillment_id',
          },
          processReactionModules: [contributionModule],
        },
      },
    });
    expect(processingWorker?.worker?.workerData.processReactionModules)
      .not.toEqual(expect.arrayContaining([
        expect.stringContaining('systems/contribution'),
      ]));
  });

  it('passes the bootstrapped registry to record-scoped adapter validation', async () => {
    const scheduler = {
      start: vi.fn(),
      stop: vi.fn(),
    };
    const context = await bootstrap({
      environment,
      workerJobs: [],
      dependencies: {
        createWorkerScheduler: vi.fn().mockReturnValue(scheduler),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });
    runtimes.push(context);
    const getTransform = vi.fn((name: string) =>
      context.contractRegistry.getTransform(name),
    );
    const contractRegistry: ContractRegistry = {
      getCanonicalEntity: (name) =>
        context.contractRegistry.getCanonicalEntity(name),
      getSystem: (name) => context.contractRegistry.getSystem(name),
      getContract: (system, entity, version) =>
        context.contractRegistry.getContract(system, entity, version),
      getField: (entity, name) => context.contractRegistry.getField(entity, name),
      getRelationship: (entity, name) =>
        context.contractRegistry.getRelationship(entity, name),
      getTransform,
    };
    const webhookHandler = new WebhookHandler(
      { webhookSecrets: {}, hmacVerify: false },
      new PayloadValidator(),
      new EngineWebhookAcceptor(getSyncEngineTar(context.database)),
    );
    const result = await webhookHandler.handleWebhook(
      'hr',
      'new-employee-joins',
      {
        specversion: '1.0',
        type: 'hr.new-employee-joins',
        source: 'hr',
        id: 'malformed-record-1',
        data: {
          id: 1,
          employeeId: 'malformed-record-1',
          displayName: 'Ada Lovelace',
        },
      },
    );
    if (result.outcome !== 'ACCEPTED') {
      throw new Error('Expected accepted webhook');
    }

    const processor = new TriggerProcessor(context.database, {
      appClient: new AppDatabaseClient(
        context.database,
        context.entityPersistence,
      ),
      processReactionRegistry: createBridgekitProcessReactionRegistry(
        contractRegistry,
      ),
      operationRegistry: context.operationRegistry,
      entityPersistence: context.entityPersistence,
    });
    expect(await processor.processPending()).toBe(0);
    expect(getTransform).toHaveBeenCalledOnce();
    expect(context.database.prepare(`
      SELECT status, processing_error
      FROM triggers
      WHERE id = ?
    `).get(result.triggerId)).toMatchObject({
      status: 'failed',
      processing_error: expect.any(String),
    });
    expect(scheduler.start).toHaveBeenCalledOnce();
    expect(context.database.open).toBe(true);
  });

  it('rejects APP materialisation drift before scheduler startup', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'bridgekit-bootstrap-'));
    temporaryDirectories.push(directory);
    const appPath = path.join(directory, 'drifted-app.db');
    (await initializeDatabase(appPath)).close();

    const drifted = new Database(appPath);
    drifted.pragma('foreign_keys = OFF');
    drifted.exec(`
      DROP TABLE employees;
      DROP TABLE people;
      CREATE TABLE people (
        id TEXT,
        first_name TEXT,
        last_name TEXT,
        email TEXT,
        created_at TIMESTAMP,
        updated_at TIMESTAMP,
        deleted_at TIMESTAMP
      );
      CREATE TABLE employees (
        id TEXT PRIMARY KEY,
        person_id TEXT NOT NULL,
        manager_employee_id TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        deleted_at TIMESTAMP,
        FOREIGN KEY (person_id) REFERENCES people(id),
        FOREIGN KEY (manager_employee_id) REFERENCES employees(id)
      );
    `);
    drifted.close();
    const createWorkerScheduler = vi.fn();

    await expect(bootstrap({
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: appPath,
      },
      dependencies: {
        createWorkerScheduler,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    })).rejects.toThrow(
      /APP schema drift for people: .*primary key/i,
    );

    expect(createWorkerScheduler).not.toHaveBeenCalled();
  });

  it('rejects registry-declared columns with incompatible SQLite types', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'bridgekit-bootstrap-'));
    temporaryDirectories.push(directory);
    const appPath = path.join(directory, 'typed-app.db');
    (await initializeDatabase(appPath)).close();

    const drifted = new Database(appPath);
    drifted.pragma('foreign_keys = OFF');
    drifted.exec(`
      ALTER TABLE people RENAME TO people_available;
      CREATE TABLE people (
        id TEXT PRIMARY KEY,
        first_name TEXT,
        last_name TEXT,
        email INTEGER,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        deleted_at TIMESTAMP
      );
    `);
    drifted.close();

    await expect(bootstrap({
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: appPath,
      },
      workerJobs: [],
      dependencies: {
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    })).rejects.toThrow(
      /APP schema drift for people: email must use a TEXT type/i,
    );
  });

  it('does not create a configured external SQLite file during bootstrap', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'bridgekit-bootstrap-'));
    temporaryDirectories.push(directory);
    const missingPath = path.join(directory, 'missing.db');

    const context = await bootstrap({
      registry: {
        app: inMemoryRegistry.app,
        target: inMemoryRegistry.target,
      },
      policies: [],
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        TARGET_CONNECTION_TYPE: 'sqlite',
        TARGET_CONNECTION_STRING: missingPath,
      },
      workerJobs: [],
      dependencies: {
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });
    runtimes.push(context);

    expect(context.connections.target.status).toBe('unavailable');
    expect(existsSync(missingPath)).toBe(false);
  });

  it('opens existing external SQLite files without creating or migrating schemas', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'bridgekit-bootstrap-'));
    temporaryDirectories.push(directory);
    const sourcePath = path.join(directory, 'source.db');
    const targetPath = path.join(directory, 'target.db');
    new Database(sourcePath).close();
    new Database(targetPath).close();

    const context = await bootstrap({
      registry: inMemoryRegistry,
      policies: [],
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        SOURCE_CONNECTION_TYPE: 'sqlite',
        SOURCE_CONNECTION_STRING: sourcePath,
        TARGET_CONNECTION_TYPE: 'sqlite',
        TARGET_CONNECTION_STRING: targetPath,
      },
      workerJobs: [],
      dependencies: {
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });
    runtimes.push(context);

    const tables = context.database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;

    expect(tables.map(({ name }) => name)).toEqual(expect.arrayContaining([
      'systems',
      'entities',
      'mappings',
      'sync_logs',
      'polling_runs',
      'reconciliation_runs',
    ]));
    expect(context.connections.source.status).toBe('connected');
    expect(context.connections.target.status).toBe('connected');
    expect(context.config.systems.app).toMatchObject({
      type: 'sqlite',
      connectionString: ':memory:',
    });
    const source = context.connections.source;
    if (source.status !== 'connected') {
      throw new Error(`Expected source connection: ${source.error}`);
    }
    const sourceTables = (source.connection as Database.Database)
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all();
    expect(sourceTables).toEqual([]);
  });

  it('bootstraps before the server accepts requests', async () => {
    const runtime = await main({
      configuration: defineEngineConfiguration({
        policy: {
          role: 'http',
          processingIntervalSeconds: 5,
          triggerProcessingMaxAttempts: 3,
          actionDeliveryMaxAttempts: 3,
          stuckThresholdSeconds: 300,
          cleanupIntervalSeconds: 60,
          retentionDays: 30,
          syncLogRetentionDays: 7,
          mockOutbound: true,
        },
        appDatabase: {
          type: 'sqlite',
          connectionString: ':memory:',
        },
        systemConnections: {},
        integration: {},
      }),
      host: '127.0.0.1',
      port: 0,
      registerSignalHandlers: false,
      syncSchedules: [],
      environment,
    });

    expect((await fetch(`${runtime.baseUrl}/health`)).status).toBe(200);

    await runtime.close();
  });
});

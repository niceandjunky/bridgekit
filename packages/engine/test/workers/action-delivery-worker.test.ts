// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'node:os';
import path from 'path';
import { z } from 'zod';
import {
  initializeDatabase as initializeDatabaseWithContribution,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import { TARLogger } from '../../src/webhooks/tar-logger.js';
import {
  runActionDeliveryWorker,
  type ActionDeliveryWorkerData,
} from '../../src/workers/action-delivery-worker.js';
import {
  createFixtureActionOperationRegistry,
} from '../support/fixture-contracts.js';
import hostContribution from '../support/host-process-contribution.js';
import {
  createOwnedResourceTracker,
} from '../support/owned-resource-tracker.js';

let testDirectory: string;
let testDbPath: string;
const ownedDatabases = createOwnedResourceTracker();
const fixtureActionDeliveryDriverModule = new URL(
  '../support/fixture-drivers.ts',
  import.meta.url,
).href;

function initializeDatabase(dbPath: string): DatabaseConnection {
  const database = initializeDatabaseWithContribution(dbPath);
  ownedDatabases.own(database);
  return database;
}

function workerData(
  overrides: Partial<ActionDeliveryWorkerData> = {},
): ActionDeliveryWorkerData {
  return {
    dbPath: testDbPath,
    driver: 'sqlite',
    systemConnections: {},
    actionDeliveryDriverModules: [fixtureActionDeliveryDriverModule],
    hostContributionModules: [],
    mockOutbound: true,
    actionDeliveryMaxAttempts: 3,
    stuckThresholdSeconds: 300,
    systemConnectionAvailability: {},
    mappingSystemIds: {},
    operationContracts:
      createFixtureActionOperationRegistry().serialize(),
    ...overrides,
  };
}

function seedPendingDestinationAction(): void {
  const db = initializeDatabase(testDbPath);
  const logger = new TARLogger();
  logger.logTrigger(db, 'transaction-1', 'origin', 'created', 'source-1', {});
  logger.logAction(
    db,
    'transaction-1',
    0,
    'destination',
    {
      recordKey: 'profile-1',
      firstName: 'Avery',
      lastName: 'Stone',
      email: 'avery@example.test',
    },
    'destination.createProfile',
  );
  logger.updateTriggerStatus(db, 'transaction-1', 'processed');
  db.close();
}

function expectDestinationActionUnclaimed(): void {
  const db = initializeDatabase(testDbPath);
  expect(db.prepare(`
    SELECT status, delivery_attempts
    FROM actions
    WHERE transaction_id = ?
  `).get('transaction-1')).toEqual({
    status: 'PENDING',
    delivery_attempts: 0,
  });
  db.close();
}

beforeEach(() => {
  testDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'bridgekit-action-delivery-worker-'),
  );
  testDbPath = path.join(testDirectory, 'action-delivery-worker.db');
});

afterEach(async () => {
  vi.restoreAllMocks();
  try {
    await ownedDatabases.closeAll();
  } finally {
    fs.rmSync(testDirectory, { recursive: true, force: true });
  }
});

describe('runActionDeliveryWorker', () => {
  it('passes a normalized Database Session to a database Driver and closes it', async () => {
    seedPendingDestinationAction();
    const databaseSessionModule = `data:text/javascript,${
      encodeURIComponent(`
        let closed = false;
        export function isClosed() {
          return closed;
        }
        export async function createDatabaseAdapter(connection) {
          if (connection.type !== 'postgres') {
            throw new Error('expected the canonical postgres connection type');
          }
          return {
            dialect: 'postgres',
            async execute(sql, parameters) {
              return {
                rows: [{ id: parameters[0] }],
                affectedRows: 1
              };
            },
            async transaction(operation) {
              return operation(this);
            },
            async health() {
              return { dialect: 'postgres', healthy: true };
            },
            async close() {
              closed = true;
            }
          };
        }
      `)
    }`;
    const contributionModule = `data:text/javascript,${
      encodeURIComponent(`
        export default {
          drivers: [{
            name: 'destination-postgres',
            system: 'destination',
            connectionType: 'postgres',
            requiredRuntimeConfiguration: ['connectionString'],
            factory({ connection, databaseSession }) {
              if (connection.type !== 'postgres') {
                throw new Error('expected a postgres connection');
              }
              if (
                databaseSession === undefined ||
                databaseSession.dialect !== 'postgres'
              ) {
                throw new Error('expected a normalized Database Session');
              }
              return {
                async deliver(request) {
                  const result = await databaseSession.execute(
                    'INSERT INTO client_profiles (id) VALUES (?)',
                    [request.idempotencyKey]
                  );
                  return {
                    status: 'success',
                    externalId: String(result.rows[0].id)
                  };
                }
              };
            }
          }]
        };
      `)
    }`;

    await expect(runActionDeliveryWorker(workerData({
      externalDatabaseSessionModule: databaseSessionModule,
      systemConnections: {
        destination: {
          type: 'postgresql',
          connectionString:
            'postgresql://bridgekit:secret@destination.example.test/bridgekit',
          tls: {
            enabled: false,
            rejectUnauthorized: true,
          },
          pool: {
            maxConnections: 5,
            acquisitionTimeoutMs: 5000,
            idleTimeoutMs: 30000,
          },
        },
      },
      actionDeliveryDriverModules: [contributionModule],
      mockOutbound: false,
      systemConnectionAvailability: {
        destination: { status: 'connected' },
      },
    }))).resolves.toBe(1);

    const sessionModule = await import(databaseSessionModule) as {
      isClosed(): boolean;
    };
    expect(sessionModule.isClosed()).toBe(true);
    const resultDb = initializeDatabase(testDbPath);
    expect(resultDb.prepare(`
      SELECT delivery_external_id, status
      FROM actions
      WHERE transaction_id = ?
    `).get('transaction-1')).toEqual({
      delivery_external_id: 'transaction-1#0',
      status: 'SUCCESS',
    });
    resultDb.close();
  });

  it('records an unavailable database connection as an explicit Result', async () => {
    seedPendingDestinationAction();
    const databaseSessionModule = `data:text/javascript,${
      encodeURIComponent(`
        let closed = false;
        export function isClosed() {
          return closed;
        }
        export async function createDatabaseAdapter() {
          return {
            dialect: 'mysql',
            async execute() {
              return { rows: [], affectedRows: 0 };
            },
            async transaction(operation) {
              return operation(this);
            },
            async health() {
              throw new Error('destination database is temporarily unavailable');
            },
            async close() {
              closed = true;
            }
          };
        }
      `)
    }`;
    const contributionModule = `data:text/javascript,${
      encodeURIComponent(`
        export default {
          drivers: [{
            name: 'destination-mysql',
            system: 'destination',
            connectionType: 'mysql',
            requiredRuntimeConfiguration: ['connectionString'],
            factory() {
              throw new Error('unavailable Driver factory must not run');
            }
          }]
        };
      `)
    }`;

    await expect(runActionDeliveryWorker(workerData({
      externalDatabaseSessionModule: databaseSessionModule,
      systemConnections: {
        destination: {
          type: 'mysql',
          connectionString:
            'mysql://bridgekit:secret@destination.example.test/bridgekit',
          tls: {
            enabled: false,
            rejectUnauthorized: true,
          },
          pool: {
            maxConnections: 5,
            acquisitionTimeoutMs: 5000,
            idleTimeoutMs: 30000,
          },
        },
      },
      actionDeliveryDriverModules: [contributionModule],
      mockOutbound: false,
      systemConnectionAvailability: {
        destination: { status: 'connected' },
      },
    }))).resolves.toBe(1);

    const sessionModule = await import(databaseSessionModule) as {
      isClosed(): boolean;
    };
    expect(sessionModule.isClosed()).toBe(true);
    const resultDb = initializeDatabase(testDbPath);
    expect(resultDb.prepare(`
      SELECT status, message
      FROM results
      WHERE transaction_id = ?
    `).get('transaction-1')).toEqual({
      status: 'FAILED',
      message:
        'DELIVERY: System Connection destination is unavailable: ' +
        'destination database is temporarily unavailable',
    });
    resultDb.close();
  });

  it('does not open a database socket in Mock Outbound Mode', async () => {
    seedPendingDestinationAction();
    const databaseSessionModule = `data:text/javascript,${
      encodeURIComponent(`
        export async function createDatabaseAdapter() {
          throw new Error('Mock Outbound Mode opened a database socket');
        }
      `)
    }`;
    const contributionModule = `data:text/javascript,${
      encodeURIComponent(`
        export default {
          drivers: [{
            name: 'destination-postgres',
            system: 'destination',
            connectionType: 'postgres',
            requiredRuntimeConfiguration: ['connectionString'],
            factory({ databaseSession, mockOutbound }) {
              if (!mockOutbound || databaseSession !== undefined) {
                throw new Error('expected an adapter-free mock factory context');
              }
              return {
                async deliver() {
                  return {
                    status: 'success',
                    externalId: 'mock-destination-1'
                  };
                }
              };
            }
          }]
        };
      `)
    }`;

    await expect(runActionDeliveryWorker(workerData({
      externalDatabaseSessionModule: databaseSessionModule,
      systemConnections: {
        destination: {
          type: 'postgres',
          connectionString:
            'postgres://bridgekit:secret@destination.example.test/bridgekit',
          tls: {
            enabled: false,
            rejectUnauthorized: true,
          },
          pool: {
            maxConnections: 5,
            acquisitionTimeoutMs: 5000,
            idleTimeoutMs: 30000,
          },
        },
      },
      actionDeliveryDriverModules: [contributionModule],
      mockOutbound: true,
      systemConnectionAvailability: {
        destination: { status: 'connected' },
      },
    }))).resolves.toBe(1);

    const resultDb = initializeDatabase(testDbPath);
    expect(resultDb.prepare(`
      SELECT delivery_external_id, status
      FROM actions
      WHERE transaction_id = ?
    `).get('transaction-1')).toEqual({
      delivery_external_id: 'mock-destination-1',
      status: 'SUCCESS',
    });
    resultDb.close();
  });

  it('accepts remote database System Connections and TLS policy in worker data', async () => {
    initializeDatabase(testDbPath).close();
    const contributionModule = `data:text/javascript,${
      encodeURIComponent(`
        export default {
          drivers: [{
            name: 'warehouse-mariadb',
            system: 'warehouse',
            connectionType: 'mariadb',
            requiredRuntimeConfiguration: ['connectionString'],
            factory(context) {
              if (context.connection.type !== 'mariadb') {
                throw new Error('expected a MariaDB connection');
              }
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

    await expect(runActionDeliveryWorker(workerData({
      systemConnections: {
        warehouse: {
          type: 'mariadb',
          connectionString:
            'mariadb://bridgekit:secret@warehouse.example.test/bridgekit',
          tls: {
            enabled: true,
            rejectUnauthorized: true,
            serverName: 'warehouse.example.test',
          },
          pool: {
            maxConnections: 4,
            acquisitionTimeoutMs: 4000,
            idleTimeoutMs: 20000,
          },
        },
      },
      actionDeliveryDriverModules: [contributionModule],
      systemConnectionAvailability: {
        warehouse: { status: 'connected' },
      },
    }))).resolves.toBe(0);
  });

  it('delivers a domain-neutral Action through an explicit Driver contribution', async () => {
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
                  return {
                    status: 'success',
                    externalId: 'fulfillment-order-1',
                    transportMetadata: {
                      httpStatus: 202,
                      body: { id: 'fulfillment-order-1' }
                    }
                  };
                }
              };
            }
          }]
        };
      `)
    }`;
    const db = initializeDatabase(testDbPath);
    const logger = new TARLogger();
    logger.logTrigger(db, 'order-1', 'orders', 'placed', 'order-event-1', {});
    logger.logAction(
      db,
      'order-1',
      0,
      'fulfillment',
      { orderId: 'order-123' },
      operation,
    );
    logger.updateTriggerStatus(db, 'order-1', 'processed');
    db.close();

    await expect(runActionDeliveryWorker(workerData({
      systemConnections: {
        fulfillment: {
          type: 'api',
          apiUrl: 'https://fulfillment.example.test/api',
          apiToken: 'fulfillment-token',
        },
      },
      actionDeliveryDriverModules: [contributionModule],
      mockOutbound: false,
      actionDeliveryMaxAttempts: 4,
      systemConnectionAvailability: {
        fulfillment: { status: 'connected' },
      },
      operationContracts: [{
        operation,
        processOutputSchema: operationSchema,
        driverInputSchema: operationSchema,
      }],
    }))).resolves.toBe(1);

    const resultDb = initializeDatabase(testDbPath);
    expect(resultDb.prepare(`
      SELECT status, delivery_external_id
      FROM actions
      WHERE transaction_id = ?
    `).get('order-1')).toEqual({
      status: 'SUCCESS',
      delivery_external_id: 'fulfillment-order-1',
    });
    expect(resultDb.prepare(`
      SELECT status, http_status
      FROM results
      WHERE transaction_id = ?
    `).get('order-1')).toEqual({
      status: 'SUCCESS',
      http_status: 202,
    });
    resultDb.close();
  });

  it('rejects missing Driver contribution data before claiming an Action', async () => {
    seedPendingDestinationAction();

    await expect(runActionDeliveryWorker({
      dbPath: testDbPath,
      driver: 'sqlite',
      systemConnections: {
        destination: {
          type: 'api',
          apiUrl: 'https://destination.example.test/api',
          apiToken: 'destination-token',
        },
      },
      // @ts-expect-error Exercise validation of incomplete worker data.
      actionDeliveryDriverModules: undefined,
      hostContributionModules: [],
      mockOutbound: true,
      actionDeliveryMaxAttempts: 3,
      stuckThresholdSeconds: 300,
      systemConnectionAvailability: {
        destination: { status: 'connected' },
      },
      mappingSystemIds: {},
      operationContracts:
        createFixtureActionOperationRegistry().serialize(),
    })).rejects.toThrow();

    expectDestinationActionUnclaimed();
  });

  it('reconstructs contributed Drivers and delivers a durable custom Action', async () => {
    const db = initializeDatabase(testDbPath);
    const logger = new TARLogger();
    logger.logTrigger(db, 'transaction-1', 'origin', 'created', 'source-1', {});
    logger.logAction(
      db,
      'transaction-1',
      0,
      'destination',
      { memberId: 'member-42' },
      'host.provisionMember',
    );
    logger.updateTriggerStatus(db, 'transaction-1', 'processed');
    db.close();

    const operationRegistry = createFixtureActionOperationRegistry();
    for (const operation of hostContribution.operations ?? []) {
      operationRegistry.register(operation);
    }
    const contributionModule = new URL(
      '../support/host-process-contribution.ts',
      import.meta.url,
    ).href;

    expect(await runActionDeliveryWorker(workerData({
      systemConnections: {
        destination: {
          type: 'api',
          apiUrl: 'https://destination.example.test/api',
          apiToken: 'destination-token',
        },
      },
      actionDeliveryDriverModules: [contributionModule],
      mockOutbound: false,
      systemConnectionAvailability: {
        destination: { status: 'connected' },
      },
      operationContracts: operationRegistry.serialize(),
    }))).toBe(1);

    const resultDb = initializeDatabase(testDbPath);
    expect(resultDb.prepare(`
      SELECT status, http_status, message
      FROM results
      WHERE transaction_id = ?
    `).get('transaction-1')).toEqual({
      status: 'SUCCESS',
      http_status: 201,
      message: null,
    });
    expect(resultDb.prepare(`
      SELECT delivery_external_id
      FROM actions
      WHERE transaction_id = ?
    `).get('transaction-1')).toEqual({
      delivery_external_id: 'host-member-1',
    });
    resultDb.close();
  });

  it('delivers durable Actions independently of Trigger Processing', async () => {
    const db = initializeDatabase(testDbPath);
    const logger = new TARLogger();
    logger.logTrigger(db, 'transaction-1', 'origin', 'created', 'source-1', {});
    logger.logAction(
      db,
      'transaction-1',
      0,
      'destination',
      {
        recordKey: 'profile-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      'destination.createProfile',
    );
    logger.updateTriggerStatus(db, 'transaction-1', 'processed');
    db.close();

    expect(await runActionDeliveryWorker(workerData({
      systemConnections: {
        destination: {
          type: 'api',
          apiUrl: 'https://destination.example.test/api',
          apiToken: 'secret',
        },
      },
      systemConnectionAvailability: {
        destination: { status: 'connected' },
      },
    }))).toBe(1);

    const resultDb = initializeDatabase(testDbPath);
    expect(resultDb.prepare(`
      SELECT status, delivery_attempts
      FROM actions
      WHERE transaction_id = ?
    `).get('transaction-1')).toEqual({
      status: 'SUCCESS',
      delivery_attempts: 1,
    });
    expect(resultDb.prepare(`
      SELECT status
      FROM triggers
      WHERE id = ?
    `).get('transaction-1')).toEqual({ status: 'processed' });
    resultDb.close();
  });

  it('records one durable attempt without hiding a retryable write retry', async () => {
    const db = initializeDatabase(testDbPath);
    const logger = new TARLogger();
    logger.logTrigger(db, 'transaction-1', 'origin', 'created', 'source-1', {});
    logger.logAction(
      db,
      'transaction-1',
      0,
      'destination',
      {
        recordKey: 'profile-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      'destination.createProfile',
    );
    logger.updateTriggerStatus(db, 'transaction-1', 'processed');
    db.close();
    const fetchRequest = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('temporarily unavailable', {
        status: 503,
        headers: { 'Retry-After': '60' },
      }),
    );

    expect(await runActionDeliveryWorker(workerData({
      systemConnections: {
        destination: {
          type: 'api',
          apiUrl: 'https://destination.example.test/api',
          apiToken: 'secret',
        },
      },
      mockOutbound: false,
      systemConnectionAvailability: {
        destination: { status: 'connected' },
      },
    }))).toBe(1);

    expect(fetchRequest).toHaveBeenCalledOnce();
    const resultDb = initializeDatabase(testDbPath);
    expect(resultDb.prepare(`
      SELECT status, delivery_attempts
      FROM actions
      WHERE transaction_id = ?
    `).get('transaction-1')).toEqual({
      status: 'PENDING',
      delivery_attempts: 1,
    });
    expect(resultDb.prepare(`
      SELECT ada.attempt_number, ada.status, ada.http_status
      FROM action_delivery_attempts ada
      JOIN actions a ON a.id = ada.action_id
      WHERE a.transaction_id = ?
    `).get('transaction-1')).toEqual({
      attempt_number: 1,
      status: 'RETRY_PENDING',
      http_status: 503,
    });
    resultDb.close();
  });

  it('constructs OAuth drivers without credentials in worker data', async () => {
    const db = initializeDatabase(testDbPath);
    const logger = new TARLogger();
    logger.logTrigger(db, 'transaction-1', 'origin', 'created', 'source-1', {});
    logger.logAction(
      db,
      'transaction-1',
      0,
      'destination',
      {
        recordKey: 'profile-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      'destination.createProfile',
    );
    logger.updateTriggerStatus(db, 'transaction-1', 'processed');
    db.close();
    const fetchRequest = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 'destination-1' }), { status: 201 }),
    );
    const oauthDriverModule = new URL(
      '../support/fixture-oauth-driver.ts',
      import.meta.url,
    ).href;

    expect(await runActionDeliveryWorker(workerData({
      systemConnections: {
        destination: {
          type: 'api',
          apiUrl: 'https://destination.example.test/api',
          apiToken: 'destination-token',
        },
      },
      actionDeliveryDriverModules: [oauthDriverModule],
      mockOutbound: false,
      systemConnectionAvailability: {
        destination: { status: 'connected' },
      },
    }))).toBe(1);

    expect(fetchRequest).toHaveBeenCalledOnce();
    expect(fetchRequest).toHaveBeenCalledWith(
      'https://destination.example.test/api/profiles',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer worker-access-token',
        }),
      }),
    );
  });

  it('records a FAILED TAR state before rethrowing worker errors', async () => {
    initializeDatabase(testDbPath).close();
    vi.spyOn(TARLogger.prototype, 'listPendingActions')
      .mockImplementation(() => {
        throw new Error('delivery worker dependency unavailable');
      });

    await expect(runActionDeliveryWorker(workerData()))
      .rejects.toThrow('delivery worker dependency unavailable');

    const resultDb = initializeDatabase(testDbPath);
    const result = resultDb.prepare(`
      SELECT r.status, r.message
      FROM results r
      JOIN triggers t ON t.id = r.transaction_id
      WHERE t.event_type = 'action-delivery-worker-failed'
    `).get() as { status: string; message: string };
    resultDb.close();

    expect(result).toEqual({
      status: 'FAILED',
      message: 'ACTION-DELIVERY_WORKER: FAILED',
    });
  });

  it('rejects malformed Driver contribution data before claiming an Action', async () => {
    seedPendingDestinationAction();
    const malformedContributionModule = `data:text/javascript,${
      encodeURIComponent(`
        export default {
          drivers: [{
            name: 'malformed-destination',
            system: 'destination',
            connectionType: 'api',
            requiredRuntimeConfiguration: [],
            factory: 'not-a-function'
          }]
        };
      `)
    }`;

    await expect(runActionDeliveryWorker(workerData({
      systemConnections: {
        destination: {
          type: 'api',
          apiUrl: 'https://destination.example.test/api',
          apiToken: 'destination-token',
        },
      },
      actionDeliveryDriverModules: [malformedContributionModule],
      systemConnectionAvailability: {
        destination: { status: 'connected' },
      },
    }))).rejects.toThrow('must be a function');

    expectDestinationActionUnclaimed();
  });

  it('rejects a Driver contribution with no Drivers before claiming an Action', async () => {
    seedPendingDestinationAction();
    const emptyContributionModule = `data:text/javascript,${
      encodeURIComponent('export default { drivers: [] };')
    }`;

    await expect(runActionDeliveryWorker(workerData({
      systemConnections: {
        destination: {
          type: 'api',
          apiUrl: 'https://destination.example.test/api',
          apiToken: 'destination-token',
        },
      },
      actionDeliveryDriverModules: [emptyContributionModule],
      systemConnectionAvailability: {
        destination: { status: 'connected' },
      },
    }))).rejects.toThrow('must declare at least one Driver');

    expectDestinationActionUnclaimed();
  });

  it('rejects missing worker configuration without opening persistence', async () => {
    await expect(runActionDeliveryWorker()).rejects.toThrow(
      'Action Delivery worker configuration is required',
    );

    expect(fs.existsSync(testDbPath)).toBe(false);
  });

  it('records an explicit failure for an unsupported configured capability', async () => {
    const db = initializeDatabase(testDbPath);
    const logger = new TARLogger();
    logger.logTrigger(db, 'transaction-1', 'origin', 'created', 'source-1', {});
    logger.logAction(
      db,
      'transaction-1',
      0,
      'booking',
      {
        recordKey: 'profile-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      'destination.createProfile',
    );
    logger.updateTriggerStatus(db, 'transaction-1', 'processed');
    db.close();

    expect(await runActionDeliveryWorker(workerData({
      systemConnections: {
        booking: {
          type: 'api',
          apiUrl: 'https://booking.example.test/api',
          apiToken: 'secret',
        },
      },
      mockOutbound: false,
      systemConnectionAvailability: {
        booking: { status: 'connected' },
      },
    }))).toBe(1);

    const resultDb = initializeDatabase(testDbPath);
    expect(resultDb.prepare(`
      SELECT status, message
      FROM action_delivery_attempts
      WHERE action_id = (
        SELECT id FROM actions WHERE transaction_id = ?
      )
    `).get('transaction-1')).toEqual({
      status: 'FAILED',
      message: expect.stringContaining(
        'No Action Delivery Driver registered for booking/api',
      ),
    });
    resultDb.close();
  });
});

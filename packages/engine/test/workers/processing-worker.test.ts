// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'node:os';
import path from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import {
  initializeDatabase as initializeDatabaseWithContribution,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import { runProcessingWorker } from '../../src/workers/processing-worker.js';
import {
  SqliteTarRepository,
} from '../../src/persistence/sqlite-tar-repository.js';
import { createContractRegistry } from '../../src/contracts/contract-registry.js';
import {
  createFixtureActionOperationRegistry,
  fixtureRegistryConfiguration,
  getFixtureRegistry,
} from '../support/fixture-contracts.js';
import {
  fixtureEntityPersistence,
} from '../support/fixture-persistence.js';
import {
  createOwnedResourceTracker,
} from '../support/owned-resource-tracker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let testDirectory: string;
let testDbPath: string;
const ownedDatabases = createOwnedResourceTracker();
const systemContributionModule = path.join(
  __dirname,
  '../support/fixture-contribution.ts',
);

function initializeDatabase(
  ...parameters: Parameters<typeof initializeDatabaseWithContribution>
): DatabaseConnection {
  const database = initializeDatabaseWithContribution(...parameters);
  ownedDatabases.own(database);
  return database;
}

beforeEach(() => {
  testDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'bridgekit-processing-worker-'),
  );
  testDbPath = path.join(testDirectory, 'processing-worker.db');
});

afterEach(async () => {
  vi.restoreAllMocks();
  try {
    await ownedDatabases.closeAll();
  } finally {
    fs.rmSync(testDirectory, { recursive: true, force: true });
  }
});

describe('runProcessingWorker', () => {
  it('awaits asynchronous entity materialization contributions', async () => {
    const contributionModule = `data:text/javascript,${
      encodeURIComponent(`
        let markMaterializationEntered;
        let releaseMaterialization;
        const materializationEntered = new Promise((resolve) => {
          markMaterializationEntered = resolve;
        });
        const materializationReleased = new Promise((resolve) => {
          releaseMaterialization = resolve;
        });
        export function waitUntilMaterializationEntered() {
          return materializationEntered;
        }
        export function completeMaterialization() {
          releaseMaterialization();
        }
        export default {
          processes: [{
            name: 'materialize-profile',
            sourceSystem: 'origin',
            event: 'record-created',
            targetSystem: 'destination',
            process: {
              prepare(trigger) {
                return trigger.payload;
              },
              transform(_trigger, prepared) {
                return {
                  operation: 'destination.createProfile',
                  payload: {
                    recordKey: prepared.recordKey,
                    firstName: prepared.firstName,
                    lastName: prepared.lastName,
                    email: prepared.email
                  },
                  mappingIntent: {
                    entityId: 'entity-profile',
                    targetSystem: 'destination',
                    sourceSystem: 'origin',
                    sourceExternalId: String(prepared.id)
                  },
                  materializationIntent: {
                    entityId: 'entity-profile',
                    sourceSystem: 'origin',
                    sourceExternalId: String(prepared.id)
                  }
                };
              }
            }
          }],
          materializers: [{
            name: 'OrderMaterializer',
            entity: 'Profile',
            entityId: 'entity-profile',
            async materialize() {
              markMaterializationEntered();
              await materializationReleased;
              return { internalId: 'profile-canonical-1' };
            }
          }]
        };
      `)
    }`;
    const operationSchema = z.toJSONSchema(z.object({
      operation: z.literal('destination.createProfile'),
      payload: z.object({
        recordKey: z.string().min(1),
        firstName: z.string().min(1),
        lastName: z.string().min(1),
        email: z.email(),
      }),
    }).passthrough());
    const db = initializeDatabase(testDbPath);
    db.exec(`
      INSERT INTO systems (id, name, type)
      VALUES
        ('origin', 'origin', 'fixture'),
        ('destination', 'destination', 'fixture');
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('entity-profile', 'Profile', '{}');
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload,
        idempotency_key
      ) VALUES (
        'profile-1', 'origin', 'record-created', 'profile-event-1',
        '{"id":123,"recordKey":"profile-123","firstName":"Avery","lastName":"Stone","email":"avery@example.test"}',
        'profile-1#trigger'
      );
    `);
    db.close();

    const contribution = await import(contributionModule) as {
      waitUntilMaterializationEntered(): Promise<void>;
      completeMaterialization(): void;
    };
    const processing = runProcessingWorker({
      dbPath: testDbPath,
      driver: 'sqlite',
      processingIntervalSeconds: 10,
      operationContracts: [{
        operation: 'destination.createProfile',
        processOutputSchema: operationSchema,
        driverInputSchema: operationSchema,
      }],
      processReactionModules: [contributionModule],
      triggerProcessingMaxAttempts: 3,
      stuckThresholdSeconds: 300,
      registryConfiguration: fixtureRegistryConfiguration,
      mappingSystemIds: {},
    });
    await contribution.waitUntilMaterializationEntered();
    contribution.completeMaterialization();
    await expect(processing).resolves.toBe(1);

    const resultDb = initializeDatabase(testDbPath);
    expect(resultDb.prepare(`
      SELECT internal_id, external_id
      FROM mappings
      WHERE entity_id = 'entity-profile'
        AND system_id = 'origin'
    `).get()).toEqual({
      internal_id: 'profile-canonical-1',
      external_id: '123',
    });
    resultDb.close();
  });

  it('creates an Action from explicit domain-neutral contribution data', async () => {
    const registryConfiguration = {
      systems: [
        {
          name: 'orders',
          label: 'Orders',
          role: 'source',
          enabled: true,
        },
        {
          name: 'fulfillment',
          label: 'Fulfillment',
          role: 'destination',
          enabled: true,
        },
      ],
      canonicalEntities: [],
      contracts: [],
      transforms: [],
    } as const;
    const contributionModule = `data:text/javascript,${
      encodeURIComponent(`
        export default {
          systems: ${JSON.stringify(registryConfiguration.systems)},
          processes: [{
            name: 'fulfill-order',
            sourceSystem: 'orders',
            event: 'placed',
            targetSystem: 'fulfillment',
            process: {
              prepare(trigger) {
                return trigger.payload;
              },
              transform(_trigger, prepared) {
                return {
                  operation: 'fulfillment.createOrder',
                  payload: { orderId: prepared.orderId }
                };
              }
            }
          }]
        };
      `)
    }`;
    const operationSchema = z.toJSONSchema(z.object({
      operation: z.literal('fulfillment.createOrder'),
      payload: z.object({ orderId: z.string().min(1) }),
    }));
    const db = initializeDatabase(
      testDbPath,
      createContractRegistry(registryConfiguration),
    );
    db.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, idempotency_key
      ) VALUES (
        'order-1', 'orders', 'placed', 'order-event-1', ?, 'order-1#trigger'
      )
    `).run(JSON.stringify({ orderId: 'order-123' }));
    db.close();

    await expect(runProcessingWorker({
      dbPath: testDbPath,
      driver: 'sqlite',
      processingIntervalSeconds: 10,
      operationContracts: [{
        operation: 'fulfillment.createOrder',
        processOutputSchema: operationSchema,
        driverInputSchema: operationSchema,
      }],
      processReactionModules: [contributionModule],
      triggerProcessingMaxAttempts: 3,
      stuckThresholdSeconds: 300,
      registryConfiguration: {
        systems: [],
        canonicalEntities: [],
        contracts: [],
        transforms: [],
      },
      mappingSystemIds: {},
    })).resolves.toBe(1);

    const resultDb = initializeDatabase(
      testDbPath,
      createContractRegistry(registryConfiguration),
    );
    const action = resultDb.prepare(`
      SELECT target_system, operation, transformed_payload
      FROM actions
      WHERE transaction_id = 'order-1'
    `).get() as {
      target_system: string;
      operation: string;
      transformed_payload: string;
    };
    resultDb.close();

    expect(action.target_system).toBe('fulfillment');
    expect(action.operation).toBe('fulfillment.createOrder');
    expect(JSON.parse(action.transformed_payload)).toEqual({
      orderId: 'order-123',
    });
  });

  it('processes a production Origin trigger into a durable Action without delivery', async () => {
    const db = initializeDatabase(
      testDbPath,
      getFixtureRegistry(),
      fixtureEntityPersistence,
    );
    db.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, idempotency_key
      ) VALUES (
        'transaction-1', 'origin', 'record-created', 'event-1', ?, 'transaction-1#trigger'
      )
    `).run(JSON.stringify({
      specversion: '1.0',
      data: {
        id: 1,
        recordKey: 'profile-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
    }));
    db.close();

    const processed = await runProcessingWorker({
      dbPath: testDbPath,
      driver: 'sqlite',
      processingIntervalSeconds: 10,
      operationContracts:
        createFixtureActionOperationRegistry().serialize(),
      processReactionModules: [systemContributionModule],
      triggerProcessingMaxAttempts: 3,
      stuckThresholdSeconds: 300,
      registryConfiguration: {
        systems: [],
        canonicalEntities: [],
        contracts: [],
        transforms: [],
      },
      mappingSystemIds: {},
    });

    const resultDb = initializeDatabase(
      testDbPath,
      getFixtureRegistry(),
      fixtureEntityPersistence,
    );
    const trigger = resultDb
      .prepare('SELECT status FROM triggers WHERE id = ?')
      .get('transaction-1') as { status: string };
    const action = resultDb.prepare(`
      SELECT status, operation, transformed_payload
      FROM actions
      WHERE transaction_id = 'transaction-1'
    `).get() as {
      status: string;
      operation: string;
      transformed_payload: string;
    };
    resultDb.close();

    expect(processed).toBe(1);
    expect(trigger.status).toBe('processed');
    expect(action).toMatchObject({
      status: 'PENDING',
      operation: 'destination.createProfile',
    });
    expect(JSON.parse(action.transformed_payload)).toMatchObject({
      recordKey: 'profile-1',
    });
  });

  it('records a FAILED TAR state before rethrowing worker errors', async () => {
    initializeDatabase(
      testDbPath,
      getFixtureRegistry(),
      fixtureEntityPersistence,
    ).close();
    vi.spyOn(SqliteTarRepository.prototype, 'listPendingTriggers')
      .mockImplementation(() => {
        throw new Error('worker dependency unavailable');
      });

    await expect(runProcessingWorker({
      dbPath: testDbPath,
      driver: 'sqlite',
      processingIntervalSeconds: 10,
      operationContracts:
        createFixtureActionOperationRegistry().serialize(),
      processReactionModules: [systemContributionModule],
      triggerProcessingMaxAttempts: 3,
      stuckThresholdSeconds: 300,
      registryConfiguration: {
        systems: [],
        canonicalEntities: [],
        contracts: [],
        transforms: [],
      },
      mappingSystemIds: {},
    })).rejects.toThrow('worker dependency unavailable');

    const resultDb = initializeDatabase(
      testDbPath,
      getFixtureRegistry(),
      fixtureEntityPersistence,
    );
    const result = resultDb.prepare(`
      SELECT r.status, r.message
      FROM results r
      JOIN triggers t ON t.id = r.transaction_id
      WHERE t.event_type = 'processing-worker-failed'
    `).get() as { status: string; message: string };
    resultDb.close();

    expect(result).toEqual({
      status: 'FAILED',
      message: 'PROCESSING_WORKER: FAILED',
    });
  });

  it('rejects missing worker configuration before opening persistence', async () => {
    await expect(runProcessingWorker()).rejects.toThrow(
      'Processing worker configuration is required',
    );

    expect(fs.existsSync(testDbPath)).toBe(false);
  });
});

// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import { initializeDatabase } from '../../src/persistence/database.js';
import { runProcessingWorker } from '../../src/workers/processing-worker.js';
import { TARLogger } from '../../src/webhooks/tar-logger.js';
import { createContractRegistry } from '../../src/contracts/contract-registry.js';
import {
  createPersonEmployeeActionOperationRegistry,
  getPersonEmployeeRegistry,
} from '../../../../apps/hr-learning/src/systems/contracts/person-employee.registry.js';
import {
  personEmployeeEntityPersistence,
} from '../../../../apps/hr-learning/src/systems/app/entity-persistence.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testDbPath = path.join(
  __dirname,
  '../../../../.test-data/processing-worker.db',
);
const systemContributionModule = path.join(
  __dirname,
  '../../../../apps/hr-learning/src/systems/contribution.ts',
);

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(testDbPath, { force: true });
});

describe('runProcessingWorker', () => {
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

  it('processes a production HR trigger into a durable Action without delivery', async () => {
    const db = initializeDatabase(
      testDbPath,
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    db.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, idempotency_key
      ) VALUES (
        'transaction-1', 'hr', 'new-employee-joins', 'event-1', ?, 'transaction-1#trigger'
      )
    `).run(JSON.stringify({
      specversion: '1.0',
      data: {
        id: 1,
        employeeId: 'employee-1',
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
        createPersonEmployeeActionOperationRegistry().serialize(),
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
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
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
      operation: 'learning.createEmployee',
    });
    expect(JSON.parse(action.transformed_payload)).toMatchObject({
      employeeId: 'employee-1',
    });
  });

  it('records a FAILED TAR state before rethrowing worker errors', async () => {
    initializeDatabase(
      testDbPath,
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    ).close();
    vi.spyOn(TARLogger.prototype, 'listPendingTriggers')
      .mockImplementation(() => {
        throw new Error('worker dependency unavailable');
      });

    await expect(runProcessingWorker({
      dbPath: testDbPath,
      driver: 'sqlite',
      processingIntervalSeconds: 10,
      operationContracts:
        createPersonEmployeeActionOperationRegistry().serialize(),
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
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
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

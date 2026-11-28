// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { initializeDatabase } from '../db/database.js';
import { TARLogger } from '../webhooks/tar-logger.js';
import { runActionDeliveryWorker } from './action-delivery-worker.js';
import {
  createPersonEmployeeActionOperationRegistry,
} from '../systems/contracts/person-employee.registry.js';
import hostContribution from '../__tests__/fixtures/host-process-contribution.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testDbPath = path.join(
  __dirname,
  '../../.test-data/action-delivery-worker.db',
);
const mockLearningDbPath = path.join(
  __dirname,
  '../../.test-data/mock-learning.db',
);
const compatibilityActionDeliveryDriverModule = new URL(
  '../systems/action-delivery-drivers.ts',
  import.meta.url,
).href;

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(mockLearningDbPath, { force: true });
});

describe('runActionDeliveryWorker', () => {
  it('reconstructs contributed Drivers and delivers a durable custom Action', async () => {
    const db = initializeDatabase(testDbPath);
    const logger = new TARLogger();
    logger.logTrigger(db, 'transaction-1', 'hr', 'created', 'source-1', {});
    logger.logAction(
      db,
      'transaction-1',
      0,
      'learning',
      { memberId: 'member-42' },
      'host.provisionMember',
    );
    logger.updateTriggerStatus(db, 'transaction-1', 'processed');
    db.close();

    const operationRegistry = createPersonEmployeeActionOperationRegistry();
    for (const operation of hostContribution.operations) {
      operationRegistry.register(operation);
    }
    const contributionModule = new URL(
      '../__tests__/fixtures/host-process-contribution.ts',
      import.meta.url,
    ).href;

    expect(await runActionDeliveryWorker({
      dbPath: testDbPath,
      systemConnections: {
        learning: {
          type: 'api',
          apiUrl: 'https://learning.example.test/api',
          apiToken: 'learning-token',
        },
      },
      actionDeliveryDriverModules: [contributionModule],
      mockOutbound: false,
      operationContracts: operationRegistry.serialize(),
    })).toBe(1);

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
    logger.logTrigger(db, 'transaction-1', 'hr', 'created', 'source-1', {});
    logger.logAction(
      db,
      'transaction-1',
      0,
      'learning',
      {
        employeeId: 'employee-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      'createEmployee',
    );
    logger.updateTriggerStatus(db, 'transaction-1', 'processed');
    db.close();

    expect(await runActionDeliveryWorker({
      dbPath: testDbPath,
      systemConnections: {
        learning: {
          type: 'api',
          apiUrl: 'https://learning.example.test/api',
          apiToken: 'secret',
        },
      },
      actionDeliveryDriverModules: [
        compatibilityActionDeliveryDriverModule,
      ],
      mockOutbound: true,
      operationContracts:
        createPersonEmployeeActionOperationRegistry().serialize(),
    })).toBe(1);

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

  it('mock delivers a configured SQLite Action without opening its file', async () => {
    const db = initializeDatabase(testDbPath);
    const logger = new TARLogger();
    logger.logTrigger(db, 'transaction-1', 'hr', 'created', 'source-1', {});
    logger.logAction(
      db,
      'transaction-1',
      0,
      'learning',
      {
        employeeId: 'employee-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      'createEmployee',
    );
    logger.updateTriggerStatus(db, 'transaction-1', 'processed');
    db.close();

    expect(await runActionDeliveryWorker({
      dbPath: testDbPath,
      systemConnections: {
        learning: {
          type: 'sqlite',
          connectionString: mockLearningDbPath,
        },
      },
      actionDeliveryDriverModules: [
        compatibilityActionDeliveryDriverModule,
      ],
      mockOutbound: true,
      operationContracts:
        createPersonEmployeeActionOperationRegistry().serialize(),
    })).toBe(1);

    expect(fs.existsSync(mockLearningDbPath)).toBe(false);
    const resultDb = initializeDatabase(testDbPath);
    expect(resultDb.prepare(`
      SELECT status, delivery_attempts
      FROM actions
      WHERE transaction_id = ?
    `).get('transaction-1')).toEqual({
      status: 'SUCCESS',
      delivery_attempts: 1,
    });
    resultDb.close();
  });

  it('records one durable attempt without hiding a retryable write retry', async () => {
    const db = initializeDatabase(testDbPath);
    const logger = new TARLogger();
    logger.logTrigger(db, 'transaction-1', 'hr', 'created', 'source-1', {});
    logger.logAction(
      db,
      'transaction-1',
      0,
      'learning',
      {
        employeeId: 'employee-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      'createEmployee',
    );
    logger.updateTriggerStatus(db, 'transaction-1', 'processed');
    db.close();
    const fetchRequest = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('temporarily unavailable', {
        status: 503,
        headers: { 'Retry-After': '60' },
      }),
    );

    expect(await runActionDeliveryWorker({
      dbPath: testDbPath,
      systemConnections: {
        learning: {
          type: 'api',
          apiUrl: 'https://learning.example.test/api',
          apiToken: 'secret',
        },
      },
      actionDeliveryDriverModules: [
        compatibilityActionDeliveryDriverModule,
      ],
      mockOutbound: false,
      operationContracts:
        createPersonEmployeeActionOperationRegistry().serialize(),
    })).toBe(1);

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
    logger.logTrigger(db, 'transaction-1', 'hr', 'created', 'source-1', {});
    logger.logAction(
      db,
      'transaction-1',
      0,
      'learning',
      {
        employeeId: 'employee-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      'createEmployee',
    );
    logger.updateTriggerStatus(db, 'transaction-1', 'processed');
    db.close();
    const fetchRequest = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 'learning-1' }), { status: 201 }),
    );
    const oauthDriverModule = new URL(
      '../__tests__/fixtures/oauth-learning-driver.ts',
      import.meta.url,
    ).href;

    expect(await runActionDeliveryWorker({
      dbPath: testDbPath,
      systemConnections: {
        learning: {
          type: 'api',
          apiUrl: 'https://learning.example.test/api',
        },
      },
      actionDeliveryDriverModules: [oauthDriverModule],
      mockOutbound: false,
      operationContracts:
        createPersonEmployeeActionOperationRegistry().serialize(),
    })).toBe(1);

    expect(fetchRequest).toHaveBeenCalledOnce();
    expect(fetchRequest).toHaveBeenCalledWith(
      'https://learning.example.test/api/employees',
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

    await expect(runActionDeliveryWorker({
      dbPath: testDbPath,
      operationContracts:
        createPersonEmployeeActionOperationRegistry().serialize(),
    })).rejects.toThrow('delivery worker dependency unavailable');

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

  it('records an explicit failure for an unsupported configured capability', async () => {
    const db = initializeDatabase(testDbPath);
    const logger = new TARLogger();
    logger.logTrigger(db, 'transaction-1', 'hr', 'created', 'source-1', {});
    logger.logAction(
      db,
      'transaction-1',
      0,
      'booking',
      {
        employeeId: 'employee-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      'createEmployee',
    );
    logger.updateTriggerStatus(db, 'transaction-1', 'processed');
    db.close();

    expect(await runActionDeliveryWorker({
      dbPath: testDbPath,
      systemConnections: {
        booking: {
          type: 'api',
          apiUrl: 'https://booking.example.test/api',
          apiToken: 'secret',
        },
      },
      mockOutbound: false,
      operationContracts:
        createPersonEmployeeActionOperationRegistry().serialize(),
    })).toBe(1);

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

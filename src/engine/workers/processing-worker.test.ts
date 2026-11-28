// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { initializeDatabase } from '../persistence/database.js';
import { runProcessingWorker } from './processing-worker.js';
import { TARLogger } from '../webhooks/tar-logger.js';
import {
  createPersonEmployeeActionOperationRegistry,
  getPersonEmployeeRegistry,
} from '../../systems/contracts/person-employee.registry.js';
import {
  personEmployeeEntityPersistence,
} from '../../systems/app/entity-persistence.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testDbPath = path.join(
  __dirname,
  '../../../.test-data/processing-worker.db',
);
const entityPersistenceModule = path.join(
  __dirname,
  '../../systems/app/entity-persistence.ts',
);
const systemContributionModule = path.join(
  __dirname,
  '../../systems/contribution.ts',
);

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(testDbPath, { force: true });
});

describe('runProcessingWorker', () => {
  it('processes a production HR trigger into a durable Action without delivery', async () => {
    const db = initializeDatabase(
      testDbPath,
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    db.prepare(`
      INSERT INTO systems (id, name, type) VALUES ('learning', 'Learning', 'mysql')
    `).run();
    db.prepare(`
      INSERT INTO entities (id, name, zod_schema) VALUES ('entity-employee', 'Employee', '{}')
    `).run();
    db.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, idempotency_key
      ) VALUES (
        'transaction-1', 'hr', 'new-employee-joins', 'event-1', ?, 'transaction-1#trigger'
      )
    `).run(JSON.stringify({
      specversion: '1.0',
      data: {
        employeeId: 'employee-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
    }));
    db.close();

    const processed = await runProcessingWorker({
      dbPath: testDbPath,
      operationContracts:
        createPersonEmployeeActionOperationRegistry().serialize(),
      entityPersistenceModules: [entityPersistenceModule],
      processReactionModules: [systemContributionModule],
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
      operation: 'createEmployee',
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
      operationContracts:
        createPersonEmployeeActionOperationRegistry().serialize(),
      processReactionModules: [systemContributionModule],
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
});

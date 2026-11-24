/**
 * Trigger Processor Tests
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import Database from 'better-sqlite3';
import { registerAdapter, type WebhookAdapter } from '../adapters/registry.js';
import { InMemoryLearningClient } from '../targets/learning-client.js';
import { initializeDatabase } from '../db/database.js';
import {
  AppDatabaseClient,
  AppClientError,
  MockAppClient,
  type AppClient,
} from './app-client.js';
import { TriggerProcessor, DeliveryError, type DeliveryFn, type DeliveryRequest } from './trigger-processor.js';

let systemSequence = 0;
function uniqueSystem(): string {
  systemSequence += 1;
  return `processor-test-${systemSequence}`;
}

function makeAdapter(
  targetSystem: string,
  mappingIntent?: { entityId: string; internalId: string; externalId: string },
): WebhookAdapter {
  return {
    name: `${targetSystem}-adapter`,
    targetSystem,
    async prepare(trigger) {
      return trigger.payload;
    },
    transform(_trigger, prepared) {
      return {
        payload: { prepared },
        mappingIntent: mappingIntent && { ...mappingIntent, targetSystem },
      };
    },
  };
}

describe('TriggerProcessor', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(`
      CREATE TABLE triggers (
        id TEXT PRIMARY KEY,
        source_system TEXT NOT NULL,
        event_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        raw_payload JSON NOT NULL,
        status TEXT DEFAULT 'pending',
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        processing_started_at TIMESTAMP
      );
      CREATE TABLE actions (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL,
        action_index INTEGER NOT NULL,
        target_system TEXT NOT NULL,
        transformed_payload JSON,
        status TEXT DEFAULT 'pending',
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(transaction_id, action_index)
      );
      CREATE TABLE results (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL,
        action_index INTEGER NOT NULL,
        http_status INTEGER,
        response_payload JSON,
        status TEXT,
        message TEXT,
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(transaction_id, action_index)
      );
    `);
  });

  afterEach(() => {
    db.close();
  });

  function insertTrigger(
    system: string,
    event: string,
    payload: unknown = { id: 'src-1' },
  ): string {
    const id = randomUUID();
    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, idempotency_key)
      VALUES (?, ?, ?, 'src-1', ?, ?)
    `).run(id, system, event, JSON.stringify(payload), `${id}-key`);
    return id;
  }

  function triggerStatus(id: string): string {
    return (db.prepare('SELECT status FROM triggers WHERE id = ?').get(id) as { status: string }).status;
  }

  function results(id: string): { action_index: number; status: string; message: string | null }[] {
    return db.prepare(
      'SELECT action_index, status, message FROM results WHERE transaction_id = ? ORDER BY action_index',
    ).all(id) as { action_index: number; status: string; message: string | null }[];
  }

  function okDelivery(calls: DeliveryRequest[]): DeliveryFn {
    return async (request) => {
      calls.push(request);
      return { httpStatus: 200, body: { ok: true } };
    };
  }

  it('records an Action and SUCCESS Result per matched adapter and marks the Trigger processed', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', makeAdapter('learning'));
    registerAdapter(system, 'created', makeAdapter('payroll'));
    const calls: DeliveryRequest[] = [];
    const id = insertTrigger(system, 'created');

    const processed = await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      deliver: okDelivery(calls),
    }).processPending();

    expect(processed).toBe(1);
    expect(triggerStatus(id)).toBe('processed');
    expect(results(id).map(({ action_index, status }) => ({ action_index, status }))).toEqual([
      { action_index: 0, status: 'SUCCESS' },
      { action_index: 1, status: 'SUCCESS' },
    ]);
    expect(calls.map((call) => call.idempotencyKey)).toEqual([`${id}#0`, `${id}#1`]);
  });

  it('isolates a failing adapter so the other adapters still run', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', makeAdapter('learning'));
    registerAdapter(system, 'created', makeAdapter('payroll'));
    const id = insertTrigger(system, 'created');
    const deliver: DeliveryFn = async (request) => {
      if (request.targetSystem === 'payroll') {
        throw new Error('payroll offline');
      }
      return { httpStatus: 200, body: {} };
    };

    await new TriggerProcessor(db, { appClient: new MockAppClient(), deliver }).processPending();

    expect(triggerStatus(id)).toBe('pending');
    expect(results(id).map(({ status }) => status)).toEqual(['SUCCESS', 'RETRY_PENDING']);
    expect(results(id)[1].message).toBe('DELIVERY: AMBIGUOUS: payroll offline');
  });

  it('isolates a non-serializable adapter payload from unrelated adapters', async () => {
    const system = uniqueSystem();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    registerAdapter(system, 'created', {
      name: 'bad-serialization',
      targetSystem: 'a-invalid',
      async prepare() {
        return {};
      },
      transform() {
        return { payload: circular };
      },
    });
    registerAdapter(system, 'created', makeAdapter('b-learning'));
    const calls: DeliveryRequest[] = [];
    const id = insertTrigger(system, 'created');

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      deliver: okDelivery(calls),
    }).processPending();

    expect(triggerStatus(id)).toBe('processed');
    expect(results(id).map(({ action_index, status }) => ({
      action_index,
      status,
    }))).toEqual([
      { action_index: 0, status: 'FAILED' },
      { action_index: 1, status: 'SUCCESS' },
    ]);
    expect(calls.map((call) => call.targetSystem)).toEqual(['b-learning']);
  });

  it('records a 4xx response as a failed DELIVERY with its HTTP status and creates no mapping', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', makeAdapter('payroll', { entityId: 'e1', internalId: 'i1', externalId: 'x1' }));
    const id = insertTrigger(system, 'created');
    const appClient = new MockAppClient();
    const createMapping = vi.spyOn(appClient, 'createMapping');
    const deliver: DeliveryFn = async () => ({ httpStatus: 422, body: { error: 'invalid' } });

    await new TriggerProcessor(db, { appClient, deliver }).processPending();

    expect(results(id)[0].status).toBe('FAILED');
    expect(results(id)[0].message).toBe('DELIVERY: target responded with HTTP 422');
    expect((db.prepare('SELECT http_status FROM results WHERE transaction_id = ?').get(id) as { http_status: number }).http_status).toBe(422);
    expect(createMapping).not.toHaveBeenCalled();
  });

  it('retries a target 5xx response with the same idempotency key', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', makeAdapter('learning'));
    const id = insertTrigger(system, 'created');
    const calls: DeliveryRequest[] = [];
    const deliver: DeliveryFn = async (request) => {
      calls.push(request);
      return {
        httpStatus: calls.length === 1 ? 503 : 201,
        body: { attempt: calls.length },
      };
    };
    const processor = new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      deliver,
    });

    await processor.processPending();

    expect(triggerStatus(id)).toBe('pending');
    expect(results(id)[0].status).toBe('RETRY_PENDING');

    await processor.processPending();

    expect(triggerStatus(id)).toBe('processed');
    expect(calls.map((call) => call.idempotencyKey)).toEqual([
      `${id}#0`,
      `${id}#0`,
    ]);
  });

  it('records a missing employee update mapping as a terminal APP_CLIENT failure', async () => {
    const id = insertTrigger('hr', 'employee-updated', {
      data: {
        employeeId: 'missing-employee',
        firstName: 'Avery',
      },
    });
    const calls: DeliveryRequest[] = [];

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      deliver: okDelivery(calls),
    }).processPending();

    expect(triggerStatus(id)).toBe('processed');
    expect(results(id)[0]).toEqual({
      action_index: 0,
      status: 'FAILED',
      message: 'APP_CLIENT: AppClient getMapping failed (MAPPING_NOT_FOUND): No Learning mapping exists for employee missing-employee',
    });
    expect(calls).toEqual([]);
  });

  it('records invalid update source data as a terminal TRANSFORMATION failure', async () => {
    const id = insertTrigger('hr', 'employee-updated', {
      data: {
        employeeId: 'employee-42',
      },
    });
    const calls: DeliveryRequest[] = [];

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      deliver: okDelivery(calls),
    }).processPending();

    expect(triggerStatus(id)).toBe('processed');
    expect(results(id)[0]).toMatchObject({
      action_index: 0,
      status: 'FAILED',
      message: expect.stringContaining('TRANSFORMATION:'),
    });
    expect(calls).toEqual([]);
  });

  it('records a missing update manager mapping as a terminal APP_CLIENT failure', async () => {
    const id = insertTrigger('hr', 'employee-updated', {
      data: {
        employeeId: 'employee-42',
        firstName: 'Avery',
        managerId: 'missing-manager',
      },
    });
    const calls: DeliveryRequest[] = [];

    await new TriggerProcessor(db, {
      appClient: new MockAppClient([{
        entity_id: 'entity-employee',
        internal_id: 'employee-42',
        target_system: 'learning',
        external_id: 'learning-employee-42',
      }]),
      deliver: okDelivery(calls),
    }).processPending();

    expect(triggerStatus(id)).toBe('processed');
    expect(results(id)[0]).toEqual({
      action_index: 0,
      status: 'FAILED',
      message: 'APP_CLIENT: AppClient getMapping failed (MAPPING_NOT_FOUND): No Learning mapping exists for manager missing-manager',
    });
    expect(calls).toEqual([]);
  });

  it('classifies an update 4xx as terminal and identifies the target operation', async () => {
    const id = insertTrigger('hr', 'employee-updated', {
      data: {
        employeeId: 'employee-42',
        firstName: 'Avery',
      },
    });
    const calls: DeliveryRequest[] = [];

    await new TriggerProcessor(db, {
      appClient: new MockAppClient([{
        entity_id: 'entity-employee',
        internal_id: 'employee-42',
        target_system: 'learning',
        external_id: 'learning-employee-42',
      }]),
      deliver: async (request) => {
        calls.push(request);
        return { httpStatus: 422, body: { error: 'invalid update' } };
      },
    }).processPending();

    expect(triggerStatus(id)).toBe('processed');
    expect(results(id)[0]).toEqual({
      action_index: 0,
      status: 'FAILED',
      message: 'DELIVERY: target responded with HTTP 422',
    });
    expect(calls).toEqual([{
      targetSystem: 'learning',
      operation: 'updateEmployee',
      targetId: 'learning-employee-42',
      payload: { firstName: 'Avery' },
      idempotencyKey: `${id}#0`,
    }]);
  });

  it('retries an update 5xx with the same operation target and idempotency key', async () => {
    const id = insertTrigger('hr', 'employee-updated', {
      data: {
        employeeId: 'employee-42',
        firstName: 'Avery',
      },
    });
    const calls: DeliveryRequest[] = [];
    const processor = new TriggerProcessor(db, {
      appClient: new MockAppClient([{
        entity_id: 'entity-employee',
        internal_id: 'employee-42',
        target_system: 'learning',
        external_id: 'learning-employee-42',
      }]),
      deliver: async (request) => {
        calls.push(request);
        return calls.length === 1
          ? { httpStatus: 503, body: { error: 'offline' } }
          : { httpStatus: 200, body: { ok: true } };
      },
    });

    await processor.processPending();
    expect(triggerStatus(id)).toBe('pending');
    expect(results(id)[0].status).toBe('RETRY_PENDING');

    await processor.processPending();
    expect(triggerStatus(id)).toBe('processed');
    expect(calls).toEqual([
      {
        targetSystem: 'learning',
        operation: 'updateEmployee',
        targetId: 'learning-employee-42',
        payload: { firstName: 'Avery' },
        idempotencyKey: `${id}#0`,
      },
      {
        targetSystem: 'learning',
        operation: 'updateEmployee',
        targetId: 'learning-employee-42',
        payload: { firstName: 'Avery' },
        idempotencyKey: `${id}#0`,
      },
    ]);
  });

  it('records a non-ambiguous DeliveryError as DELIVERY', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', makeAdapter('payroll'));
    const id = insertTrigger(system, 'created');
    const deliver: DeliveryFn = async () => {
      throw new DeliveryError('rejected before send', false);
    };

    await new TriggerProcessor(db, { appClient: new MockAppClient(), deliver }).processPending();

    expect(results(id)[0].message).toBe('DELIVERY: rejected before send');
  });

  it('retries ambiguous delivery with the same idempotency key', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', makeAdapter('learning'));
    const id = insertTrigger(system, 'created');
    const calls: DeliveryRequest[] = [];
    const deliver: DeliveryFn = async (request) => {
      calls.push(request);
      if (calls.length === 1) {
        throw new Error('connection closed after sending request');
      }
      return { httpStatus: 200, body: { ok: true } };
    };
    const processor = new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      deliver,
    });

    await processor.processPending();

    expect(triggerStatus(id)).toBe('pending');
    expect(results(id)[0].status).toBe('RETRY_PENDING');

    await processor.processPending();

    expect(triggerStatus(id)).toBe('processed');
    expect(calls.map((call) => call.idempotencyKey)).toEqual([
      `${id}#0`,
      `${id}#0`,
    ]);
  });

  it('records an Action with a null payload for a pre-delivery failure so it can ship', async () => {
    const system = uniqueSystem();
    const failing: WebhookAdapter = {
      name: 'failing-adapter',
      targetSystem: 'learning',
      async prepare() {
        throw new Error('lookup exploded');
      },
      transform() {
        throw new Error('unreachable');
      },
    };
    registerAdapter(system, 'created', failing);
    const id = insertTrigger(system, 'created');

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      deliver: okDelivery([]),
    }).processPending();

    expect(results(id)).toEqual([{ action_index: 0, status: 'FAILED', message: 'INTERNAL: lookup exploded' }]);
    const action = db.prepare(
      'SELECT target_system, transformed_payload FROM actions WHERE transaction_id = ?',
    ).get(id) as { target_system: string; transformed_payload: string | null };
    expect(action).toEqual({ target_system: 'learning', transformed_payload: null });
  });

  it('retries a preparation failure caused by an unavailable mapping database', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', {
      name: 'mapping-adapter',
      targetSystem: 'learning',
      async prepare(_trigger, context) {
        await context.appClient.getMapping('Employee', 'manager-1', 'learning');
        return {};
      },
      transform() {
        return { payload: { ok: true } };
      },
    });
    const id = insertTrigger(system, 'created');
    let failures = 1;
    const appClient: AppClient = {
      async getMapping() {
        if (failures-- > 0) {
          throw new AppClientError(
            'getMapping',
            'DATABASE_UNAVAILABLE',
            new Error('database locked'),
          );
        }
        return 'learning-manager-1';
      },
      async createMapping() {},
    };
    const processor = new TriggerProcessor(db, {
      appClient,
      deliver: okDelivery([]),
    });

    await processor.processPending();

    expect(triggerStatus(id)).toBe('pending');
    expect(results(id)[0].status).toBe('RETRY_PENDING');

    await processor.processPending();

    expect(triggerStatus(id)).toBe('processed');
    expect(results(id)[0].status).toBe('SUCCESS');
    const action = db.prepare(`
      SELECT transformed_payload
      FROM actions
      WHERE transaction_id = ? AND action_index = 0
    `).get(id) as { transformed_payload: string | null };
    expect(JSON.parse(action.transformed_payload ?? 'null')).toEqual({ ok: true });
  });

  it('releases the claim of a failing Trigger and still processes the rest of the batch', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', makeAdapter('learning'));
    const badId = randomUUID();
    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, idempotency_key)
      VALUES (?, ?, 'created', 'src-bad', 'not-json', ?)
    `).run(badId, system, `${badId}-key`);
    const goodId = insertTrigger(system, 'created');

    const processed = await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      deliver: okDelivery([]),
    }).processPending();

    expect(processed).toBe(1);
    expect(triggerStatus(badId)).toBe('pending');
    expect(triggerStatus(goodId)).toBe('processed');
  });

  it('marks a Trigger with no matching adapters as processed without Actions or Results', async () => {
    const system = uniqueSystem();
    const id = insertTrigger(system, 'unrouted');

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      deliver: okDelivery([]),
    }).processPending();

    expect(triggerStatus(id)).toBe('processed');
    expect(results(id)).toEqual([]);
  });

  it('requeues a Trigger on a mapping failure and retries only the mapping on the next run', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', makeAdapter('learning', {
      entityId: 'emp-1',
      internalId: 'int-1',
      externalId: 'ext-1',
    }));
    const id = insertTrigger(system, 'created');
    const calls: DeliveryRequest[] = [];
    let mappingFailures = 1;
    const appClient: AppClient = {
      getMapping: async () => null,
      createMapping: async () => {
        if (mappingFailures > 0) {
          mappingFailures -= 1;
          throw new AppClientError(
            'createMapping',
            'DATABASE_UNAVAILABLE',
            new Error('database is locked'),
          );
        }
      },
    };
    const processor = new TriggerProcessor(db, { appClient, deliver: okDelivery(calls) });

    await processor.processPending();
    expect(triggerStatus(id)).toBe('pending');
    expect(results(id)[0].status).toBe('RETRY_PENDING');
    expect(results(id)[0].message).toContain('MAPPING_PERSISTENCE: AppClient createMapping failed');

    await processor.processPending();
    expect(triggerStatus(id)).toBe('processed');
    expect(results(id)[0].status).toBe('SUCCESS');
    expect(calls).toHaveLength(1);
  });

  it('does not retry an unclassified mapping persistence failure', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', makeAdapter('learning', {
      entityId: 'emp-1',
      internalId: 'int-1',
      externalId: 'ext-1',
    }));
    const id = insertTrigger(system, 'created');
    const appClient: AppClient = {
      getMapping: async () => null,
      createMapping: async () => {
        throw new Error('invalid in-memory state');
      },
    };

    await new TriggerProcessor(db, {
      appClient,
      deliver: okDelivery([]),
    }).processPending();

    expect(triggerStatus(id)).toBe('processed');
    expect(results(id)[0].status).toBe('FAILED');
    expect(results(id)[0].message).toContain('MAPPING_PERSISTENCE');
  });

  it('reclaims stale processing claims and leaves fresh claims alone', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', makeAdapter('learning'));
    const staleId = insertTrigger(system, 'created');
    const freshId = insertTrigger(system, 'created');
    db.prepare(`UPDATE triggers SET status = 'processing', processing_started_at = '2000-01-01 00:00:00' WHERE id = ?`).run(staleId);
    db.prepare(`UPDATE triggers SET status = 'processing', processing_started_at = CURRENT_TIMESTAMP WHERE id = ?`).run(freshId);

    const processed = await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      deliver: okDelivery([]),
    }).processPending();

    expect(processed).toBe(1);
    expect(triggerStatus(staleId)).toBe('processed');
    expect(triggerStatus(freshId)).toBe('processing');
  });
});

describe('default HR to Learning processing', () => {
  it('uses AppDatabaseClient for manager lookup and post-delivery mapping creation', async () => {
    const productionDb = initializeDatabase(':memory:');
    productionDb.prepare(`
      INSERT INTO systems (id, name, type) VALUES ('learning', 'Learning', 'mysql')
    `).run();
    productionDb.prepare(`
      INSERT INTO entities (id, name, zod_schema) VALUES ('entity-employee', 'Employee', '{}')
    `).run();
    productionDb.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES ('manager-map', 'entity-employee', 'learning', 'manager-7', 'learning-manager-9', 'MAPPED')
    `).run();
    const transactionId = randomUUID();
    productionDb.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, idempotency_key, status
      ) VALUES (?, 'hr', 'new-employee-joins', 'event-42', ?, ?, 'pending')
    `).run(
      transactionId,
      JSON.stringify({
        specversion: '1.0',
        data: {
          employeeId: 'employee-42',
          firstName: 'Avery',
          lastName: 'Stone',
          email: 'avery@example.test',
          managerId: 'manager-7',
        },
      }),
      `${transactionId}#trigger`,
    );
    const learningClient = new InMemoryLearningClient('learning-employee-42');
    const appClient = new AppDatabaseClient(productionDb);

    try {
      const processed = await new TriggerProcessor(productionDb, {
        appClient,
        learningClient,
      }).processPending();

      expect(processed).toBe(1);
      expect(learningClient.requests).toEqual([{
        payload: {
          employeeId: 'employee-42',
          firstName: 'Avery',
          lastName: 'Stone',
          email: 'avery@example.test',
          managerId: 'learning-manager-9',
        },
        idempotencyKey: `${transactionId}#0`,
      }]);
      await expect(appClient.getMapping(
        'entity-employee',
        'employee-42',
        'learning',
      )).resolves.toBe('learning-employee-42');
    } finally {
      productionDb.close();
    }
  });

  it('delivers an HR employee update with resolved IDs and no mapping intent', async () => {
    const productionDb = initializeDatabase(':memory:');
    productionDb.prepare(`
      INSERT INTO systems (id, name, type) VALUES ('learning', 'Learning', 'mysql')
    `).run();
    productionDb.prepare(`
      INSERT INTO entities (id, name, zod_schema) VALUES ('entity-employee', 'Employee', '{}')
    `).run();
    productionDb.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES
        ('employee-map', 'entity-employee', 'learning', 'employee-42', 'learning-employee-42', 'MAPPED'),
        ('manager-map', 'entity-employee', 'learning', 'manager-7', 'learning-manager-9', 'MAPPED')
    `).run();
    const transactionId = randomUUID();
    productionDb.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, idempotency_key, status
      ) VALUES (?, 'hr', 'employee-updated', 'event-43', ?, ?, 'pending')
    `).run(
      transactionId,
      JSON.stringify({
        specversion: '1.0',
        data: {
          employeeId: 'employee-42',
          firstName: 'Avery',
          email: 'avery.stone@example.test',
          managerId: 'manager-7',
        },
      }),
      `${transactionId}#trigger`,
    );
    const learningClient = new InMemoryLearningClient();
    const appClient = new AppDatabaseClient(productionDb);

    try {
      const processed = await new TriggerProcessor(productionDb, {
        appClient,
        learningClient,
      }).processPending();

      expect(processed).toBe(1);
      expect(learningClient.requests).toEqual([{
        employeeId: 'learning-employee-42',
        payload: {
          firstName: 'Avery',
          email: 'avery.stone@example.test',
          managerId: 'learning-manager-9',
        },
        idempotencyKey: `${transactionId}#0`,
      }]);
      expect(learningClient.updateRequests).toEqual([{
        employeeId: 'learning-employee-42',
        payload: {
          firstName: 'Avery',
          email: 'avery.stone@example.test',
          managerId: 'learning-manager-9',
        },
        idempotencyKey: `${transactionId}#0`,
      }]);
      expect(
        productionDb.prepare(`
          SELECT COUNT(*) AS count
          FROM mappings
          WHERE entity_id = 'entity-employee' AND system_id = 'learning'
        `).get(),
      ).toEqual({ count: 2 });
    } finally {
      productionDb.close();
    }
  });
});

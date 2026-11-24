/**
 * Trigger Processor Tests
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import Database from 'better-sqlite3';
import { registerAdapter, type WebhookAdapter } from '../adapters/registry.js';
import { MockAppClient, type AppClient } from './app-client.js';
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

  function insertTrigger(system: string, event: string): string {
    const id = randomUUID();
    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, idempotency_key)
      VALUES (?, ?, ?, 'src-1', ?, ?)
    `).run(id, system, event, JSON.stringify({ id: 'src-1' }), `${id}-key`);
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

    expect(triggerStatus(id)).toBe('processed');
    expect(results(id).map(({ status }) => status)).toEqual(['SUCCESS', 'FAILED']);
    expect(results(id)[1].message).toBe('DELIVERY_AMBIGUOUS: payroll offline');
  });

  it('records a non-2xx response as a failed DELIVERY with its HTTP status and creates no mapping', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', makeAdapter('payroll', { entityId: 'e1', internalId: 'i1', externalId: 'x1' }));
    const id = insertTrigger(system, 'created');
    const appClient = new MockAppClient();
    const createMapping = vi.spyOn(appClient, 'createMapping');
    const deliver: DeliveryFn = async () => ({ httpStatus: 500, body: { error: 'boom' } });

    await new TriggerProcessor(db, { appClient, deliver }).processPending();

    expect(results(id)[0].status).toBe('FAILED');
    expect(results(id)[0].message).toBe('DELIVERY: target responded with HTTP 500');
    expect((db.prepare('SELECT http_status FROM results WHERE transaction_id = ?').get(id) as { http_status: number }).http_status).toBe(500);
    expect(createMapping).not.toHaveBeenCalled();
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
          throw new Error('database is locked');
        }
      },
    };
    const processor = new TriggerProcessor(db, { appClient, deliver: okDelivery(calls) });

    await processor.processPending();
    expect(triggerStatus(id)).toBe('pending');
    expect(results(id)[0].status).toBe('RETRY_PENDING');
    expect(results(id)[0].message).toBe('MAPPING_PERSISTENCE: database is locked');

    await processor.processPending();
    expect(triggerStatus(id)).toBe('processed');
    expect(results(id)[0].status).toBe('SUCCESS');
    expect(calls).toHaveLength(1);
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

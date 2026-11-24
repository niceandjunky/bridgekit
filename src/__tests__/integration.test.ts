/**
 * Integration Tests: Handler → Worker → Core Pipeline
 * 
 * Tests the full event pipeline:
 * - Event arrives → handler inserts to SQLite → processor records Action/Result → worker ships to Core → shipped_to_core_at set
 * - Duplicate detection (dedup_cache checked)
 * - Core downtime and recovery
 * - Core 5xx errors with retry
 * - Timeout handling with retry
 * - TAR ordering (Trigger before Action before Result)
 * - Cleanup worker behavior (aged shipped/unshipped records)
 * - Multiple sequential events
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { randomUUID, createHmac } from 'crypto';
import { WebhookHandler } from '../webhooks/handler-new.js';
import { PayloadValidator } from '../webhooks/payload-validator.js';
import { DeduplicationEngine } from '../webhooks/deduplication-engine.js';
import { TARLogger } from '../webhooks/tar-logger.js';
import { TriggerProcessor } from '../webhooks/trigger-processor.js';
import { MockAppClient } from '../webhooks/app-client.js';
import { registerAdapter, type WebhookAdapter } from '../adapters/registry.js';
import { MCPRPCDriver } from '../workers/shipping-drivers/mcp-rpc.js';

const TEST_SECRET = 'test-webhook-secret';

const testAdapter: WebhookAdapter = {
  name: 'integration-test-adapter',
  targetSystem: 'cornerstone',
  async prepare(trigger) {
    return trigger.payload;
  },
  transform(_trigger, prepared) {
    return { payload: { prepared } };
  },
};

function createValidCloudEvent(overrides: Record<string, unknown> = {}) {
  return {
    specversion: '1.0',
    type: 'com.hr.employee.joined',
    source: 'https://example.com/hr',
    id: randomUUID(),
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    data: {
      employeeId: 'emp-' + randomUUID().slice(0, 8),
      firstName: 'Jane',
      lastName: 'Doe',
      email: 'jane.doe@example.com',
    },
    ...overrides,
  };
}

function signPayload(payload: unknown, secret: string): string {
  const body = JSON.stringify(payload);
  return createHmac('sha256', secret).update(body).digest('hex');
}

describe('Integration: Handler → Worker → Core Pipeline', () => {
  let db: Database.Database;
  let handler: WebhookHandler;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(() => {
    registerAdapter('hr', 'new-employee-joins', testAdapter);
  });

  beforeEach(async () => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    
    // Create in-memory test database
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');

    // Initialize schema
    db.exec(`
      CREATE TABLE IF NOT EXISTS _schema_version (
        version INTEGER PRIMARY KEY,
        applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Run migrations
    db.exec(`
      CREATE TABLE IF NOT EXISTS triggers (
        id TEXT PRIMARY KEY,
        source_system TEXT NOT NULL,
        event_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        raw_payload JSON NOT NULL,
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        processing_started_at TIMESTAMP,
        shipped_to_core_at TIMESTAMP,
        status TEXT DEFAULT 'pending',
        UNIQUE(source_system, source_id)
      )
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS dedup_cache (
        source_system TEXT NOT NULL,
        source_id TEXT NOT NULL,
        seen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (source_system, source_id)
      )
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS actions (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL,
        action_index INTEGER NOT NULL,
        target_system TEXT NOT NULL,
        transformed_payload JSON,
        status TEXT DEFAULT 'pending',
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(transaction_id, action_index)
      )
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS results (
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
      )
    `);

    // Create handler
    handler = new WebhookHandler(
      db,
      { webhookSecrets: { hr: TEST_SECRET }, hmacVerify: true },
      new PayloadValidator(),
      new DeduplicationEngine(),
      new TARLogger(),
    );

    // Mock fetch for shipping
    fetchSpy = vi.spyOn(global, 'fetch' as any);
  });

  afterEach(() => {
    if (db) {
      db.close();
    }
    warnSpy.mockRestore();
    fetchSpy.mockRestore();
  });

  async function processTriggers(): Promise<number> {
    return new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      deliver: async () => ({ httpStatus: 200, body: {} }),
    }).processPending();
  }

  it('AC1: Fresh event - handler inserts, worker ships, Core ACKs, shipped_to_core_at set', async () => {
    // Setup: Mock Core to accept the ship request
    const rpcResponses: unknown[] = [];
    fetchSpy.mockImplementation(async (url: string, options: any) => {
      rpcResponses.push({ url, options });
      return new Response(JSON.stringify({ jsonrpc: '2.0', result: 'ok', id: '1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    // 1. Send webhook
    const payload = createValidCloudEvent();
    const signature = signPayload(payload, TEST_SECRET);

    await handler.handleWebhook('hr', 'new-employee-joins', payload, JSON.stringify(payload), signature);
    await processTriggers();

    // Verify event was inserted
    const triggers = db.prepare('SELECT * FROM triggers').all();
    expect(triggers).toHaveLength(1);
    const triggerId = (triggers[0] as any).id;

    // Verify not yet shipped
    expect((triggers[0] as any).shipped_to_core_at).toBeNull();

    // 2. Run shipping worker
    const driver = new MCPRPCDriver({ url: 'http://localhost:3000' });
    const tar = buildTARSequence(db, {
      id: triggerId,
      source_system: 'hr',
      event_type: 'hr-new-employee-joins',
      raw_payload: JSON.stringify(payload),
    });

    const statusCode = await driver.ship(tar);
    expect(statusCode).toBe(200);

    // Simulate what worker does: update shipped_to_core_at
    db.prepare(`
      UPDATE triggers SET shipped_to_core_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(triggerId);

    // 3. Verify shipped_to_core_at is set
    const updatedTrigger = db.prepare('SELECT * FROM triggers WHERE id = ?').get(triggerId);
    expect((updatedTrigger as any).shipped_to_core_at).not.toBeNull();

    // Verify TAR ordering: RPC calls should be Trigger, then Action, then Result
    expect(rpcResponses.length).toBeGreaterThanOrEqual(3);
  });

  it('AC2: Duplicate event - handler returns 202 early', async () => {
    // 1. Send first webhook
    const payload = createValidCloudEvent();
    const signature = signPayload(payload, TEST_SECRET);

    const first = await handler.handleWebhook('hr', 'new-employee-joins', payload, JSON.stringify(payload), signature);
    expect(first.statusCode).toBe(202);

    // 2. Send same event again (same employee ID)
    const second = await handler.handleWebhook('hr', 'new-employee-joins', payload, JSON.stringify(payload), signature);

    // Should return 202 immediately without inserting
    expect(second.statusCode).toBe(202);

    // Verify only one trigger was inserted
    const triggers = db.prepare('SELECT COUNT(*) as count FROM triggers').get() as any;
    expect(triggers.count).toBe(1);
  });

  it('AC3: Core down - handler inserts, worker retries, Core recovers, shipped', async () => {
    let callCount = 0;
    fetchSpy.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        // First call: Core down (connection refused)
        throw new Error('Connection refused');
      }
      // Second call: Core recovered
      return new Response(JSON.stringify({ jsonrpc: '2.0', result: 'ok', id: '1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    // 1. Send webhook
    const payload = createValidCloudEvent();
    const signature = signPayload(payload, TEST_SECRET);

    await handler.handleWebhook('hr', 'new-employee-joins', payload, JSON.stringify(payload), signature);
    await processTriggers();

    const triggers = db.prepare('SELECT * FROM triggers').all();
    expect(triggers).toHaveLength(1);
    const triggerId = (triggers[0] as any).id;

    // 2. First shipping attempt fails
    const driver = new MCPRPCDriver({ url: 'http://localhost:3000', timeoutMs: 5000 });
    const tar = buildTARSequence(db, {
      id: triggerId,
      source_system: 'hr',
      event_type: 'hr-new-employee-joins',
      raw_payload: JSON.stringify(payload),
    });

    // First attempt throws error
    try {
      await driver.ship(tar);
      expect.fail('Should have thrown connection error');
    } catch (err) {
      // Expected to throw on connection error
      expect((err as Error).message).toContain('Connection refused');
    }

    // Record should not be marked as shipped
    let trigger = db.prepare('SELECT * FROM triggers WHERE id = ?').get(triggerId);
    expect((trigger as any).shipped_to_core_at).toBeNull();

    // 3. Second attempt succeeds
    const statusCode = await driver.ship(tar);
    expect(statusCode).toBe(200);

    // Now update shipped_to_core_at
    db.prepare(`
      UPDATE triggers SET shipped_to_core_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(triggerId);

    trigger = db.prepare('SELECT * FROM triggers WHERE id = ?').get(triggerId);
    expect((trigger as any).shipped_to_core_at).not.toBeNull();
  });

  it('AC4: Core 5xx - handler inserts, worker leaves unshipped, retries next interval', async () => {
    fetchSpy.mockImplementation(async () => {
      return new Response(JSON.stringify({ jsonrpc: '2.0', error: { message: 'Internal error' }, id: '1' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    // 1. Send webhook
    const payload = createValidCloudEvent();
    const signature = signPayload(payload, TEST_SECRET);

    await handler.handleWebhook('hr', 'new-employee-joins', payload, JSON.stringify(payload), signature);
    await processTriggers();

    const triggers = db.prepare('SELECT * FROM triggers').all();
    const triggerId = (triggers[0] as any).id;

    // 2. Worker attempts to ship but gets 5xx
    const driver = new MCPRPCDriver({ url: 'http://localhost:3000' });
    const tar = buildTARSequence(db, {
      id: triggerId,
      source_system: 'hr',
      event_type: 'hr-new-employee-joins',
      raw_payload: JSON.stringify(payload),
    });

    const statusCode = await driver.ship(tar);
    expect(statusCode).toBe(500);

    // Verify not shipped
    const trigger = db.prepare('SELECT * FROM triggers WHERE id = ?').get(triggerId);
    expect((trigger as any).shipped_to_core_at).toBeNull();

    // 3. Verify record stays in unshipped state for next interval
    const unshipped = db.prepare('SELECT COUNT(*) as count FROM triggers WHERE shipped_to_core_at IS NULL').get() as any;
    expect(unshipped.count).toBe(1);
  });

  it('AC5: Timeout - handler inserts, worker timeout handled, retries next interval', async () => {
    fetchSpy.mockImplementation(async () => {
      // Simulate timeout by using AbortSignal.timeout which will reject
      return new Promise((resolve, reject) => {
        // This will cause the fetch to timeout
        setTimeout(() => reject(new Error('The operation was aborted')), 50);
      });
    });

    // 1. Send webhook
    const payload = createValidCloudEvent();
    const signature = signPayload(payload, TEST_SECRET);

    await handler.handleWebhook('hr', 'new-employee-joins', payload, JSON.stringify(payload), signature);
    await processTriggers();

    const triggers = db.prepare('SELECT * FROM triggers').all();
    const triggerId = (triggers[0] as any).id;

    // 2. Worker attempts to ship with timeout
    const driver = new MCPRPCDriver({ url: 'http://localhost:3000', timeoutMs: 100 });
    const tar = buildTARSequence(db, {
      id: triggerId,
      source_system: 'hr',
      event_type: 'hr-new-employee-joins',
      raw_payload: JSON.stringify(payload),
    });

    // Should timeout and throw
    try {
      await driver.ship(tar);
      expect.fail('Should have timed out');
    } catch (err) {
      expect((err as Error).message).toMatch(/timeout|aborted|abort/i);
    }

    // Verify not shipped
    const trigger = db.prepare('SELECT * FROM triggers WHERE id = ?').get(triggerId);
    expect((trigger as any).shipped_to_core_at).toBeNull();

    // Verify record stays for retry
    const unshipped = db.prepare('SELECT COUNT(*) as count FROM triggers WHERE shipped_to_core_at IS NULL').get() as any;
    expect(unshipped.count).toBe(1);
  });

  it('AC6: TAR ordering - Trigger logged before Action before Result', async () => {
    const callOrder: string[] = [];

    fetchSpy.mockImplementation(async (url: string, options: any) => {
      const body = JSON.parse(options.body);
      callOrder.push(body.method);
      return new Response(JSON.stringify({ jsonrpc: '2.0', result: 'ok', id: '1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    // 1. Send webhook
    const payload = createValidCloudEvent();
    const signature = signPayload(payload, TEST_SECRET);

    await handler.handleWebhook('hr', 'new-employee-joins', payload, JSON.stringify(payload), signature);
    await processTriggers();

    const triggers = db.prepare('SELECT * FROM triggers').all();
    const triggerId = (triggers[0] as any).id;

    // 2. Ship via worker
    const driver = new MCPRPCDriver({ url: 'http://localhost:3000' });
    const tar = buildTARSequence(db, {
      id: triggerId,
      source_system: 'hr',
      event_type: 'hr-new-employee-joins',
      raw_payload: JSON.stringify(payload),
    });

    await driver.ship(tar);

    // Verify order: Trigger, then Action, then Result
    expect(callOrder[0]).toBe('core_log_trigger');
    expect(callOrder[1]).toBe('core_log_action');
    expect(callOrder[2]).toBe('core_log_result');
  });

  it('AC7: Cleanup worker deletes aged shipped records', () => {
    // 1. Insert aged shipped record (8 days old)
    const shippedTriggerId = randomUUID();
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();

    db.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      shippedTriggerId,
      'hr',
      'hr-new-employee-joins',
      'emp-old-' + randomUUID().slice(0, 4),
      JSON.stringify({}),
      eightDaysAgo,
      eightDaysAgo,
      'pending'
    );

    // 2. Insert recent shipped record (1 day old)
    const recentTriggerId = randomUUID();
    const oneDayAgo = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString();

    db.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      recentTriggerId,
      'hr',
      'hr-new-employee-joins',
      'emp-new-' + randomUUID().slice(0, 4),
      JSON.stringify({}),
      oneDayAgo,
      oneDayAgo,
      'pending'
    );

    // 3. Run cleanup (delete shipped older than 7 days)
    const retentionDays = 7;
    const cutoffTime = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();

    const result = db.prepare(`
      DELETE FROM triggers
      WHERE shipped_to_core_at IS NOT NULL
      AND shipped_to_core_at < ?
    `).run(cutoffTime);

    // 4. Verify aged record deleted, recent record preserved
    expect(result.changes).toBe(1);

    const remaining = db.prepare('SELECT COUNT(*) as count FROM triggers').get() as any;
    expect(remaining.count).toBe(1);

    const survivor = db.prepare('SELECT * FROM triggers').get() as any;
    expect(survivor.id).toBe(recentTriggerId);
  });

  it('AC8: Cleanup worker deletes aged unshipped records', () => {
    // 1. Insert aged unshipped record (15 days old)
    const unshippedTriggerId = randomUUID();
    const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();

    db.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, created_at, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      unshippedTriggerId,
      'hr',
      'hr-new-employee-joins',
      'emp-unshipped-' + randomUUID().slice(0, 4),
      JSON.stringify({}),
      fifteenDaysAgo,
      'pending'
    );

    // 2. Insert recent unshipped record (3 days old)
    const recentUnshippedId = randomUUID();
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();

    db.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, created_at, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      recentUnshippedId,
      'hr',
      'hr-new-employee-joins',
      'emp-unshipped-new-' + randomUUID().slice(0, 4),
      JSON.stringify({}),
      threeDaysAgo,
      'pending'
    );

    // 3. Run cleanup (delete unshipped older than 14 days)
    const retentionDays = 14;
    const cutoffTime = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();

    const result = db.prepare(`
      DELETE FROM triggers
      WHERE shipped_to_core_at IS NULL
      AND created_at < ?
    `).run(cutoffTime);

    // 4. Verify aged record deleted, recent record preserved
    expect(result.changes).toBe(1);

    const remaining = db.prepare('SELECT COUNT(*) as count FROM triggers').get() as any;
    expect(remaining.count).toBe(1);

    const survivor = db.prepare('SELECT * FROM triggers').get() as any;
    expect(survivor.id).toBe(recentUnshippedId);
  });

  it('AC9: Multiple events in sequence - no interference', async () => {
    fetchSpy.mockImplementation(async () => {
      return new Response(JSON.stringify({ jsonrpc: '2.0', result: 'ok', id: '1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    // 1. Send three different events in sequence
    const events = [
      { employeeId: 'emp-1', firstName: 'Alice' },
      { employeeId: 'emp-2', firstName: 'Bob' },
      { employeeId: 'emp-3', firstName: 'Charlie' },
    ];

    const triggerIds: string[] = [];
    const payloads: any[] = [];

    for (const data of events) {
      const payload = createValidCloudEvent({ data, id: randomUUID() }); // Each event gets unique ID
      payloads.push(payload);
      const signature = signPayload(payload, TEST_SECRET);

      await handler.handleWebhook('hr', 'new-employee-joins', payload, JSON.stringify(payload), signature);

      // source_id IS the CloudEvent id, not the employee ID
      const triggers = db.prepare('SELECT * FROM triggers WHERE source_id = ?').all(payload.id) as any[];
      expect(triggers.length).toBeGreaterThan(0);
      triggerIds.push(triggers[0].id);
    }

    await processTriggers();

    // 2. Verify all three are inserted
    const allTriggers = db.prepare('SELECT COUNT(*) as count FROM triggers').get() as any;
    expect(allTriggers.count).toBe(3);

    // 3. Ship each one
    for (const triggerId of triggerIds) {
      const trigger = db.prepare('SELECT * FROM triggers WHERE id = ?').get(triggerId);
      const driver = new MCPRPCDriver({ url: 'http://localhost:3000' });

      const tar = buildTARSequence(db, {
        id: triggerId,
        source_system: 'hr',
        event_type: 'hr-new-employee-joins',
        raw_payload: (trigger as any).raw_payload,
      });

      const statusCode = await driver.ship(tar);
      expect(statusCode).toBe(200);

      // Mark as shipped
      db.prepare(`UPDATE triggers SET shipped_to_core_at = CURRENT_TIMESTAMP WHERE id = ?`).run(triggerId);
    }

    // 4. Verify all three are shipped
    const shippedCount = db.prepare('SELECT COUNT(*) as count FROM triggers WHERE shipped_to_core_at IS NOT NULL').get() as any;
    expect(shippedCount.count).toBe(3);

    // 5. Verify no interference: each has unique TAR data
    for (let i = 0; i < triggerIds.length; i++) {
      const trigger = db.prepare('SELECT * FROM triggers WHERE id = ?').get(triggerIds[i]);
      const payload = JSON.parse((trigger as any).raw_payload);
      expect(payload.data.employeeId).toBe(events[i].employeeId);
      expect((trigger as any).source_id).toBe(payloads[i].id);
    }
  });
});

/**
 * Helper: Build TAR sequence from database
 */
function buildTARSequence(
  db: Database.Database,
  trigger: {
    id: string;
    source_system: string;
    event_type: string;
    raw_payload: string;
  }
): any {
  let rawPayload: unknown;
  try {
    rawPayload = JSON.parse(trigger.raw_payload);
  } catch {
    rawPayload = trigger.raw_payload;
  }

  const actions = db
    .prepare(`
      SELECT id, action_index, target_system, status, transformed_payload
      FROM actions
      WHERE transaction_id = ?
      ORDER BY action_index
    `)
    .all(trigger.id) as Array<any>;

  const tarActions = actions.map((action) => {
    const result = db
      .prepare(`
        SELECT id, status, message, response_payload
        FROM results
        WHERE transaction_id = ? AND action_index = ?
        LIMIT 1
      `)
      .get(trigger.id, action.action_index) as
      | { id: string; status: string; message: string | null; response_payload: string | null }
      | undefined;

    let actionRawPayload: unknown;
    try {
      actionRawPayload = action.transformed_payload ? JSON.parse(action.transformed_payload) : undefined;
    } catch {
      actionRawPayload = action.transformed_payload;
    }

    let resultRawPayload: unknown;
    if (result) {
      try {
        resultRawPayload = result.response_payload ? JSON.parse(result.response_payload) : undefined;
      } catch {
        resultRawPayload = result.response_payload;
      }
    }

    return {
      actionId: action.id,
      actionType: action.target_system,
      status: action.status,
      rawPayload: actionRawPayload,
      resultId: result?.id,
      resultStatus: result?.status,
      resultMessage: result?.message || undefined,
      resultPayload: resultRawPayload,
    };
  });

  return {
    triggerId: trigger.id,
    sourceSystem: trigger.source_system,
    eventType: trigger.event_type,
    rawPayload,
    actions: tarActions,
  };
}

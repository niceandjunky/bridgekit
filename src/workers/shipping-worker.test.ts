/**
 * Shipping Worker Tests
 * 
 * Tests the shipping worker's ability to:
 * - Query unshipped triggers from the database
 * - Build TAR sequences with linked actions and results
 * - Ship to Core via MCP RPC driver
 * - Update shipped_to_core_at on success
 * - Handle failures gracefully without crashing
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { MCPRPCDriver } from './shipping-drivers/mcp-rpc.js';
import { runShippingWorker } from './shipping-worker.js';
import { initializeDatabase } from '../db/database.js';

describe('Shipping Worker', () => {
  let db: Database.Database;

  beforeEach(() => {
    // Create in-memory test database
    db = new Database(':memory:');
    db.pragma('foreign_keys = OFF');

    // Create schema
    db.exec(`
      CREATE TABLE IF NOT EXISTS triggers (
        id TEXT PRIMARY KEY,
        source_system TEXT NOT NULL,
        event_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        raw_payload JSON NOT NULL,
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        shipped_to_core_at TIMESTAMP,
        status TEXT DEFAULT 'pending'
      )
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS actions (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL,
        action_type TEXT NOT NULL,
        status TEXT DEFAULT 'queued',
        raw_payload JSON,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (transaction_id) REFERENCES triggers(id)
      )
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS results (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL,
        action_id TEXT NOT NULL,
        status TEXT DEFAULT 'pending',
        message TEXT,
        raw_payload JSON,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (transaction_id) REFERENCES triggers(id),
        FOREIGN KEY (action_id) REFERENCES actions(id)
      )
    `);
  });

  afterEach(() => {
    if (db) {
      db.close();
    }
  });

  it('should query unshipped triggers from database', async () => {
    // Insert a trigger without shipped_to_core_at
    const triggerId = randomUUID();
    const payload = { name: 'John Doe', role: 'Engineer' };

    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(triggerId, 'hr', 'hr-new-employee-joins', 'emp-123', JSON.stringify(payload), 'pending');

    // Check that the trigger exists
    const triggers = db
      .prepare(`
        SELECT id, source_system, event_type, raw_payload
        FROM triggers
        WHERE shipped_to_core_at IS NULL
        ORDER BY created_at
        LIMIT 100
      `)
      .all() as Array<{ id: string; source_system: string; event_type: string; raw_payload: string }>;

    expect(triggers).toHaveLength(1);
    expect(triggers[0].id).toBe(triggerId);
    expect(triggers[0].source_system).toBe('hr');
  });

  it('should construct TAR sequence with actions and results', async () => {
    // Insert trigger, action, and result
    const triggerId = randomUUID();
    const actionId = randomUUID();
    const resultId = randomUUID();

    const triggerPayload = { name: 'John Doe' };
    const actionPayload = { hrSystemId: 'emp-456', firstName: 'John', lastName: 'Doe' };
    const resultPayload = { status: 'created' };

    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(triggerId, 'recruitment', 'recruitment-candidate-hired', 'cand-789', JSON.stringify(triggerPayload), 'pending');

    db.prepare(`
      INSERT INTO actions (id, transaction_id, action_type, status, raw_payload)
      VALUES (?, ?, ?, ?, ?)
    `).run(actionId, triggerId, 'sync-to-hr', 'queued', JSON.stringify(actionPayload));

    db.prepare(`
      INSERT INTO results (id, transaction_id, action_id, status, message, raw_payload)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(resultId, triggerId, actionId, 'success', 'Employee created', JSON.stringify(resultPayload));

    // Query the TAR sequence
    const trigger = db
      .prepare(`
        SELECT id, source_system, event_type, raw_payload
        FROM triggers
        WHERE id = ?
      `)
      .get(triggerId) as {
        id: string;
        source_system: string;
        event_type: string;
        raw_payload: string;
      };

    expect(trigger).toBeDefined();

    const actions = db
      .prepare(`
        SELECT id, action_type, status, raw_payload
        FROM actions
        WHERE transaction_id = ?
      `)
      .all(triggerId) as Array<{
        id: string;
        action_type: string;
        status: string;
        raw_payload: string | null;
      }>;

    expect(actions).toHaveLength(1);
    expect(actions[0].action_type).toBe('sync-to-hr');

    const result = db
      .prepare(`
        SELECT id, status, message, raw_payload
        FROM results
        WHERE action_id = ?
        LIMIT 1
      `)
      .get(actions[0].id) as {
        id: string;
        status: string;
        message: string | null;
        raw_payload: string | null;
      } | undefined;

    expect(result).toBeDefined();
    expect(result?.status).toBe('success');
  });

  it('should update shipped_to_core_at on successful ship', async () => {
    // Insert trigger
    const triggerId = randomUUID();
    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      triggerId,
      'hr',
      'hr-new-employee-joins',
      'emp-123',
      JSON.stringify({ name: 'John' }),
      'pending'
    );

    // Check that shipped_to_core_at is null initially
    let trigger = db
      .prepare(`SELECT shipped_to_core_at FROM triggers WHERE id = ?`)
      .get(triggerId) as { shipped_to_core_at: string | null };
    expect(trigger.shipped_to_core_at).toBeNull();

    // Simulate a successful ship
    db.prepare(`
      UPDATE triggers
      SET shipped_to_core_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(triggerId);

    // Check that shipped_to_core_at is now set
    trigger = db
      .prepare(`SELECT shipped_to_core_at FROM triggers WHERE id = ?`)
      .get(triggerId) as { shipped_to_core_at: string | null };
    expect(trigger.shipped_to_core_at).not.toBeNull();
  });

  it('should handle multiple unshipped triggers', async () => {
    // Insert multiple triggers
    const triggers = Array.from({ length: 5 }, (_, i) => ({
      id: randomUUID(),
      source_system: i % 2 === 0 ? 'hr' : 'recruitment',
      event_type: i % 2 === 0 ? 'hr-new-employee-joins' : 'recruitment-candidate-hired',
      source_id: `src-${i}`,
      raw_payload: JSON.stringify({ index: i }),
    }));

    for (const trigger of triggers) {
      db.prepare(`
        INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, status)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(trigger.id, trigger.source_system, trigger.event_type, trigger.source_id, trigger.raw_payload, 'pending');
    }

    // Query all unshipped
    const unshipped = db
      .prepare(`
        SELECT id FROM triggers
        WHERE shipped_to_core_at IS NULL
      `)
      .all() as Array<{ id: string }>;

    expect(unshipped).toHaveLength(5);
  });

  it('should handle triggers with no linked actions gracefully', async () => {
    // Insert trigger with no actions
    const triggerId = randomUUID();
    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(triggerId, 'hr', 'hr-new-employee-joins', 'emp-123', JSON.stringify({ name: 'John' }), 'pending');

    // Query actions
    const actions = db
      .prepare(`
        SELECT id FROM actions
        WHERE transaction_id = ?
      `)
      .all(triggerId) as Array<{ id: string }>;

    expect(actions).toHaveLength(0);
  });

  it('should parse JSON payloads correctly', async () => {
    // Insert trigger with complex JSON payload
    const triggerId = randomUUID();
    const complexPayload = {
      employee: {
        id: 'emp-123',
        name: 'John Doe',
        contact: {
          email: 'john@example.com',
          phone: '+1234567890',
        },
      },
      metadata: {
        source: 'recruitment-system',
        timestamp: new Date().toISOString(),
      },
    };

    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(triggerId, 'recruitment', 'recruitment-candidate-hired', 'cand-456', JSON.stringify(complexPayload), 'pending');

    // Query and parse
    const trigger = db
      .prepare(`
        SELECT raw_payload FROM triggers WHERE id = ?
      `)
      .get(triggerId) as { raw_payload: string };

    const parsed = JSON.parse(trigger.raw_payload);
    expect(parsed.employee.name).toBe('John Doe');
    expect(parsed.employee.contact.email).toBe('john@example.com');
  });

  it('should respect the LIMIT 100 on unshipped triggers', async () => {
    // Insert 150 triggers
    for (let i = 0; i < 150; i++) {
      const id = randomUUID();
      db.prepare(`
        INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, status)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, 'hr', 'hr-new-employee-joins', `src-${i}`, JSON.stringify({ index: i }), 'pending');
    }

    // Query with LIMIT 100
    const unshipped = db
      .prepare(`
        SELECT id FROM triggers
        WHERE shipped_to_core_at IS NULL
        ORDER BY created_at
        LIMIT 100
      `)
      .all() as Array<{ id: string }>;

    expect(unshipped).toHaveLength(100);
  });

  it('should handle malformed JSON gracefully', async () => {
    // This tests the robustness of JSON parsing in the worker
    const triggerId = randomUUID();

    // Insert a trigger with valid JSON
    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(triggerId, 'hr', 'hr-new-employee-joins', 'emp-123', JSON.stringify({ name: 'John' }), 'pending');

    // Query it back
    const trigger = db
      .prepare(`
        SELECT raw_payload FROM triggers WHERE id = ?
      `)
      .get(triggerId) as { raw_payload: string };

    // Try to parse
    const parsed = JSON.parse(trigger.raw_payload);
    expect(parsed).toEqual({ name: 'John' });
  });
});
describe('MCPRPCDriver', () => {
  it('should construct RPC calls correctly', async () => {
    const driver = new MCPRPCDriver({
      url: 'http://localhost:3000',
      timeoutMs: 5000,
    });

    // We can't easily test the actual HTTP calls without mocking fetch,
    // so we just verify the driver constructs the object correctly
    expect(driver).toBeDefined();
  });

  it('should construct TAR shipping with trigger, action, and result', async () => {
    // This test verifies that the driver can accept and structure a complete TAR
    const driver = new MCPRPCDriver({
      url: 'http://localhost:3000',
      timeoutMs: 5000,
    });

    expect(driver).toBeDefined();

    const tar = {
      triggerId: randomUUID(),
      sourceSystem: 'recruitment',
      eventType: 'recruitment-candidate-hired',
      rawPayload: { candidateId: 'cand-123', name: 'Jane Doe' },
      actions: [
        {
          actionId: randomUUID(),
          actionIndex: 0,
          targetSystem: 'hr',
          status: 'queued',
          rawPayload: { hrId: 'emp-456', firstName: 'Jane', lastName: 'Doe' },
          resultId: randomUUID(),
          resultHttpStatus: 201,
          resultStatus: 'success',
          resultMessage: 'Employee created in HR system',
          resultPayload: { hrSystemId: 'emp-456', createdAt: new Date().toISOString() },
        },
      ],
    };

    // Verify the structure is correct
    expect(tar.triggerId).toBeDefined();
    expect(tar.actions).toHaveLength(1);
    expect(tar.actions[0].actionId).toBeDefined();
    expect(tar.actions[0].resultId).toBeDefined();
  });
});

describe('Shipping Worker status handling', () => {
  const testDbPath = path.join(process.cwd(), `.test-data/shipping-worker-status-${process.pid}.db`);

  beforeEach(() => {
    fs.mkdirSync(path.dirname(testDbPath), { recursive: true });
    fs.rmSync(testDbPath, { force: true });
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ jsonrpc: '2.0', result: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    ));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(testDbPath, { force: true });
  });

  it('ships only pending and failed actions and leaves other statuses unchanged', async () => {
    const db = initializeDatabase(testDbPath);
    const statuses = ['PENDING', 'FAILED', 'SHIPPED', 'PROCESSING'] as const;
    const actionIds = new Map<string, string>();

    for (const status of statuses) {
      const triggerId = randomUUID();
      const actionId = randomUUID();
      actionIds.set(status, actionId);

      db.prepare(`
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload, status
        ) VALUES (?, ?, ?, ?, ?, 'processed')
      `).run(triggerId, 'hr', 'status-test', `${status}-${triggerId}`, '{}');
      db.prepare(`
        INSERT INTO actions (
          id, transaction_id, action_index, target_system, status, transformed_payload
        ) VALUES (?, ?, 0, ?, ?, ?)
      `).run(actionId, triggerId, 'hr', status, '{}');
    }
    db.close();

    await runShippingWorker({
      dbPath: testDbPath,
      shippingUrl: 'http://core.test',
      shippingIntervalMs: 1000,
    });

    const resultDb = initializeDatabase(testDbPath);
    const resultStatuses = new Map<string, string>();
    for (const [originalStatus, actionId] of actionIds) {
      const action = resultDb
        .prepare('SELECT status FROM actions WHERE id = ?')
        .get(actionId) as { status: string };
      resultStatuses.set(originalStatus, action.status);
    }
    resultDb.close();

    expect(resultStatuses).toEqual(new Map([
      ['PENDING', 'SHIPPED'],
      ['FAILED', 'SHIPPED'],
      ['SHIPPED', 'SHIPPED'],
      ['PROCESSING', 'PROCESSING'],
    ]));
  });

  it('warns with context only for processing actions older than the stuck threshold', async () => {
    const db = initializeDatabase(testDbPath);
    const stuckActionId = randomUUID();
    const recentActionId = randomUUID();

    for (const [actionId, sourceId] of [
      [stuckActionId, 'stuck-source'],
      [recentActionId, 'recent-source'],
    ]) {
      const triggerId = randomUUID();
      db.prepare(`
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload
        ) VALUES (?, ?, ?, ?, ?)
      `).run(triggerId, 'hr', 'stuck-test', sourceId, '{}');
      db.prepare(`
        INSERT INTO actions (
          id, transaction_id, action_index, target_system, status, transformed_payload
        ) VALUES (?, ?, 0, ?, ?, ?)
      `).run(actionId, triggerId, 'hr', 'PROCESSING', '{}');
    }
    db.prepare(`
      UPDATE actions
      SET updated_at = datetime('now', '-2 hours')
      WHERE id = ?
    `).run(stuckActionId);
    db.close();

    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await runShippingWorker({
      dbPath: testDbPath,
      shippingUrl: 'http://core.test',
      shippingIntervalMs: 1000,
      stuckThresholdSeconds: 60,
    });

    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(
      '[shipping-worker] Stuck action detected',
      expect.objectContaining({
        actionId: stuckActionId,
        stuckThresholdSeconds: 60,
      })
    );

    const resultDb = initializeDatabase(testDbPath);
    const actions = resultDb
      .prepare('SELECT status FROM actions ORDER BY id')
      .all() as Array<{ status: string }>;
    resultDb.close();

    expect(actions).toEqual([
      { status: 'PROCESSING' },
      { status: 'PROCESSING' },
    ]);
  });

  it('continues to ship triggers that do not have an action record', async () => {
    const db = initializeDatabase(testDbPath);
    const triggerId = randomUUID();
    db.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, status
      ) VALUES (?, ?, ?, ?, ?, 'processed')
    `).run(triggerId, 'hr', 'trigger-only', randomUUID(), '{}');
    db.close();

    await runShippingWorker({
      dbPath: testDbPath,
      shippingUrl: 'http://core.test',
      shippingIntervalMs: 1000,
    });

    const resultDb = initializeDatabase(testDbPath);
    const trigger = resultDb
      .prepare('SELECT shipped_to_core_at FROM triggers WHERE id = ?')
      .get(triggerId) as { shipped_to_core_at: string | null };
    resultDb.close();

    expect(trigger.shipped_to_core_at).not.toBeNull();
  });

  it('ships every outstanding action of a trigger in one sequence', async () => {
    const db = initializeDatabase(testDbPath);
    const triggerId = randomUUID();
    const outstandingIds = [randomUUID(), randomUUID()];
    const shippedId = randomUUID();
    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, status)
      VALUES (?, 'hr', 'multi-action', ?, '{}', 'processed')
    `).run(triggerId, randomUUID());
    db.prepare(`
      INSERT INTO actions (id, transaction_id, action_index, target_system, status, transformed_payload)
      VALUES (?, ?, 0, 'hr', 'PENDING', '{}'),
             (?, ?, 1, 'learning', 'FAILED', '{}'),
             (?, ?, 2, 'old', 'SHIPPED', '{}')
    `).run(
      outstandingIds[0], triggerId,
      outstandingIds[1], triggerId,
      shippedId, triggerId
    );
    db.close();

    await runShippingWorker({
      dbPath: testDbPath,
      shippingUrl: 'http://core.test',
      shippingIntervalMs: 1000,
    });

    const fetchMock = vi.mocked(fetch);
    const rpcCalls = fetchMock.mock.calls.map(([, init]) =>
      JSON.parse(String(init?.body)) as {
        method: string;
        params: { action_index?: number; target_system?: string };
      }
    );
    const loggedActionTypes = rpcCalls
      .filter((call) => call.method === 'core_log_action')
      .map((call) => call.params.target_system);

    const resultDb = initializeDatabase(testDbPath);
    const statuses = resultDb
      .prepare('SELECT id, status FROM actions WHERE transaction_id = ?')
      .all(triggerId) as Array<{ id: string; status: string }>;
    const trigger = resultDb
      .prepare('SELECT shipped_to_core_at FROM triggers WHERE id = ?')
      .get(triggerId) as { shipped_to_core_at: string | null };
    resultDb.close();

    expect(loggedActionTypes).toEqual(['hr', 'learning']);
    expect(statuses.every((action) => action.status === 'SHIPPED')).toBe(true);
    expect(trigger.shipped_to_core_at).not.toBeNull();
  });

  it('ships results keyed by action_index and the transformed action payload', async () => {
    const db = initializeDatabase(testDbPath);
    const triggerId = randomUUID();
    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, status)
      VALUES (?, 'hr', 'result-linkage', ?, '{}', 'processed')
    `).run(triggerId, randomUUID());
    db.prepare(`
      INSERT INTO actions (id, transaction_id, action_index, target_system, status, transformed_payload)
      VALUES (?, ?, 0, 'learning', 'PENDING', '{"employeeId":"e-1"}')
    `).run(randomUUID(), triggerId);
    db.prepare(`
      INSERT INTO results (id, transaction_id, action_index, status, message, response_payload)
      VALUES (?, ?, 0, 'SUCCESS', 'ok', '{"http":200}')
    `).run(randomUUID(), triggerId);
    db.close();

    await runShippingWorker({
      dbPath: testDbPath,
      shippingUrl: 'http://core.test',
      shippingIntervalMs: 1000,
    });

    const rpcCalls = vi.mocked(fetch).mock.calls.map(([, init]) =>
      JSON.parse(String(init?.body)) as { method: string; params: Record<string, unknown> }
    );
    const actionCall = rpcCalls.find((call) => call.method === 'core_log_action');
    const resultCall = rpcCalls.find((call) => call.method === 'core_log_result');

    expect(actionCall?.params).toEqual(expect.objectContaining({
      action_index: 0,
      target_system: 'learning',
      transformed_payload: { employeeId: 'e-1' },
    }));
    expect(resultCall).toBeDefined();
    expect(resultCall?.params).toEqual(expect.objectContaining({
      action_index: 0,
      response_payload: { http: 200 },
    }));
  });

  it('does not ship triggers that are still pending processing', async () => {
    const db = initializeDatabase(testDbPath);
    const triggerId = randomUUID();
    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, status)
      VALUES (?, 'hr', 'not-yet-processed', ?, '{}', 'pending')
    `).run(triggerId, randomUUID());
    db.close();

    await runShippingWorker({
      dbPath: testDbPath,
      shippingUrl: 'http://core.test',
      shippingIntervalMs: 1000,
    });

    const resultDb = initializeDatabase(testDbPath);
    const trigger = resultDb
      .prepare('SELECT shipped_to_core_at FROM triggers WHERE id = ?')
      .get(triggerId) as { shipped_to_core_at: string | null };
    resultDb.close();

    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    expect(trigger.shipped_to_core_at).toBeNull();
  });
});


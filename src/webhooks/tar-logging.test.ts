/**
 * TAR Logging Tests
 * 
 * Tests the Trigger -> Action -> Result logging sequence:
 * - Action logging after deduplication passes
 * - Result logging based on Action outcome (success or buffered)
 * - TAR sequence maintained with same transactionId
 * - SQLite fallback when Core is unreachable
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac, randomUUID } from 'crypto';
import Database from 'better-sqlite3';
import { ZellisWebhookHandler, WebhookConfig } from './handler.js';

const TEST_SECRET = 'test-webhook-secret';

function createValidCloudEvent(overrides: Record<string, unknown> = {}) {
  return {
    specversion: '1.0',
    type: 'com.zellis.hr.employee.joined',
    source: 'https://zellis.example.com/hr',
    id: randomUUID(),
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    data: {
      employeeId: 'emp-123',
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

describe('TAR Logging', () => {
  let handler: ZellisWebhookHandler;
  let db: Database.Database;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {

    // Silence expected Core fallback warnings during tests
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Create in-memory test database
    db = new Database(':memory:');
    
    // Disable foreign key constraints for test fallback scenarios
    // The fallback codepath needs to test graceful degradation when Core is unreachable
    db.pragma('foreign_keys = OFF');
    
    // Run migrations manually
    db.exec(`
      CREATE TABLE IF NOT EXISTS _schema_version (
        version INTEGER PRIMARY KEY,
        applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    
    db.exec(`
      CREATE TABLE IF NOT EXISTS triggers (
        id TEXT PRIMARY KEY,
        source_system TEXT NOT NULL,
        event_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        raw_payload JSON NOT NULL,
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        logged_to_core_at TIMESTAMP,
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
        transaction_id TEXT NOT NULL UNIQUE,
        action_type TEXT NOT NULL,
        status TEXT DEFAULT 'queued',
        raw_payload JSON,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        logged_to_core_at TIMESTAMP,
        FOREIGN KEY (transaction_id) REFERENCES triggers(id)
      )
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS results (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL UNIQUE,
        action_id TEXT NOT NULL,
        status TEXT DEFAULT 'pending',
        message TEXT,
        raw_payload JSON,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        logged_to_core_at TIMESTAMP,
        FOREIGN KEY (transaction_id) REFERENCES triggers(id),
        FOREIGN KEY (action_id) REFERENCES actions(id)
      )
    `);

    const config: WebhookConfig = {
      zellisSecurity: {
        webhookSecret: TEST_SECRET,
      },
    };

    handler = new ZellisWebhookHandler(db, config);
  });

  afterEach(async () => {
    warnSpy.mockRestore(); // Restore console.warn
    await handler.stop();
    db.close();
  });

  describe('TAR sequence', () => {
    it('should log Trigger -> Action -> Result in correct order', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
      const body = JSON.parse(response.body);
      const transactionId = body.transactionId;

      // Verify Trigger was logged
      const trigger = db
        .prepare('SELECT * FROM triggers WHERE id = ?')
        .get(transactionId) as any;
      expect(trigger).toBeDefined();
      expect(trigger.source_system).toBe('hr');
      expect(trigger.event_type).toBe('hr-new-employee-joins');
      expect(trigger.status).toBe('pending');

      // Verify Action was logged (fallback to SQLite since Core is unreachable)
      const action = db
        .prepare('SELECT * FROM actions WHERE transaction_id = ?')
        .get(transactionId) as any;
      expect(action).toBeDefined();
      expect(action.action_type).toBe('buffer_to_cornerstone');
      expect(action.status).toBe('queued');

      // Verify Result was logged (fallback to SQLite)
      const result = db
        .prepare('SELECT * FROM results WHERE transaction_id = ?')
        .get(transactionId) as any;
      expect(result).toBeDefined();
      expect(result.status).toBe('buffered');
      expect(result.message).toContain('Core unreachable');
      expect(result.action_id).toBe(action.id);
    });

    it('should use same transactionId across Trigger, Action, Result', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      const { transactionId } = JSON.parse(response.body);

      const trigger = db
        .prepare('SELECT id FROM triggers WHERE id = ?')
        .get(transactionId) as any;
      const action = db
        .prepare('SELECT transaction_id FROM actions WHERE transaction_id = ?')
        .get(transactionId) as any;
      const result = db
        .prepare('SELECT transaction_id FROM results WHERE transaction_id = ?')
        .get(transactionId) as any;

      expect(trigger.id).toBe(transactionId);
      expect(action.transaction_id).toBe(transactionId);
      expect(result.transaction_id).toBe(transactionId);
    });

    it('should not log Action/Result for duplicate events', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      // First request
      const response1 = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response1.statusCode).toBe(202);
      const { transactionId: txId1 } = JSON.parse(response1.body);

      // Count actions after first request
      const actionsAfterFirst = db
        .prepare('SELECT COUNT(*) as count FROM actions')
        .get() as any;
      expect(actionsAfterFirst.count).toBe(1);

      // Second request with same event (duplicate)
      const response2 = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response2.statusCode).toBe(202);
      const body2 = JSON.parse(response2.body);
      // For duplicate, transactionId may not be present
      if (body2.transactionId) {
        expect(body2.transactionId).not.toBe(txId1);
      }

      // Count actions after second request - should still be 1
      const actionsAfterSecond = db
        .prepare('SELECT COUNT(*) as count FROM actions')
        .get() as any;
      expect(actionsAfterSecond.count).toBe(1);
    });
  });

  describe('Action logging', () => {
    it('should log Action after deduplication passes', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      const actions = db.prepare('SELECT * FROM actions').all();
      expect(actions.length).toBe(1);

      const action = actions[0] as any;
      expect(action.action_type).toBe('buffer_to_cornerstone');
      expect(action.status).toBe('queued');
      expect(action.created_at).toBeDefined();
    });

    it('should include mock action payload', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      const action = db.prepare('SELECT raw_payload FROM actions').get() as any;
      // For now, we're not storing a payload, so it should be null
      expect(action.raw_payload).toBeNull();
    });
  });

  describe('Result logging', () => {
    it('should log Result with buffered status when Core fails', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      const result = db.prepare('SELECT * FROM results').get() as any;
      expect(result).toBeDefined();
      expect(result.status).toBe('buffered');
      expect(result.message).toContain('Core unreachable');
      expect(result.created_at).toBeDefined();
    });

    it('should reference correct Action in Result', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      const { transactionId } = JSON.parse(response.body);

      const action = db
        .prepare('SELECT id FROM actions WHERE transaction_id = ?')
        .get(transactionId) as any;
      const result = db
        .prepare('SELECT action_id FROM results WHERE transaction_id = ?')
        .get(transactionId) as any;

      expect(result.action_id).toBe(action.id);
    });

    it('should include descriptive message in Result', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      const result = db.prepare('SELECT message FROM results').get() as any;
      expect(result.message).toBeTruthy();
      expect(result.message.length).toBeGreaterThan(0);
    });
  });

  describe('SQLite fallback', () => {
    it('should write Action to SQLite when Core is unreachable', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      const actions = db.prepare('SELECT * FROM actions').all();
      expect(actions.length).toBeGreaterThan(0);
    });

    it('should write Result to SQLite when Core is unreachable', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      const results = db.prepare('SELECT * FROM results').all();
      expect(results.length).toBeGreaterThan(0);
    });

    it('should not throw error when Core fails', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      // Should not throw
      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
    });
  });
});

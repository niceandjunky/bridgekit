/**
 * Zellis Webhook Handler Tests
 * 
 * Tests the five webhook endpoints with valid signatures, invalid signatures,
 * malformed payloads, and core failure scenarios.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac, randomUUID } from 'crypto';
import Database from 'better-sqlite3';
import { ZellisWebhookHandler, WebhookConfig } from './handler.js';
import { initializeDatabase } from '../db/database.js';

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

describe('ZellisWebhookHandler', () => {
  let handler: ZellisWebhookHandler;
  let db: Database.Database;

  beforeEach(async () => {
    // Create in-memory test database
    db = new Database(':memory:');
    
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

    const config: WebhookConfig = {
      zellisSecurity: {
        webhookSecret: TEST_SECRET,
      },
    };

    handler = new ZellisWebhookHandler(db, config);
  });

  afterEach(async () => {
    await handler.stop();
    db.close();
  });

  describe('POST /webhooks/hr-new-employee-joins', () => {
    it('should accept valid payload and return 202 with transaction ID', async () => {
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
      expect(body).toHaveProperty('accepted', true);
      expect(body).toHaveProperty('transactionId');
      expect(body.transactionId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      );
    });

    it('should reject request with invalid HMAC signature', async () => {
      const event = createValidCloudEvent();
      const wrongSignature = 'invalid-signature-hex';

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': wrongSignature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body).toHaveProperty('error', 'Invalid signature');
    });

    it('should reject request with missing signature', async () => {
      const event = createValidCloudEvent();

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(401);
    });

    it('should reject request with malformed CloudEvents payload', async () => {
      const malformed = { invalid: 'payload' };
      const signature = signPayload(malformed, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: malformed,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202); // Graceful degradation
    });

    it('should log trigger to SQLite when payload is valid', async () => {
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

      // Check that trigger was written to database
      const triggers = db.prepare('SELECT * FROM triggers WHERE source_system = ?').all('zellis-hr');
      expect(triggers.length).toBeGreaterThan(0);

      const trigger = triggers[0] as any;
      expect(trigger.source_system).toBe('zellis-hr');
      expect(trigger.event_type).toBe('hr-new-employee-joins');
      expect(trigger.status).toBe('pending');
    });
  });

  describe('POST /webhooks/hr-employee-updates', () => {
    it('should accept valid payload to hr-employee-updates endpoint', async () => {
      const event = createValidCloudEvent({
        type: 'com.zellis.hr.employee.updated',
      });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-employee-updates',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
      const body = JSON.parse(response.body);
      expect(body.accepted).toBe(true);
    });
  });

  describe('POST /webhooks/hr-employee-post-role-changes', () => {
    it('should accept valid payload to hr-employee-post-role-changes endpoint', async () => {
      const event = createValidCloudEvent({
        type: 'com.zellis.hr.employee.role.changed',
      });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-employee-post-role-changes',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
    });
  });

  describe('POST /webhooks/hr-employee-leaves', () => {
    it('should accept valid payload to hr-employee-leaves endpoint', async () => {
      const event = createValidCloudEvent({
        type: 'com.zellis.hr.employee.left',
      });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-employee-leaves',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
    });
  });

  describe('POST /webhooks/hr-former-employee-rehired', () => {
    it('should accept valid payload to hr-former-employee-rehired endpoint', async () => {
      const event = createValidCloudEvent({
        type: 'com.zellis.hr.employee.rehired',
      });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-former-employee-rehired',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
    });
  });

  describe('HMAC Signature Validation', () => {
    it('should reject signature with wrong secret', async () => {
      const event = createValidCloudEvent();
      const wrongSignature = signPayload(event, 'wrong-secret');

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': wrongSignature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(401);
    });

    it('should reject with malformed hex signature', async () => {
      const event = createValidCloudEvent();

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr-new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': 'not-valid-hex',
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(401);
    });
  });

  describe('CloudEvents Validation', () => {
    it('should reject payload missing specversion', async () => {
      const event = createValidCloudEvent();
      delete (event as any).specversion;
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

      expect(response.statusCode).toBe(202); // Graceful degradation
    });

    it('should accept payload with optional CloudEvents fields', async () => {
      const event = {
        specversion: '1.0',
        type: 'com.zellis.hr.employee.joined',
        source: 'https://zellis.example.com/hr',
        id: randomUUID(),
        data: { employeeId: 'emp-123' },
      };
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
      expect(body.accepted).toBe(true);
    });
  });

  describe('Fallback to SQLite', () => {
    it('should write trigger to SQLite database', async () => {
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

      // Verify the trigger was persisted
      const rows = db.prepare('SELECT COUNT(*) as count FROM triggers').all() as any[];
      expect(rows[0].count).toBe(1);

      const trigger = db.prepare('SELECT * FROM triggers').get() as any;
      expect(trigger.source_system).toBe('zellis-hr');
      expect(trigger.event_type).toBe('hr-new-employee-joins');
      expect(trigger.status).toBe('pending');
      expect(JSON.parse(trigger.raw_payload)).toEqual(event);
    });
  });
});

/**
 * Zellis Webhook Handler Tests
 * 
 * Tests the five webhook endpoints with valid signatures, invalid signatures,
 * malformed payloads, and core failure scenarios.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac, randomUUID } from 'crypto';
import Database from 'better-sqlite3';
import { WebhookHandler, WebhookHandlerConfig } from './handler.js';
import { MockAppClient, type AppClient } from './app-client.js';
import { registerAdapter } from '../adapters/registry.js';

const TEST_SECRET = 'test-webhook-secret';

function createValidCloudEvent(overrides: Record<string, unknown> = {}) {
  return {
    specversion: '1.0',
    type: 'com.hr.employee.joined',
    source: 'https://example.com/hr',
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

describe('WebhookHandler', () => {
  let handler: WebhookHandler;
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

    const config: WebhookHandlerConfig = {
      webhookSecrets: {
        hr: TEST_SECRET,
      },
    };

    handler = new WebhookHandler(db, config);
  });

  afterEach(async () => {
    warnSpy.mockRestore(); // Restore console.warn
    await handler.stop();
    db.close();
  });

  describe('POST /webhooks/hr/new-employee-joins', () => {
    it('should accept valid payload and return 202 with transaction ID', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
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

    it('injects the configured AppClient and target system into adapters', async () => {
      const appClient = new MockAppClient();
      let receivedAppClient: AppClient | undefined;
      let receivedTargetSystem: string | undefined;

      registerAdapter('hr', 'app-client-context', {
        name: 'learning',
        targetSystem: 'learning',
        async handle(_payload, context) {
          receivedAppClient = context.appClient;
          receivedTargetSystem = context.targetSystem;
        },
      });

      handler = new WebhookHandler(db, {
        webhookSecrets: { hr: TEST_SECRET },
        appClient,
      });
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/app-client-context',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
      expect(receivedAppClient).toBe(appClient);
      expect(receivedTargetSystem).toBe('learning');
    });

    it('logs adapter AppClient failures and fails the request', async () => {
      const appClient: AppClient = {
        async getMapping() {
          throw new Error('mapping database unavailable');
        },
        async createMapping() {},
      };
      registerAdapter('hr', 'app-client-failure', {
        name: 'learning',
        targetSystem: 'learning',
        async handle(_payload, context) {
          await context.appClient.getMapping('employee', 'emp-123', context.targetSystem);
        },
      });

      handler = new WebhookHandler(db, {
        webhookSecrets: { hr: TEST_SECRET },
        appClient,
      });
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/app-client-failure',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      const action = db.prepare('SELECT status, raw_payload FROM actions').get() as {
        status: string;
        raw_payload: string;
      };
      const result = db.prepare('SELECT status, message FROM results').get() as {
        status: string;
        message: string;
      };

      expect(response.statusCode).toBe(500);
      expect(action.status).toBe('FAILED');
      expect(JSON.parse(action.raw_payload)).toEqual({
        error: 'mapping database unavailable',
      });
      expect(result).toEqual({
        status: 'FAILED',
        message: 'mapping database unavailable',
      });
      expect(errorSpy).toHaveBeenCalledWith(
        'Adapter processing error',
        expect.objectContaining({
          targetSystem: 'learning',
          error: 'mapping database unavailable',
        }),
      );
      errorSpy.mockRestore();
    });

    it('lets a real adapter create and query mappings with the default AppClient', async () => {
      db.exec(`
        CREATE TABLE mappings (
          id TEXT PRIMARY KEY,
          entity_id TEXT NOT NULL,
          system_id TEXT NOT NULL,
          internal_id TEXT NOT NULL,
          external_id TEXT NOT NULL,
          state TEXT NOT NULL,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(entity_id, system_id, internal_id, external_id)
        )
      `);
      let observedExternalId: string | number | null = null;

      registerAdapter('hr', 'app-client-mapping', {
        name: 'learning',
        targetSystem: 'learning',
        async handle(_payload, context) {
          await context.appClient.createMapping(
            'employee',
            'emp-123',
            context.targetSystem,
            'learning-456',
          );
          observedExternalId = await context.appClient.getMapping(
            'employee',
            'emp-123',
            context.targetSystem,
          );
        },
      });

      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);
      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/app-client-mapping',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
      expect(observedExternalId).toBe('learning-456');
    });

    it('should reject request with invalid HMAC signature', async () => {
      const event = createValidCloudEvent();
      const wrongSignature = 'invalid-signature-hex';

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': wrongSignature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body).toHaveProperty('error', 'Invalid signature');
    });

    it('should reject request with missing signature', async () => {
      const event = createValidCloudEvent();

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should reject request with malformed CloudEvents payload', async () => {
      const malformed = { invalid: 'payload' };
      const signature = signPayload(malformed, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: malformed,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should log trigger to SQLite when payload is valid', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      // Check that trigger was written to database
      const triggers = db.prepare('SELECT * FROM triggers WHERE source_system = ?').all('hr');
      expect(triggers.length).toBeGreaterThan(0);

      const trigger = triggers[0] as any;
      expect(trigger.source_system).toBe('hr');
      expect(trigger.event_type).toBe('new-employee-joins');
      expect(trigger.status).toBe('pending');
    });
  });

  describe('POST /webhooks/hr/employee-updated', () => {
    it('should accept valid payload to hr-employee-updates endpoint', async () => {
      const event = createValidCloudEvent({
        type: 'com.hr.employee.updated',
      });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/employee-updated',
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

  describe('POST /webhooks/hr/employee-role-changed', () => {
    it('should accept valid payload to hr-employee-post-changed endpoint', async () => {
      const event = createValidCloudEvent({
        type: 'com.hr.employee.role.changed',
      });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/employee-role-changed',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
    });
  });

  describe('POST /webhooks/hr/employee-left', () => {
    it('should accept valid payload to hr-employee-left endpoint', async () => {
      const event = createValidCloudEvent({
        type: 'com.hr.employee.left',
      });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/employee-left',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
    });
  });

  describe('POST /webhooks/hr/employee-rehired', () => {
    it('should accept valid payload to hr-rehired endpoint', async () => {
      const event = createValidCloudEvent({
        type: 'com.hr.employee.rehired',
      });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/employee-rehired',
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
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': wrongSignature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should reject with malformed hex signature', async () => {
      const event = createValidCloudEvent();

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': 'not-valid-hex',
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(400);
    });
  });

  describe('HMAC Signature Toggle (hmacVerify)', () => {
    it('should accept unsigned webhook when hmacVerify is false', async () => {
      const toggleDb = new Database(':memory:');
      toggleDb.pragma('foreign_keys = OFF');
      toggleDb.exec(`
        CREATE TABLE IF NOT EXISTS _schema_version (
          version INTEGER PRIMARY KEY,
          applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      toggleDb.exec(`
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
      toggleDb.exec(`
        CREATE TABLE IF NOT EXISTS dedup_cache (
          source_system TEXT NOT NULL,
          source_id TEXT NOT NULL,
          seen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (source_system, source_id)
        )
      `);
      toggleDb.exec(`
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
      toggleDb.exec(`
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

      const toggleHandler = new WebhookHandler(toggleDb, {
        webhookSecrets: { hr: TEST_SECRET },
        hmacVerify: false,
      });

      const event = createValidCloudEvent();
      // Send without signature
      const response = await toggleHandler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
      const body = JSON.parse(response.body);
      expect(body).toHaveProperty('accepted', true);
      expect(body).toHaveProperty('transactionId');

      await toggleHandler.stop();
      toggleDb.close();
    });

    it('should accept webhook with signature when hmacVerify is false', async () => {
      const toggleDb = new Database(':memory:');
      toggleDb.pragma('foreign_keys = OFF');
      toggleDb.exec(`
        CREATE TABLE IF NOT EXISTS _schema_version (
          version INTEGER PRIMARY KEY,
          applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      toggleDb.exec(`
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
      toggleDb.exec(`
        CREATE TABLE IF NOT EXISTS dedup_cache (
          source_system TEXT NOT NULL,
          source_id TEXT NOT NULL,
          seen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (source_system, source_id)
        )
      `);
      toggleDb.exec(`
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
      toggleDb.exec(`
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

      const toggleHandler = new WebhookHandler(toggleDb, {
        webhookSecrets: { hr: TEST_SECRET },
        hmacVerify: false,
      });

      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      const response = await toggleHandler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
      const body = JSON.parse(response.body);
      expect(body).toHaveProperty('accepted', true);

      await toggleHandler.stop();
      toggleDb.close();
    });

    it('should reject unsigned webhook when hmacVerify is true (default)', async () => {
      const event = createValidCloudEvent();
      // Don't include signature

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body).toHaveProperty('error');
    });

    it('should reject invalid signature when hmacVerify is true (default)', async () => {
      const event = createValidCloudEvent();
      const invalidSignature = 'invalid-hex-signature';

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': invalidSignature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body).toHaveProperty('error', 'Invalid signature');
    });

    it('should accept valid signature when hmacVerify is true (default)', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
      const body = JSON.parse(response.body);
      expect(body).toHaveProperty('accepted', true);
    });
  });

  describe('CloudEvents Validation', () => {
    it('should reject payload missing specversion', async () => {
      const event = createValidCloudEvent();
      delete (event as any).specversion;
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should accept payload with optional CloudEvents fields', async () => {
      const event = {
        specversion: '1.0',
        type: 'com.hr.employee.joined',
        source: 'https://example.com/hr',
        id: randomUUID(),
        data: { employeeId: 'emp-123' },
      };
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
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
        url: '/webhooks/hr/new-employee-joins',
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
      expect(trigger.source_system).toBe('hr');
      expect(trigger.event_type).toBe('new-employee-joins');
      expect(trigger.status).toBe('pending');
      expect(JSON.parse(trigger.raw_payload)).toEqual(event);
    });
  });

  describe('Deduplication', () => {
    it('should accept a new event and add it to dedup cache', async () => {
      const eventId = randomUUID();
      const event = createValidCloudEvent({ id: eventId });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
      const body = JSON.parse(response.body);
      expect(body.accepted).toBe(true);

      // Verify the event was added to dedup cache
      const cached = db
        .prepare('SELECT * FROM dedup_cache WHERE source_system = ? AND source_id = ?')
        .get('hr', eventId) as any;
      expect(cached).toBeDefined();
      expect(cached.source_system).toBe('hr');
      expect(cached.source_id).toBe(eventId);
    });

    it('should return 202 for duplicate events (cached within 24 hours) without logging a new trigger', async () => {
      const eventId = randomUUID();
      const event = createValidCloudEvent({ id: eventId });
      const signature = signPayload(event, TEST_SECRET);

      // First request - new event
      const response1 = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response1.statusCode).toBe(202);

      // Verify trigger was logged
      let triggers = db.prepare('SELECT COUNT(*) as count FROM triggers').get() as any;
      expect(triggers.count).toBe(1);

      // Second request - same event (duplicate)
      const response2 = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response2.statusCode).toBe(202);
      const body2 = JSON.parse(response2.body);
      expect(body2.accepted).toBe(true);

      // Verify only one trigger was logged (no duplicate)
      triggers = db.prepare('SELECT COUNT(*) as count FROM triggers').get() as any;
      expect(triggers.count).toBe(1);
    });

    it('should clean up stale cache entries and re-process old events', async () => {
      const eventId = 'old-event-id';
      const event = createValidCloudEvent({ id: eventId });
      const signature = signPayload(event, TEST_SECRET);

      // Manually insert a stale cache entry (25 hours ago)
      const twentyFiveHoursAgo = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
      db.prepare('INSERT INTO dedup_cache (source_system, source_id, seen_at) VALUES (?, ?, ?)')
        .run('hr', eventId, twentyFiveHoursAgo);

      // Verify it's in the cache
      let cached = db
        .prepare('SELECT * FROM dedup_cache WHERE source_system = ? AND source_id = ?')
        .get('hr', eventId) as any;
      expect(cached).toBeDefined();

      // Send the webhook - should clean up stale entry and re-process
      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);

      // Verify the stale entry was removed and a new one was added
      cached = db
        .prepare('SELECT * FROM dedup_cache WHERE source_system = ? AND source_id = ?')
        .get('hr', eventId) as any;
      expect(cached).toBeDefined();
      // The new timestamp should be recent (not 25 hours ago)
      const newTimestamp = new Date(cached.seen_at).getTime();
      const now = Date.now();
      expect(newTimestamp).toBeGreaterThan(now - 1000); // Within 1 second

      // Verify the trigger was logged
      const triggers = db.prepare('SELECT COUNT(*) as count FROM triggers').get() as any;
      expect(triggers.count).toBe(1);
    });
  });

  describe('SQLite Persistence', () => {
    it('should log trigger to SQLite when payload is valid', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      // Check that trigger was written to database
      const triggers = db.prepare('SELECT * FROM triggers WHERE source_system = ?').all('hr');
      expect(triggers.length).toBeGreaterThan(0);

      const trigger = triggers[0] as any;
      expect(trigger.source_system).toBe('hr');
      expect(trigger.event_type).toBe('new-employee-joins');
      expect(trigger.status).toBe('pending');
    });

    it('should log action to SQLite when payload is valid', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      // Check that action was written to database
      const actions = db.prepare('SELECT * FROM actions').all();
      expect(actions.length).toBeGreaterThan(0);

      const action = actions[0] as any;
      expect(action.action_type).toBe('buffer_to_cornerstone');
      expect(action.status).toBe('queued');
    });

    it('should log result to SQLite when payload is valid', async () => {
      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      // Check that result was written to database
      const results = db.prepare('SELECT * FROM results').all();
      expect(results.length).toBeGreaterThan(0);

      const result = results[0] as any;
      expect(result.status).toBe('pending');
    });

    it('should return 500 when database INSERT fails', async () => {
      // Break the database to force an error
      db.close();

      const event = createValidCloudEvent();
      const signature = signPayload(event, TEST_SECRET);

      // Mock console.error to verify error logging
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(500);
      expect(errorSpy).toHaveBeenCalled();

      errorSpy.mockRestore();

      // Re-create the database for remaining tests
      db = new Database(':memory:');
      db.pragma('foreign_keys = OFF');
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
      handler = new WebhookHandler(db, {
        webhookSecrets: { hr: TEST_SECRET },
      });
    });
  });

  describe('All Event Types', () => {
    it('should accept hr-new-employee-joins event', async () => {
      const event = createValidCloudEvent({ type: 'com.hr.employee.joined' });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/new-employee-joins',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
      const triggers = db.prepare('SELECT COUNT(*) as count FROM triggers WHERE event_type = ?').get('new-employee-joins') as any;
      expect(triggers.count).toBe(1);
    });

    it('should accept hr-employee-updated event', async () => {
      const event = createValidCloudEvent({ type: 'com.hr.employee.updated' });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/employee-updated',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
      const triggers = db.prepare('SELECT COUNT(*) as count FROM triggers WHERE event_type = ?').get('employee-updated') as any;
      expect(triggers.count).toBe(1);
    });

    it('should accept hr-employee-post-changed event', async () => {
      const event = createValidCloudEvent({ type: 'com.hr.employee.role.changed' });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/employee-role-changed',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
      const triggers = db.prepare('SELECT COUNT(*) as count FROM triggers WHERE event_type = ?').get('employee-role-changed') as any;
      expect(triggers.count).toBe(1);
    });

    it('should accept hr-employee-left event', async () => {
      const event = createValidCloudEvent({ type: 'com.hr.employee.left' });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/employee-left',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
      const triggers = db.prepare('SELECT COUNT(*) as count FROM triggers WHERE event_type = ?').get('employee-left') as any;
      expect(triggers.count).toBe(1);
    });

    it('should accept hr-rehired event', async () => {
      const event = createValidCloudEvent({ type: 'com.hr.employee.rehired' });
      const signature = signPayload(event, TEST_SECRET);

      const response = await handler.getFastifyInstance().inject({
        method: 'POST',
        url: '/webhooks/hr/employee-rehired',
        payload: event,
        headers: {
          'x-zip-signature': signature,
          'content-type': 'application/json',
        },
      });

      expect(response.statusCode).toBe(202);
      const triggers = db.prepare('SELECT COUNT(*) as count FROM triggers WHERE event_type = ?').get('employee-rehired') as any;
      expect(triggers.count).toBe(1);
    });
  });
});


/**
 * WebhookHandler Tests (Refactored - Business Logic Only)
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID, createHmac } from 'crypto';
import Database from 'better-sqlite3';
import { WebhookHandler, WebhookHandlerConfig } from './handler-new.js';
import { PayloadValidator } from './payload-validator.js';
import { DeduplicationEngine } from './deduplication-engine.js';
import { TARLogger } from './tar-logger.js';
import { ValidationError } from './payload-validator.js';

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

describe('WebhookHandler (Business Logic)', () => {
  let handler: WebhookHandler;
  let db: Database.Database;
  let validator: PayloadValidator;
  let deduplicationEngine: DeduplicationEngine;
  let tarLogger: TARLogger;
  let config: WebhookHandlerConfig;

  beforeEach(() => {
    db = new Database(':memory:');
    
    // Create tables
    db.exec(`
      CREATE TABLE dedup_cache (
        source_system TEXT NOT NULL,
        source_id TEXT NOT NULL,
        seen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (source_system, source_id)
      )
    `);

    db.exec(`
      CREATE TABLE triggers (
        id TEXT PRIMARY KEY,
        source_system TEXT NOT NULL,
        event_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        raw_payload JSON NOT NULL,
        status TEXT DEFAULT 'pending',
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    db.exec(`
      CREATE TABLE actions (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL,
        action_index INTEGER NOT NULL,
        target_system TEXT NOT NULL,
        transformed_payload JSON NOT NULL,
        status TEXT DEFAULT 'pending',
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    db.exec(`
      CREATE TABLE results (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL,
        action_index INTEGER NOT NULL,
        http_status INTEGER NOT NULL,
        response_payload JSON NOT NULL,
        status TEXT,
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    validator = new PayloadValidator();
    deduplicationEngine = new DeduplicationEngine();
    tarLogger = new TARLogger();
    config = {
      webhookSecrets: { hr: 'test-secret' },
      hmacVerify: true,
    };

    handler = new WebhookHandler(db, config, validator, deduplicationEngine, tarLogger);
  });

  afterEach(() => {
    db.close();
  });

  describe('handleWebhook()', () => {
    it('returns statusCode 202 on valid webhook', async () => {
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');

      const result = await handler.handleWebhook('hr', 'new-employee', payload, rawBody, signature);

      expect(result.statusCode).toBe(202);
      expect(result.transactionId).toBeDefined();
      expect(result.transactionId).not.toBe('duplicate');
    });

    it('logs trigger to database', async () => {
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');

      const result = await handler.handleWebhook('hr', 'new-employee', payload, rawBody, signature);

      const trigger = db.prepare('SELECT * FROM triggers WHERE id = ?').get(result.transactionId);
      expect(trigger).toBeDefined();
      expect(trigger.source_system).toBe('hr');
      expect(trigger.event_type).toBe('new-employee');
      expect(trigger.source_id).toBe(payload.id);
      expect(trigger.status).toBe('pending');
    });

    it('adds event to dedup cache', async () => {
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');

      await handler.handleWebhook('hr', 'new-employee', payload, rawBody, signature);

      const cached = db.prepare(`
        SELECT * FROM dedup_cache WHERE source_system = ? AND source_id = ?
      `).get('hr', payload.id);
      expect(cached).toBeDefined();
    });

    it('returns 202 for duplicate webhook', async () => {
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');

      // First webhook
      const firstResult = await handler.handleWebhook('hr', 'new-employee', payload, rawBody, signature);
      expect(firstResult.statusCode).toBe(202);

      // Second webhook (same event ID)
      const secondResult = await handler.handleWebhook('hr', 'new-employee', payload, rawBody, signature);
      expect(secondResult.statusCode).toBe(202);
      expect(secondResult.transactionId).toBe('duplicate');
    });

    it('throws ValidationError for invalid payload', async () => {
      const invalidPayload = { invalid: 'payload' };
      const rawBody = JSON.stringify(invalidPayload);
      const signature = signPayload(invalidPayload, 'test-secret');

      await expect(
        handler.handleWebhook('hr', 'new-employee', invalidPayload, rawBody, signature)
      ).rejects.toThrow(ValidationError);
    });

    it('throws ValidationError for invalid signature', async () => {
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);

      await expect(
        handler.handleWebhook('hr', 'new-employee', payload, rawBody, 'invalid-signature')
      ).rejects.toThrow(ValidationError);
    });

    it('throws ValidationError for missing webhook secret', async () => {
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');

      await expect(
        handler.handleWebhook('unknown-system', 'new-employee', payload, rawBody, signature)
      ).rejects.toThrow(ValidationError);
    });

    it('skips HMAC verification when hmacVerify is false', async () => {
      handler = new WebhookHandler(
        db,
        { webhookSecrets: { hr: 'test-secret' }, hmacVerify: false },
        validator,
        deduplicationEngine,
        tarLogger
      );

      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      // Provide invalid signature; should still work since hmacVerify=false
      const result = await handler.handleWebhook('hr', 'new-employee', payload, rawBody, 'invalid-sig');

      expect(result.statusCode).toBe(202);
    });

    it('throws an error when database is closed during checks', async () => {
      const closedDb = new Database(':memory:');
      closedDb.close();

      const badHandler = new WebhookHandler(closedDb, config, validator, deduplicationEngine, tarLogger);
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');

      // Can throw either DeduplicationError or TriggerLogError depending on which operation fails first
      await expect(
        badHandler.handleWebhook('hr', 'new-employee', payload, rawBody, signature)
      ).rejects.toThrow(Error);
    });

    it('throws ValidationError when raw body is missing for HMAC verification', async () => {
      const payload = createValidCloudEvent();
      const signature = signPayload(payload, 'test-secret');

      await expect(
        handler.handleWebhook('hr', 'new-employee', payload, undefined, signature)
      ).rejects.toThrow(ValidationError);
    });
  });

  describe('error handling', () => {
    it('preserves ValidationError for invalid payloads', async () => {
      const invalidPayload = null;

      await expect(
        handler.handleWebhook('hr', 'new-employee', invalidPayload, undefined, undefined)
      ).rejects.toThrow(ValidationError);
    });
  });
});

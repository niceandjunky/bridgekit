// SPDX-License-Identifier: Apache-2.0
/**
 * WebhookHandler Tests (Refactored - Business Logic Only)
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID, createHmac } from 'crypto';
import {
  initializeDatabase,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import { WebhookHandler, WebhookHandlerConfig } from '../../src/webhooks/handler.js';
import { PayloadValidator } from '../../src/webhooks/payload-validator.js';
import {
  DeduplicationEngine,
} from '../../src/webhooks/deduplication-engine.js';
import { TARLogger } from '../../src/webhooks/tar-logger.js';
import { ValidationError } from '../../src/webhooks/payload-validator.js';
import {
  EngineTarPersistenceError,
} from '../../src/persistence/engine-tar.js';

function createValidCloudEvent(overrides: Record<string, unknown> = {}) {
  return {
    specversion: '1.0',
    type: 'com.source.record.joined',
    source: 'https://example.com/source',
    id: randomUUID(),
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    data: {
      recordId: 'rec-123',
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
  let db: DatabaseConnection;
  let validator: PayloadValidator;
  let deduplicationEngine: DeduplicationEngine;
  let tarLogger: TARLogger;
  let config: WebhookHandlerConfig;

  beforeEach(() => {
    db = initializeDatabase(':memory:');

    validator = new PayloadValidator();
    deduplicationEngine = new DeduplicationEngine();
    tarLogger = new TARLogger();
    config = {
      webhookSecrets: { source: 'test-secret' },
      hmacVerify: true,
    };

    handler = new WebhookHandler(db, config, validator, deduplicationEngine, tarLogger);
  });

  afterEach(() => {
    db.close();
  });

  describe('handleWebhook()', () => {
    it('returns statusCode 202 on valid webhook', async () => {
      const preliminaryCheck = vi.spyOn(deduplicationEngine, 'checkDup');
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');

      const result = await handler.handleWebhook('source', 'new-record', payload, rawBody, signature);

      expect(result.statusCode).toBe(202);
      expect(result.transactionId).toBeDefined();
      expect(result.transactionId).not.toBe('duplicate');
      expect(preliminaryCheck).not.toHaveBeenCalled();
    });

    it('logs trigger to database', async () => {
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');

      const result = await handler.handleWebhook('source', 'new-record', payload, rawBody, signature);

      const trigger = db.prepare('SELECT * FROM triggers WHERE id = ?').get<{
        source_system: string;
        event_type: string;
        source_id: string;
        status: string;
      }>(result.transactionId);
      expect(trigger).toBeDefined();
      expect(trigger!.source_system).toBe('source');
      expect(trigger!.event_type).toBe('new-record');
      expect(trigger!.source_id).toBe(payload.id);
      expect(trigger!.status).toBe('pending');
    });

    it('adds event to dedup cache', async () => {
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');

      await handler.handleWebhook('source', 'new-record', payload, rawBody, signature);

      const cached = db.prepare(`
        SELECT * FROM dedup_cache WHERE source_system = ? AND source_id = ?
      `).get('source', payload.id);
      expect(cached).toBeDefined();
    });

    it('returns 202 for duplicate webhook', async () => {
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');

      // First webhook
      const firstResult = await handler.handleWebhook('source', 'new-record', payload, rawBody, signature);
      expect(firstResult.statusCode).toBe(202);

      // Second webhook (same event ID)
      const secondResult = await handler.handleWebhook('source', 'new-record', payload, rawBody, signature);
      expect(secondResult.statusCode).toBe(202);
      expect(secondResult.transactionId).toBe('duplicate');

      const triggerCount = db.prepare(
        'SELECT COUNT(*) AS count FROM triggers WHERE source_system = ? AND source_id = ?'
      ).get('source', payload.id) as { count: number };
      expect(triggerCount.count).toBe(1);
    });

    it('durably accepts only one of two concurrent duplicate webhooks', async () => {
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');
      const acceptEvent = deduplicationEngine.acceptEvent.bind(
        deduplicationEngine,
      );
      let acceptanceAttempts = 0;
      let releaseAcceptances: (() => void) | undefined;
      const bothAccepting = new Promise<void>((resolve) => {
        releaseAcceptances = resolve;
      });
      vi.spyOn(deduplicationEngine, 'acceptEvent').mockImplementation(
        async (...parameters) => {
          acceptanceAttempts += 1;
          if (acceptanceAttempts === 2) {
            releaseAcceptances?.();
          }
          await bothAccepting;
          return acceptEvent(...parameters);
        },
      );

      const results = await Promise.all([
        handler.handleWebhook(
          'source',
          'new-record',
          payload,
          rawBody,
          signature,
        ),
        handler.handleWebhook(
          'source',
          'new-record',
          payload,
          rawBody,
          signature,
        ),
      ]);

      expect(results.map(({ statusCode }) => statusCode)).toEqual([202, 202]);
      expect(
        results.filter(({ transactionId }) => transactionId === 'duplicate'),
      ).toHaveLength(1);
      expect(
        results.filter(({ transactionId }) => transactionId !== 'duplicate'),
      ).toHaveLength(1);
      const triggerCount = db.prepare(
        'SELECT COUNT(*) AS count FROM triggers WHERE source_system = ? AND source_id = ?',
      ).get('source', payload.id) as { count: number };
      expect(triggerCount.count).toBe(1);
    });

    it('rolls back acceptance when the dedup cache write fails', async () => {
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');
      vi.spyOn(db, 'cacheEvent').mockImplementationOnce(() => {
        throw new Error('cache unavailable');
      });

      const failure = handler.handleWebhook(
        'source',
        'new-record',
        payload,
        rawBody,
        signature,
      );
      await expect(failure).rejects.toEqual(expect.objectContaining({
        name: 'DeduplicationError',
        message: 'Failed to add to dedup cache: cache unavailable',
      }));
      const triggerCountAfterFailure = db.prepare(
        'SELECT COUNT(*) AS count FROM triggers WHERE source_system = ? AND source_id = ?',
      ).get('source', payload.id) as { count: number };
      expect(triggerCountAfterFailure.count).toBe(0);

      await expect(
        handler.handleWebhook(
          'source',
          'new-record',
          payload,
          rawBody,
          signature,
        ),
      ).resolves.toMatchObject({ statusCode: 202 });
      const triggerCountAfterRetry = db.prepare(
        'SELECT COUNT(*) AS count FROM triggers WHERE source_system = ? AND source_id = ?',
      ).get('source', payload.id) as { count: number };
      expect(triggerCountAfterRetry.count).toBe(1);
    });

    it('throws ValidationError for invalid payload', async () => {
      const invalidPayload = { invalid: 'payload' };
      const rawBody = JSON.stringify(invalidPayload);
      const signature = signPayload(invalidPayload, 'test-secret');

      await expect(
        handler.handleWebhook('source', 'new-record', invalidPayload, rawBody, signature)
      ).rejects.toThrow(ValidationError);
    });

    it('throws ValidationError for invalid signature', async () => {
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);

      await expect(
        handler.handleWebhook('source', 'new-record', payload, rawBody, 'invalid-signature')
      ).rejects.toThrow(ValidationError);
    });

    it('throws ValidationError for missing webhook secret', async () => {
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');

      await expect(
        handler.handleWebhook('unknown-system', 'new-record', payload, rawBody, signature)
      ).rejects.toThrow(ValidationError);
    });

    it('skips HMAC verification when hmacVerify is false', async () => {
      handler = new WebhookHandler(
        db,
        { webhookSecrets: { source: 'test-secret' }, hmacVerify: false },
        validator,
        deduplicationEngine,
        tarLogger
      );

      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      // Provide invalid signature; should still work since hmacVerify=false
      const result = await handler.handleWebhook('source', 'new-record', payload, rawBody, 'invalid-sig');

      expect(result.statusCode).toBe(202);
    });

    it('throws an Engine TAR error when the acceptance database is closed', async () => {
      const closedDb = initializeDatabase(':memory:');
      closedDb.close();

      const badHandler = new WebhookHandler(closedDb, config, validator, deduplicationEngine, tarLogger);
      const payload = createValidCloudEvent();
      const rawBody = JSON.stringify(payload);
      const signature = signPayload(payload, 'test-secret');

      await expect(
        badHandler.handleWebhook('source', 'new-record', payload, rawBody, signature)
      ).rejects.toThrow(EngineTarPersistenceError);
    });

    it('throws ValidationError when raw body is missing for HMAC verification', async () => {
      const payload = createValidCloudEvent();
      const signature = signPayload(payload, 'test-secret');

      await expect(
        handler.handleWebhook('source', 'new-record', payload, undefined, signature)
      ).rejects.toThrow(ValidationError);
    });
  });

  describe('error handling', () => {
    it('preserves ValidationError for invalid payloads', async () => {
      const invalidPayload = null;

      await expect(
        handler.handleWebhook('source', 'new-record', invalidPayload, undefined, undefined)
      ).rejects.toThrow(ValidationError);
    });
  });
});

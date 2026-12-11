// SPDX-License-Identifier: Apache-2.0
/**
 * Request Orchestrator Tests
 */

import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
  type Mock,
} from 'vitest';
import { randomUUID, createHmac } from 'crypto';
import { FastifyInstance } from 'fastify';
import Fastify from 'fastify';
import { RequestOrchestrator } from '../../src/webhooks/request-orchestrator.js';
import { WebhookHandler } from '../../src/webhooks/handler.js';
import { ValidationError } from '../../src/webhooks/payload-validator.js';
import {
  TriggerLogError,
} from '../../src/persistence/app-persistence-contract.js';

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

describe('RequestOrchestrator', () => {
  let orchestrator: RequestOrchestrator;
  let mockHandler: Mock<WebhookHandler['handleWebhook']>;
  let fastify: FastifyInstance;

  beforeEach(async () => {
    fastify = Fastify();

    mockHandler = vi.fn<WebhookHandler['handleWebhook']>();
    const handler = {
      handleWebhook: mockHandler,
    } as unknown as WebhookHandler;

    orchestrator = new RequestOrchestrator(handler);

    // Register route
    fastify.post('/webhooks/:system/:event', (req, reply) =>
      orchestrator.handleWebhookRequest(req, reply)
    );

    await fastify.ready();
  });

  afterEach(async () => {
    await fastify.close();
  });

  describe('handleWebhookRequest()', () => {
    it('returns 202 on successful webhook', async () => {
      const payload = createValidCloudEvent();
      const transactionId = randomUUID();

      mockHandler.mockResolvedValueOnce({
        transactionId,
        statusCode: 202,
      });

      const response = await fastify.inject({
        method: 'POST',
        url: '/webhooks/source/new-record',
        payload,
      });

      expect(response.statusCode).toBe(202);
      const body = JSON.parse(response.payload);
      expect(body.accepted).toBe(true);
      expect(body.transactionId).toBe(transactionId);
    });

    it('returns 202 for duplicate webhook', async () => {
      mockHandler.mockResolvedValueOnce({
        transactionId: 'duplicate',
        statusCode: 202,
      });

      const response = await fastify.inject({
        method: 'POST',
        url: '/webhooks/source/new-record',
        payload: createValidCloudEvent(),
      });

      expect(response.statusCode).toBe(202);
      const body = JSON.parse(response.payload);
      expect(body.isDuplicate).toBe(true);
    });

    it('returns 400 on ValidationError', async () => {
      mockHandler.mockRejectedValueOnce(
        new ValidationError('Invalid payload')
      );

      const response = await fastify.inject({
        method: 'POST',
        url: '/webhooks/source/new-record',
        payload: createValidCloudEvent(),
      });

      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.payload);
      expect(body.error).toBe('Invalid payload');
    });

    it('returns 500 on TriggerLogError', async () => {
      mockHandler.mockRejectedValueOnce(
        new TriggerLogError('Database insert failed')
      );

      const response = await fastify.inject({
        method: 'POST',
        url: '/webhooks/source/new-record',
        payload: createValidCloudEvent(),
      });

      expect(response.statusCode).toBe(500);
      const body = JSON.parse(response.payload);
      expect(body.error).toBe('Database insert failed');
    });

    it('returns 500 on unknown error', async () => {
      mockHandler.mockRejectedValueOnce(new Error('Unknown error'));

      const response = await fastify.inject({
        method: 'POST',
        url: '/webhooks/source/new-record',
        payload: createValidCloudEvent(),
      });

      expect(response.statusCode).toBe(500);
      const body = JSON.parse(response.payload);
      expect(body.error).toBe('Internal server error');
    });

    it('passes parameters to handler', async () => {
      const payload = createValidCloudEvent();
      mockHandler.mockResolvedValueOnce({
        transactionId: randomUUID(),
        statusCode: 202,
      });

      await fastify.inject({
        method: 'POST',
        url: '/webhooks/source/new-record',
        payload,
      });

      expect(mockHandler).toHaveBeenCalledWith(
        'source', // system
        'new-record', // event
        payload, // payload
        JSON.stringify(payload), // rawBody
        undefined // hmacSignature (not in test request)
      );
    });

    it('passes HMAC signature from X-Zip-Signature header', async () => {
      const payload = createValidCloudEvent();
      const signature = signPayload(payload, 'secret');

      mockHandler.mockResolvedValueOnce({
        transactionId: randomUUID(),
        statusCode: 202,
      });

      await fastify.inject({
        method: 'POST',
        url: '/webhooks/source/new-record',
        payload,
        headers: {
          'x-zip-signature': signature,
        },
      });

      expect(mockHandler).toHaveBeenCalledWith(
        'source',
        'new-record',
        payload,
        JSON.stringify(payload),
        signature
      );
    });
  });
});

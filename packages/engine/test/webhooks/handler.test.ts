// SPDX-License-Identifier: Apache-2.0
import { createHmac, randomUUID } from 'node:crypto';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import {
  WebhookHandler,
  type WebhookHandlerConfig,
} from '../../src/webhooks/handler.js';
import {
  PayloadValidator,
  ValidationError,
} from '../../src/webhooks/payload-validator.js';
import {
  WebhookAcceptanceError,
  type WebhookAcceptor,
} from '../../src/webhooks/webhook-acceptor.js';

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
  return createHmac('sha256', secret)
    .update(JSON.stringify(payload))
    .digest('hex');
}

describe('WebhookHandler (Business Logic)', () => {
  let handler: WebhookHandler;
  let accept: Mock<WebhookAcceptor['accept']>;
  let config: WebhookHandlerConfig;

  beforeEach(() => {
    accept = vi.fn<WebhookAcceptor['accept']>();
    config = {
      webhookSecrets: { source: 'test-secret' },
      hmacVerify: true,
    };
    handler = new WebhookHandler(
      config,
      new PayloadValidator(),
      { accept },
    );
  });

  it('returns an accepted outcome after one acceptance call', async () => {
    const triggerId = randomUUID();
    const payload = createValidCloudEvent();
    accept.mockResolvedValueOnce({ outcome: 'ACCEPTED', triggerId });

    await expect(handler.handleWebhook(
      'source',
      'new-record',
      payload,
      JSON.stringify(payload),
      signPayload(payload, 'test-secret'),
    )).resolves.toEqual({ outcome: 'ACCEPTED', triggerId });

    expect(accept).toHaveBeenCalledOnce();
    expect(accept).toHaveBeenCalledWith({
      sourceSystem: 'source',
      eventType: 'new-record',
      sourceId: payload.id,
      payload,
    });
  });

  it('returns a duplicate outcome without a transaction sentinel', async () => {
    const payload = createValidCloudEvent();
    accept.mockResolvedValueOnce({ outcome: 'DUPLICATE' });

    await expect(handler.handleWebhook(
      'source',
      'new-record',
      payload,
      JSON.stringify(payload),
      signPayload(payload, 'test-secret'),
    )).resolves.toEqual({ outcome: 'DUPLICATE' });

    expect(accept).toHaveBeenCalledOnce();
  });

  it('throws ValidationError and does not accept an invalid payload', async () => {
    const invalidPayload = { invalid: 'payload' };

    await expect(handler.handleWebhook(
      'source',
      'new-record',
      invalidPayload,
      JSON.stringify(invalidPayload),
      signPayload(invalidPayload, 'test-secret'),
    )).rejects.toThrow(ValidationError);
    expect(accept).not.toHaveBeenCalled();
  });

  it('throws ValidationError for an invalid signature before acceptance', async () => {
    const payload = createValidCloudEvent();

    await expect(handler.handleWebhook(
      'source',
      'new-record',
      payload,
      JSON.stringify(payload),
      'invalid-signature',
    )).rejects.toThrow(ValidationError);
    expect(accept).not.toHaveBeenCalled();
  });

  it('throws ValidationError for a missing webhook secret', async () => {
    const payload = createValidCloudEvent();

    await expect(handler.handleWebhook(
      'unknown-system',
      'new-record',
      payload,
      JSON.stringify(payload),
      signPayload(payload, 'test-secret'),
    )).rejects.toThrow(ValidationError);
    expect(accept).not.toHaveBeenCalled();
  });

  it('skips HMAC verification when disabled', async () => {
    const payload = createValidCloudEvent();
    handler = new WebhookHandler(
      { ...config, hmacVerify: false },
      new PayloadValidator(),
      { accept },
    );
    accept.mockResolvedValueOnce({
      outcome: 'ACCEPTED',
      triggerId: randomUUID(),
    });

    await expect(handler.handleWebhook(
      'source',
      'new-record',
      payload,
      JSON.stringify(payload),
      'invalid-signature',
    )).resolves.toMatchObject({ outcome: 'ACCEPTED' });
    expect(accept).toHaveBeenCalledOnce();
  });

  it('preserves acceptance failures', async () => {
    const payload = createValidCloudEvent();
    const failure = new WebhookAcceptanceError('acceptance unavailable');
    accept.mockRejectedValueOnce(failure);

    await expect(handler.handleWebhook(
      'source',
      'new-record',
      payload,
      JSON.stringify(payload),
      signPayload(payload, 'test-secret'),
    )).rejects.toBe(failure);
  });

  it('throws ValidationError when the raw body is missing', async () => {
    const payload = createValidCloudEvent();

    await expect(handler.handleWebhook(
      'source',
      'new-record',
      payload,
      undefined,
      signPayload(payload, 'test-secret'),
    )).rejects.toThrow(ValidationError);
    expect(accept).not.toHaveBeenCalled();
  });
});

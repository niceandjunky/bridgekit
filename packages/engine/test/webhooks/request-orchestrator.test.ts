// SPDX-License-Identifier: Apache-2.0
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  RequestOrchestrator,
} from '../../src/webhooks/request-orchestrator.js';
import { WebhookHandler } from '../../src/webhooks/handler.js';
import { ValidationError } from '../../src/webhooks/payload-validator.js';
import {
  WebhookAcceptanceError,
} from '../../src/webhooks/webhook-acceptor.js';
import type { EngineRuntimeRequest } from '../../src/runtime-host.js';

function validRequest(
  overrides: Partial<EngineRuntimeRequest> = {},
): EngineRuntimeRequest {
  const body = {
    specversion: '1.0',
    type: 'com.source.record.joined',
    source: 'https://example.com/source',
    id: randomUUID(),
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    data: { recordId: 'rec-123' },
  };
  return {
    params: {
      system: 'source',
      event: 'new-record',
    },
    headers: {},
    body,
    rawBody: JSON.stringify(body),
    ...overrides,
  };
}

describe('RequestOrchestrator', () => {
  let orchestrator: RequestOrchestrator;
  let mockHandler: Mock<WebhookHandler['handleWebhook']>;

  beforeEach(() => {
    mockHandler = vi.fn<WebhookHandler['handleWebhook']>();
    const handler = {
      handleWebhook: mockHandler,
    } as Pick<WebhookHandler, 'handleWebhook'>;
    orchestrator = new RequestOrchestrator(handler as WebhookHandler);
  });

  it('returns 202 on successful webhook', async () => {
    const transactionId = randomUUID();
    mockHandler.mockResolvedValueOnce({
      outcome: 'ACCEPTED',
      triggerId: transactionId,
    });

    const response = await orchestrator.handleWebhookRequest(validRequest());

    expect(response).toEqual({
      statusCode: 202,
      body: {
        accepted: true,
        transactionId,
      },
    });
  });

  it('returns 202 for duplicate webhook', async () => {
    mockHandler.mockResolvedValueOnce({
      outcome: 'DUPLICATE',
    });

    const response = await orchestrator.handleWebhookRequest(validRequest());

    expect(response).toEqual({
      statusCode: 202,
      body: {
        accepted: true,
        isDuplicate: true,
      },
    });
  });

  it.each([
    [
      new ValidationError('Invalid payload'),
      400,
      'Invalid payload',
    ],
    [
      new WebhookAcceptanceError('Database insert failed'),
      500,
      'Database insert failed',
    ],
    [
      new Error('Unknown error'),
      500,
      'Internal server error',
    ],
  ])('maps %s to the expected HTTP response', async (
    error,
    statusCode,
    message,
  ) => {
    mockHandler.mockRejectedValueOnce(error);

    const response = await orchestrator.handleWebhookRequest(validRequest());

    expect(response).toEqual({
      statusCode,
      body: { error: message },
    });
  });

  it('passes framework-neutral request values to the handler', async () => {
    const request = validRequest({
      headers: {
        'x-zip-signature': 'signature',
      },
    });
    mockHandler.mockResolvedValueOnce({
      outcome: 'ACCEPTED',
      triggerId: randomUUID(),
    });

    await orchestrator.handleWebhookRequest(request);

    expect(mockHandler).toHaveBeenCalledWith(
      'source',
      'new-record',
      request.body,
      request.rawBody,
      'signature',
    );
  });
});

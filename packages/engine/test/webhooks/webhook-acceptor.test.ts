// SPDX-License-Identifier: Apache-2.0
import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  EngineWebhookAcceptor,
  WebhookAcceptanceError,
  type WebhookAcceptanceInput,
} from '../../src/webhooks/webhook-acceptor.js';
import type { WebhookEngineTar } from '../../src/persistence/engine-tar.js';

const input: WebhookAcceptanceInput = {
  sourceSystem: 'source',
  eventType: 'record-created',
  sourceId: 'event-123',
  payload: { id: 'event-123' },
};

describe('EngineWebhookAcceptor', () => {
  it('creates the Trigger ID and returns it when accepted', async () => {
    const acceptWebhook = vi.fn<WebhookEngineTar['acceptWebhook']>()
      .mockResolvedValue({ outcome: 'ACCEPTED' });
    const acceptor = new EngineWebhookAcceptor(
      { acceptWebhook },
      () => 'trigger-123',
    );

    await expect(acceptor.accept(input)).resolves.toEqual({
      outcome: 'ACCEPTED',
      triggerId: 'trigger-123',
    });
    expect(acceptWebhook).toHaveBeenCalledOnce();
    expect(acceptWebhook).toHaveBeenCalledWith({
      transactionId: 'trigger-123',
      sourceSystem: 'source',
      eventType: 'record-created',
      sourceId: 'event-123',
      rawPayload: input.payload,
    });
  });

  it('returns duplicate without exposing the unused Trigger ID', async () => {
    const acceptWebhook = vi.fn<WebhookEngineTar['acceptWebhook']>()
      .mockResolvedValue({ outcome: 'DUPLICATE' });
    const acceptor = new EngineWebhookAcceptor(
      { acceptWebhook },
      () => 'unused-trigger-id',
    );

    await expect(acceptor.accept(input)).resolves.toEqual({
      outcome: 'DUPLICATE',
    });
  });

  it('normalizes persistence failures and preserves their cause', async () => {
    const cause = new Error('database unavailable');
    const acceptWebhook = vi.fn<WebhookEngineTar['acceptWebhook']>()
      .mockRejectedValue(cause);
    const acceptor = new EngineWebhookAcceptor(
      { acceptWebhook },
      () => 'trigger-123',
    );

    const failure = await acceptor.accept(input).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(WebhookAcceptanceError);
    expect(failure).toEqual(expect.objectContaining({
      name: 'WebhookAcceptanceError',
      message: 'Failed to accept webhook: database unavailable',
      cause,
    }));
  });
});

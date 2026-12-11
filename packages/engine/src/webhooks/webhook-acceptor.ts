// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type {
  AcceptWebhookResult,
  WebhookEngineTar,
} from '../persistence/engine-tar.js';

export interface WebhookAcceptanceInput {
  readonly sourceSystem: string;
  readonly eventType: string;
  readonly sourceId: string;
  readonly payload: unknown;
}

export type WebhookAcceptanceResult =
  | {
      readonly outcome: 'ACCEPTED';
      readonly triggerId: string;
    }
  | {
      readonly outcome: 'DUPLICATE';
    };

export interface WebhookAcceptor {
  accept(input: WebhookAcceptanceInput): Promise<WebhookAcceptanceResult>;
}

export class WebhookAcceptanceError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'WebhookAcceptanceError';
  }
}

export class EngineWebhookAcceptor implements WebhookAcceptor {
  public constructor(
    private readonly tar: WebhookEngineTar,
    private readonly createTriggerId: () => string = randomUUID,
  ) {}

  public async accept(
    input: WebhookAcceptanceInput,
  ): Promise<WebhookAcceptanceResult> {
    try {
      const triggerId = this.createTriggerId();
      const accepted = await this.tar.acceptWebhook({
        transactionId: triggerId,
        sourceSystem: input.sourceSystem,
        eventType: input.eventType,
        sourceId: input.sourceId,
        rawPayload: input.payload,
      });
      return acceptanceResult(triggerId, accepted);
    } catch (error) {
      throw new WebhookAcceptanceError(
        `Failed to accept webhook: ${error instanceof Error
          ? error.message
          : String(error)}`,
        { cause: error },
      );
    }
  }
}

function acceptanceResult(
  triggerId: string,
  accepted: AcceptWebhookResult,
): WebhookAcceptanceResult {
  if (accepted.outcome === 'DUPLICATE') {
    return { outcome: 'DUPLICATE' };
  }
  return { outcome: 'ACCEPTED', triggerId };
}

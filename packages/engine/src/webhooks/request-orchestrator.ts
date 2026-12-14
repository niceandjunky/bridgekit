// SPDX-License-Identifier: Apache-2.0
import { WebhookHandler } from './handler.js';
import { ValidationError } from './payload-validator.js';
import { WebhookAcceptanceError } from './webhook-acceptor.js';
import type {
  EngineRuntimeRequest,
  EngineRuntimeResponse,
} from '../runtime-host.js';

export class RequestOrchestrator {
  constructor(private handler: WebhookHandler) {}

  async handleWebhookRequest(
    request: EngineRuntimeRequest,
  ): Promise<EngineRuntimeResponse> {
    try {
      const { system, event } = request.params;
      const hmacSignature = request.headers['x-zip-signature'];
      const result = await this.handler.handleWebhook(
        system,
        event,
        request.body,
        request.rawBody,
        hmacSignature,
      );

      if (result.outcome === 'DUPLICATE') {
        return {
          statusCode: 202,
          body: { accepted: true, isDuplicate: true },
        };
      }

      return {
        statusCode: 202,
        body: {
          accepted: true,
          transactionId: result.triggerId,
        },
      };
    } catch (error) {
      if (error instanceof ValidationError) {
        return {
          statusCode: 400,
          body: { error: error.message },
        };
      }

      if (error instanceof WebhookAcceptanceError) {
        return {
          statusCode: 500,
          body: { error: error.message },
        };
      }

      return {
        statusCode: 500,
        body: { error: 'Internal server error' },
      };
    }
  }
}

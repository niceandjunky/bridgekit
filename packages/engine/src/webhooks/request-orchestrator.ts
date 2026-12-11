// SPDX-License-Identifier: Apache-2.0
/**
 * Request Orchestrator
 * 
 * Fastify HTTP adapter for webhook handling.
 * Bridges Fastify request/reply objects with business logic.
 * Handles domain exceptions and translates to HTTP status codes.
 */

import { FastifyRequest, FastifyReply } from 'fastify';
import { WebhookHandler } from './handler.js';
import { ValidationError } from './payload-validator.js';
import { TriggerLogError } from
  '../persistence/app-persistence-contract.js';

export class RequestOrchestrator {
  constructor(private handler: WebhookHandler) {}

  /**
   * Handle an incoming webhook request.
   * 
   * Extracts parameters from Fastify request, calls business logic,
   * and translates domain exceptions to HTTP status codes.
   * 
   * @param req - Fastify request object
   * @param reply - Fastify reply object
   */
  async handleWebhookRequest(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    try {
      const { system, event } = req.params as Record<string, string>;
      
      // Extract HMAC signature from headers
      const hmacSignature = req.headers['x-zip-signature'] as string | undefined;
      
      // Raw body for HMAC verification
      // JSON.stringify to match what was computed by client
      const rawBody = JSON.stringify(req.body);

      const result = await this.handler.handleWebhook(
        system,
        event,
        req.body,
        rawBody,
        hmacSignature
      );

      if (result.transactionId === 'duplicate') {
        reply.status(202).send({ accepted: true, isDuplicate: true });
        return;
      }

      reply.status(result.statusCode).send({
        accepted: true,
        transactionId: result.transactionId,
      });
    } catch (error) {
      if (error instanceof ValidationError) {
        reply.status(400).send({ error: error.message });
        return;
      }

      if (error instanceof TriggerLogError) {
        reply.status(500).send({ error: error.message });
        return;
      }

      // Fallback for unknown errors
      reply.status(500).send({ error: 'Internal server error' });
    }
  }
}

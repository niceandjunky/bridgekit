/**
 * Zellis Webhook Handler
 * 
 * Accepts and validates CloudEvents v1.0 payloads from Zellis HR events.
 * Logs triggers to MCP Core with SQLite fallback.
 * Prevents duplicate triggers using (source_system, source_id) deduplication.
 */

import Fastify, { FastifyRequest, FastifyReply } from 'fastify';
import { randomUUID } from 'crypto';
import { DatabaseConnection } from '../db/database.js';
import { CloudEventSchema, ZellisEventTypeSchema } from './schemas.js';
import { validateHMACSignature } from './hmac.js';
import { MCPCoreClient, TriggerLogPayload, ActionLogPayload, ResultLogPayload } from './mcp-client.js';
import { checkDeduplication, addToDeduplicationCache, extractDedupKey } from './deduplication.js';

export interface WebhookConfig {
  zellisSecurity: {
    webhookSecret: string;
  };
  mcp?: {
    coreUrl?: string;
    timeoutMs?: number;
  };
  hmacVerify?: boolean;
}

export class ZellisWebhookHandler {
  private fastify: ReturnType<typeof Fastify>;
  private db: DatabaseConnection;
  private config: WebhookConfig;
  private mcpClient: MCPCoreClient;
  private routesRegistered: boolean = false;

  constructor(db: DatabaseConnection, config: WebhookConfig) {
    this.fastify = Fastify();
    this.db = db;
    this.config = config;
    this.mcpClient = new MCPCoreClient(config.mcp?.coreUrl, config.mcp?.timeoutMs);
  }

  private registerRoutes(): void {
    if (this.routesRegistered) {
      return;
    }

    // Define the five Zellis webhook endpoints
    const eventTypes = [
      'hr-new-employee-joins',
      'hr-employee-updated',
      'hr-employee-post-changed',
      'hr-employee-left',
      'hr-rehired',
    ];

    for (const eventType of eventTypes) {
      const path = `/webhooks/${eventType}`;
      this.fastify.post(path, { bodyLimit: 1048576 }, async (request: FastifyRequest, reply: FastifyReply) => {
        return this.handleWebhook(eventType, request, reply);
      });
    }

    this.routesRegistered = true;
  }

  private async handleWebhook(
    eventType: string,
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> {
    try {
      // 1. Validate HMAC signature against raw request body (if HMAC_VERIFY is enabled)
      const hmacVerifyEnabled = this.config.hmacVerify !== false; // Default to true
      if (hmacVerifyEnabled) {
        const signature = request.headers['x-zip-signature'] as string | undefined;
        // Use JSON.stringify for consistency - the HMAC is computed on request body as sent
        const rawBody = JSON.stringify(request.body);

        if (!validateHMACSignature(rawBody, signature, this.config.zellisSecurity.webhookSecret)) {
          reply.status(400).send({ error: 'Invalid signature' });
          return;
        }
      }

      // 2. Validate CloudEvents v1.0 payload
      const payloadResult = CloudEventSchema.safeParse(request.body);
      if (!payloadResult.success) {
        reply.status(400).send({ error: 'Invalid CloudEvents payload' });
        return;
      }
      const payload = payloadResult.data;

      // 3. Validate event type matches endpoint
      const eventTypeResult = ZellisEventTypeSchema.safeParse(eventType);
      if (!eventTypeResult.success) {
        reply.status(400).send({ error: 'Invalid event type' });
        return;
      }

      // 4. Extract dedup key and check for duplicates
      const dedupKey = extractDedupKey('hr', payload);
      const dedupResult = checkDeduplication(this.db, dedupKey.sourceSystem, dedupKey.sourceId);

      if (dedupResult.isDuplicate) {
        // Event was seen recently - return 202 without logging
        reply.status(202).send({ accepted: true });
        return;
      }

      // 5. Generate transaction ID and log trigger
      const transactionId = randomUUID();
      const triggerPayload: TriggerLogPayload = {
        transactionId,
        sourceSystem: 'hr',
        eventType: eventType,
        rawPayload: payload,
      };

      // 6. Add to dedup cache before logging
      addToDeduplicationCache(this.db, dedupKey.sourceSystem, dedupKey.sourceId);

      // TAR sequence: Trigger -> Action -> Result
      
      // 7. Log Trigger to Core (or SQLite fallback)
      await this.mcpClient.logTrigger(triggerPayload, this.db);

      // 8. Log Action (mock/buffer) after deduplication passes
      const actionPayload: ActionLogPayload = {
        transactionId,
        actionType: 'buffer_to_cornerstone',
        status: 'queued',
      };
      const actionResult = await this.mcpClient.logAction(actionPayload, this.db);

      // 9. Log Result based on Action logging outcome
      const resultPayload: ResultLogPayload = {
        transactionId,
        actionId: actionResult.actionId,
        status: actionResult.loggedToCore ? 'success' : 'buffered',
        message: actionResult.loggedToCore
          ? 'Action logged to Core successfully'
          : 'Action logged to SQLite (Core unreachable)',
      };
      await this.mcpClient.logResult(resultPayload, this.db);

      // 10. Return 202 Accepted
      reply.status(202).send({ accepted: true, transactionId });
    } catch (error) {
      console.error('Webhook processing error', {
        eventType,
        error: error instanceof Error ? error.message : String(error),
      });

      // Return 202 anyway (graceful degradation for unexpected errors)
      reply.status(202).send({ accepted: true });
    }
  }

  /**
   * Start the webhook server
   */
  async start(port: number = 3000, host: string = '0.0.0.0'): Promise<void> {
    this.registerRoutes();
    await this.fastify.listen({ port, host });
    console.log(`Zellis webhook server listening on ${host}:${port}`);
  }

  /**
   * Stop the webhook server
   */
  async stop(): Promise<void> {
    await this.fastify.close();
  }

  /**
   * Get the Fastify instance for testing.
   * Automatically registers routes on first access.
   */
  getFastifyInstance(): ReturnType<typeof Fastify> {
    this.registerRoutes();
    return this.fastify;
  }
}

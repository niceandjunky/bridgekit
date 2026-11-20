/**
 * Zellis Webhook Handler
 * 
 * Accepts and validates CloudEvents v1.0 payloads from Zellis HR events.
 * Logs triggers to MCP Core with SQLite fallback.
 */

import Fastify, { FastifyRequest, FastifyReply } from 'fastify';
import { randomUUID } from 'crypto';
import { DatabaseConnection } from '../db/database.js';
import { CloudEventSchema, ZellisEventTypeSchema } from './schemas.js';
import { validateHMACSignature } from './hmac.js';
import { MCPCoreClient, TriggerLogPayload } from './mcp-client.js';

export interface WebhookConfig {
  zellisSecurity: {
    webhookSecret: string;
  };
  mcp?: {
    coreUrl?: string;
    timeoutMs?: number;
  };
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
      'hr-employee-updates',
      'hr-employee-post-role-changes',
      'hr-employee-leaves',
      'hr-former-employee-rehired',
    ];

    for (const eventType of eventTypes) {
      const path = `/webhooks/${eventType}`;
      this.fastify.post(path, async (request: FastifyRequest, reply: FastifyReply) => {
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
      // 1. Validate HMAC signature
      const signature = request.headers['x-zip-signature'] as string | undefined;
      const rawBody = JSON.stringify(request.body);

      if (!validateHMACSignature(rawBody, signature, this.config.zellisSecurity.webhookSecret)) {
        reply.status(401).send({ error: 'Invalid signature' });
        return;
      }

      // 2. Validate CloudEvents v1.0 payload
      const payload = CloudEventSchema.parse(request.body);

      // 3. Validate event type matches endpoint
      const eventTypeResult = ZellisEventTypeSchema.safeParse(eventType);
      if (!eventTypeResult.success) {
        reply.status(400).send({ error: 'Invalid event type' });
        return;
      }

      // 4. Generate transaction ID and log trigger
      const transactionId = randomUUID();
      const triggerPayload: TriggerLogPayload = {
        transactionId,
        sourceSystem: 'zellis-hr',
        eventType: eventType,
        rawPayload: payload,
      };

      // 5. Attempt to log to Core, with SQLite fallback
      await this.mcpClient.logTrigger(triggerPayload, this.db);

      // 6. Return 202 Accepted
      reply.status(202).send({ accepted: true, transactionId });
    } catch (error) {
      console.error('Webhook processing error', {
        eventType,
        error: error instanceof Error ? error.message : String(error),
      });

      // Return 202 anyway (graceful degradation)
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

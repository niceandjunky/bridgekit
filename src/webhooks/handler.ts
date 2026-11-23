/**
 * Generic Webhook Handler
 * 
 * Accepts and validates CloudEvents v1.0 payloads from any system.
 * Logs triggers directly to SQLite (no synchronous Core RPC).
 * Prevents duplicate triggers using (source_system, source_id) deduplication.
 * Routes to domain-specific adapters based on (system, event) pair.
 */

import Fastify, { FastifyRequest, FastifyReply } from 'fastify';
import { randomUUID } from 'crypto';
import { DatabaseConnection } from '../db/database.js';
import { CloudEventSchema, EventTypeSchema } from './schemas.js';
import { validateHMACSignature } from './hmac.js';
import { checkDeduplication, addToDeduplicationCache, extractDedupKey } from './deduplication.js';
import { AppDatabaseClient, type AppClient } from './app-client.js';
import { findAdapters } from '../adapters/registry.js';

export interface WebhookHandlerConfig {
  webhookSecrets: Record<string, string>;
  hmacVerify?: boolean;
  appClient?: AppClient;
}

export class WebhookHandler {
  private fastify: ReturnType<typeof Fastify>;
  private db: DatabaseConnection;
  private config: WebhookHandlerConfig;
  private appClient: AppClient;
  private routesRegistered: boolean = false;

  constructor(db: DatabaseConnection, config: WebhookHandlerConfig) {
    this.fastify = Fastify();
    this.db = db;
    this.config = config;
    this.appClient = config.appClient ?? new AppDatabaseClient(db);
  }

  private registerRoutes(): void {
    if (this.routesRegistered) {
      return;
    }

    // Generic catch-all route: /webhooks/{system}/{event}
    this.fastify.post(
      '/webhooks/:system/:event',
      { bodyLimit: 1048576 },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const { system, event } = request.params as Record<string, string>;
        return this.handleWebhook(system, event, request, reply);
      }
    );

    this.routesRegistered = true;
  }

  private async handleWebhook(
    system: string,
    event: string,
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> {
    try {
      // 1. Get the secret for this system
      const secret = this.config.webhookSecrets[system];
      
      // 2. Validate HMAC signature against raw request body (if HMAC_VERIFY is enabled)
      const hmacVerifyEnabled = this.config.hmacVerify !== false; // Default to true
      if (hmacVerifyEnabled) {
        // If no secret is configured for this system, reject
        if (!secret) {
          reply.status(401).send({ error: 'Webhook secret not configured for system' });
          return;
        }

        const signature = request.headers['x-zip-signature'] as string | undefined;
        // Use JSON.stringify for consistency - the HMAC is computed on request body as sent
        const rawBody = JSON.stringify(request.body);

        if (!validateHMACSignature(rawBody, signature, secret)) {
          reply.status(400).send({ error: 'Invalid signature' });
          return;
        }
      }

      // 3. Validate CloudEvents v1.0 payload
      const payloadResult = CloudEventSchema.safeParse(request.body);
      if (!payloadResult.success) {
        reply.status(400).send({ error: 'Invalid CloudEvents payload' });
        return;
      }
      const payload = payloadResult.data;

      // 4. Validate event type format
      const eventTypeResult = EventTypeSchema.safeParse(event);
      if (!eventTypeResult.success) {
        reply.status(400).send({ error: 'Invalid event type' });
        return;
      }

      // 5. Extract dedup key and check for duplicates
      const dedupKey = extractDedupKey(system, payload);
      const dedupResult = checkDeduplication(this.db, dedupKey.sourceSystem, dedupKey.sourceId);

      if (dedupResult.isDuplicate) {
        // Event was seen recently - return 202 without logging
        reply.status(202).send({ accepted: true });
        return;
      }

      // 6. Generate transaction ID
      const transactionId = randomUUID();

      // 7. Write directly to SQLite tables (no Core RPC calls)
      // TAR sequence: Trigger -> Action -> Result

      // Insert trigger
      this.db.prepare(`
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload, status
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        transactionId,
        system,
        event,
        dedupKey.sourceId,
        JSON.stringify(payload),
        'pending'
      );

      // Add to dedup cache
      addToDeduplicationCache(this.db, dedupKey.sourceSystem, dedupKey.sourceId);

      // Insert action
      const actionId = randomUUID();
      this.db.prepare(`
        INSERT INTO actions (
          id, transaction_id, action_type, status
        ) VALUES (?, ?, ?, ?)
      `).run(
        actionId,
        transactionId,
        'buffer_to_cornerstone',
        'queued'
      );

      // Insert result
      const resultId = randomUUID();
      this.db.prepare(`
        INSERT INTO results (
          id, transaction_id, action_id, status, message
        ) VALUES (?, ?, ?, ?, ?)
      `).run(
        resultId,
        transactionId,
        actionId,
        'pending',
        'Queued for processing'
      );

      const adapters = findAdapters(system, event);
      for (const adapter of adapters) {
        const targetSystem = adapter.targetSystem ?? adapter.name;
        try {
          await adapter.handle(payload, {
            system,
            event,
            transactionId,
            appClient: this.appClient,
            targetSystem,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.db.prepare(`
            UPDATE actions
            SET status = ?, raw_payload = ?
            WHERE id = ?
          `).run(
            'FAILED',
            JSON.stringify({ error: message }),
            actionId,
          );
          this.db.prepare(`
            UPDATE results
            SET status = ?, message = ?, raw_payload = ?
            WHERE id = ?
          `).run(
            'FAILED',
            message,
            JSON.stringify({ error: message }),
            resultId,
          );
          console.error('Adapter processing error', {
            system,
            event,
            transactionId,
            targetSystem,
            error: message,
          });
          throw error;
        }
      }

      // 8. Return 202 Accepted immediately
      reply.status(202).send({ accepted: true, transactionId });
    } catch (error) {
      console.error('Webhook processing error', {
        system,
        event,
        error: error instanceof Error ? error.message : String(error),
      });

      // Return 500 on database insert errors
      reply.status(500).send({ error: 'Failed to process webhook' });
    }
  }

  /**
   * Start the webhook server
   */
  async start(port: number = 3000, host: string = '0.0.0.0'): Promise<void> {
    this.registerRoutes();
    await this.fastify.listen({ port, host });
    console.log(`Webhook server listening on ${host}:${port}`);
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

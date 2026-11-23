/**
 * Webhook Handler
 * 
 * Business logic orchestrator for webhook ingestion.
 * Pure business logic; no Fastify dependency; testable in isolation.
 * 
 * Flow:
 * 1. Validate CloudEvents payload and event type
 * 2. Verify HMAC signature (if enabled)
 * 3. Check for duplicates
 * 4. Log Trigger to SQLite (status: pending)
 * 5. Add to dedup cache
 * 6. Return { transactionId, statusCode: 202 }
 */

import { randomUUID } from 'crypto';
import Database from 'better-sqlite3';
import { validateHMACSignature } from './hmac.js';
import { PayloadValidator, ValidationError } from './payload-validator.js';
import { DeduplicationEngine } from './deduplication-engine.js';
import { TARLogger } from './tar-logger.js';
import { AppDatabaseClient, type AppClient } from './app-client.js';
import { findAdapters } from '../adapters/registry.js';

export interface WebhookHandlerConfig {
  webhookSecrets: Record<string, string>;
  hmacVerify?: boolean;
  appClient?: AppClient;
}

export interface WebhookResult {
  transactionId: string;
  statusCode: number;
}

export class WebhookHandler {
  private appClient: AppClient;

  constructor(
    private db: Database.Database,
    private config: WebhookHandlerConfig,
    private validator: PayloadValidator,
    private deduplicationEngine: DeduplicationEngine,
    private tarLogger: TARLogger
  ) {
    this.appClient = config.appClient ?? new AppDatabaseClient(db);
  }

  /**
   * Handle an incoming webhook.
   * 
   * @param system - The source system (e.g., 'hr')
   * @param event - The event type (e.g., 'new-employee-joins')
   * @param payload - The CloudEvents payload
   * @param rawBody - The raw request body (for HMAC verification)
   * @param hmacSignature - The HMAC signature from request header
   * @returns WebhookResult with transaction ID and 202 status code
   * @throws ValidationError for invalid payloads or signatures
   * @throws TriggerLogError for database errors
   */
  async handleWebhook(
    system: string,
    event: string,
    payload: unknown,
    rawBody?: string,
    hmacSignature?: string
  ): Promise<WebhookResult> {
    // 1. Validate payload
    const validatedPayload = this.validator.validate(payload);
    this.validator.validateEventType(event);

    // 2. HMAC verification (if enabled)
    const hmacVerifyEnabled = this.config.hmacVerify !== false;
    if (hmacVerifyEnabled) {
      const secret = this.config.webhookSecrets[system];
      if (!secret) {
        throw new ValidationError('Webhook secret not configured for system');
      }

      // If hmacSignature is not provided, extract from X-Zip-Signature header equivalent
      // rawBody is used for signature verification
      if (!rawBody) {
        throw new ValidationError('Raw body required for HMAC verification');
      }

      if (!hmacSignature || !validateHMACSignature(rawBody, hmacSignature, secret)) {
        throw new ValidationError('Invalid signature');
      }
    }

    // 3. Extract dedup key and check for duplicates
    const sourceId = validatedPayload.id;
    const dedupResult = this.deduplicationEngine.checkDup(this.db, system, sourceId);

    if (dedupResult.isDuplicate) {
      return { transactionId: 'duplicate', statusCode: 202 };
    }

    // 4. Generate transaction ID and log trigger
    const transactionId = randomUUID();
    this.tarLogger.logTrigger(
      this.db,
      transactionId,
      system,
      event,
      sourceId,
      validatedPayload
    );

    // 5. Add to dedup cache
    this.deduplicationEngine.addToCache(this.db, system, sourceId);

    const adapters = findAdapters(system, event);
    for (const [actionIndex, adapter] of adapters.entries()) {
      const targetSystem = adapter.targetSystem ?? adapter.name;
      this.tarLogger.logAction(
        this.db,
        transactionId,
        actionIndex,
        targetSystem,
        validatedPayload,
      );

      try {
        await adapter.handle(validatedPayload, {
          system,
          event,
          transactionId,
          appClient: this.appClient,
          targetSystem,
        });
        this.tarLogger.logResult(
          this.db,
          transactionId,
          actionIndex,
          200,
          { adapter: adapter.name, targetSystem },
          'SUCCESS',
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.tarLogger.logResult(
          this.db,
          transactionId,
          actionIndex,
          500,
          { error: message },
          'FAILED',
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

    return { transactionId, statusCode: 202 };
  }
}

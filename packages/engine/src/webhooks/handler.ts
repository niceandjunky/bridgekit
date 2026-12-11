// SPDX-License-Identifier: Apache-2.0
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
import type {
  AppPersistence,
  AsyncAppPersistence,
} from '../persistence/app-persistence-contract.js';
import { validateHMACSignature } from './hmac.js';
import { PayloadValidator, ValidationError } from './payload-validator.js';
import { DeduplicationEngine } from './deduplication-engine.js';
import { TARLogger } from './tar-logger.js';

export interface WebhookHandlerConfig {
  webhookSecrets: Record<string, string>;
  hmacVerify?: boolean;
}

export interface WebhookResult {
  transactionId: string;
  statusCode: number;
}

export class WebhookHandler {
  constructor(
    private db: AppPersistence | AsyncAppPersistence,
    private config: WebhookHandlerConfig,
    private validator: PayloadValidator,
    private deduplicationEngine: DeduplicationEngine,
    private tarLogger: TARLogger
  ) {}

  /**
   * Handle an incoming webhook. Validates, dedupes, and logs the Trigger; adapter
   * dispatch happens later in the TriggerProcessor.
   *
   * @param system - The source system (e.g., 'source-system')
   * @param event - The event type (e.g., 'record-created')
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
    const dedupResult = await this.deduplicationEngine.checkDup(
      this.db,
      system,
      sourceId,
    );

    if (dedupResult.isDuplicate) {
      return { transactionId: 'duplicate', statusCode: 202 };
    }

    // 4. Atomically persist the Trigger and its deduplication entry
    const transactionId = randomUUID();
    const accepted = await this.deduplicationEngine.acceptEvent(
      this.db,
      this.tarLogger,
      transactionId,
      system,
      event,
      sourceId,
      validatedPayload
    );

    if (!accepted) {
      return { transactionId: 'duplicate', statusCode: 202 };
    }

    return { transactionId, statusCode: 202 };
  }
}

import type Database from 'better-sqlite3';
import { ZodError } from 'zod';
import {
  findAdapters,
  type MappingIntent,
  type TargetOperation,
  type TransformedOperation,
  type WebhookAdapter,
  type WebhookAdapterContext,
  type WebhookTrigger,
} from '../adapters/registry.js';
import { AppClientError, type AppClient } from './app-client.js';
import { TARLogger } from './tar-logger.js';
import type { LearningClient } from '../targets/learning-client.js';
import { config } from '../env.js';
import { isSuccessHttpStatus } from '../targets/http-status.js';

export interface DeliveryRequest {
  targetSystem: string;
  operation: TargetOperation;
  targetId?: string;
  payload: unknown;
  idempotencyKey: string;
}

export interface DeliveryResponse {
  httpStatus: number;
  body: unknown;
  externalId?: string;
}

export type DeliveryFn = (request: DeliveryRequest) => Promise<DeliveryResponse>;

/**
 * Thrown by a DeliveryFn. `ambiguous` is true when the request may have reached
 * the target system; any other delivery error is treated as ambiguous.
 */
export class DeliveryError extends Error {
  public constructor(message: string, public readonly ambiguous: boolean) {
    super(message);
    this.name = 'DeliveryError';
  }
}

export interface TriggerProcessorOptions {
  appClient: AppClient;
  deliver?: DeliveryFn;
  learningClient?: LearningClient;
  tarLogger?: TARLogger;
  claimTimeoutMs?: number;
  batchSize?: number;
  now?: () => Date;
}

/** Persisted in `results.response_payload` so a mapping-only retry needs no re-delivery. */
interface ResultState {
  targetSystem: string;
  mappingIntent?: MappingIntent;
  body?: unknown;
}

type AdapterOutcome = 'SUCCESS' | 'FAILED' | 'RETRY_PENDING';

type FailureCategory =
  | 'TRANSFORMATION'
  | 'APP_CLIENT'
  | 'DELIVERY'
  | 'MAPPING_PERSISTENCE'
  | 'INTERNAL';

const DEFAULT_CLAIM_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 25;

/**
 * Deliver to a target system. With MOCK_OUTBOUND=true the call is short-circuited
 * and a simulated 200 is returned. Without a configured client, delivery fails.
 */
function createDefaultDeliver(
  learningClient?: LearningClient,
  mockOutbound = false,
): DeliveryFn {
  return async ({ targetSystem, operation, targetId, payload, idempotencyKey }) => {
    if (targetSystem === 'learning' && learningClient) {
      if (operation === 'createEmployee') {
        return learningClient.createEmployee(payload, idempotencyKey);
      }
      if (!targetId) {
        throw new DeliveryError(
          'Learning employee update requires a resolved target identifier',
          false,
        );
      }
      return learningClient.updateEmployee(targetId, payload, idempotencyKey);
    }
    if (mockOutbound) {
      return {
        httpStatus: 200,
        body: { mock: true, targetSystem },
        externalId: `mock-${idempotencyKey}`,
      };
    }
    throw new DeliveryError(
      `No delivery client configured for target system ${targetSystem}`,
      false,
    );
  };
}

function formatSqlTimestamp(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function appClientFailureOutcome(
  error: unknown,
): 'FAILED' | 'RETRY_PENDING' {
  return error instanceof AppClientError &&
    error.reason === 'DATABASE_UNAVAILABLE'
    ? 'RETRY_PENDING'
    : 'FAILED';
}

/**
 * Processes pending Triggers asynchronously. For each matched Adapter it records
 * an Action, delivers the operation, persists the mapping intent, and records a
 * current-state Result. A failure in one Adapter does not stop the others.
 */
export class TriggerProcessor {
  private readonly tarLogger: TARLogger;
  private readonly deliver: DeliveryFn;
  private readonly claimTimeoutMs: number;
  private readonly batchSize: number;
  private readonly now: () => Date;

  public constructor(
    private readonly db: Database.Database,
    private readonly options: TriggerProcessorOptions,
  ) {
    this.tarLogger = options.tarLogger ?? new TARLogger();
    this.deliver = options.deliver ?? createDefaultDeliver(
      options.learningClient,
      config.mockOutbound === 'true',
    );
    this.claimTimeoutMs = options.claimTimeoutMs ?? DEFAULT_CLAIM_TIMEOUT_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Claim and process pending Triggers, including Triggers whose processing claim
   * went stale. Returns the number of Triggers this call processed.
   */
  public async processPending(): Promise<number> {
    const staleBefore = formatSqlTimestamp(
      new Date(this.now().getTime() - this.claimTimeoutMs),
    );
    const candidates = this.tarLogger.listPendingTriggers(
      this.db,
      staleBefore,
      this.batchSize,
    );

    let processed = 0;
    for (const candidate of candidates) {
      if (!this.tarLogger.claimTrigger(this.db, candidate.id, staleBefore)) {
        continue;
      }
      try {
        await this.processTrigger(candidate);
        processed += 1;
      } catch (error) {
        console.error(`[trigger-processor] FAILED to process trigger ${candidate.id}; releasing claim for retry`, error);
        this.releaseClaim(candidate.id);
      }
    }
    return processed;
  }

  /** Returns a claimed Trigger to `pending` so the next run retries it without waiting for the claim timeout. */
  private releaseClaim(transactionId: string): void {
    try {
      this.tarLogger.updateTriggerStatus(this.db, transactionId, 'pending');
    } catch (error) {
      console.error(`[trigger-processor] Could not release claim for trigger ${transactionId}`, error);
    }
  }

  private async processTrigger(candidate: {
    id: string;
    source_system: string;
    event_type: string;
    raw_payload: string;
  }): Promise<void> {
    const trigger: WebhookTrigger = {
      transactionId: candidate.id,
      system: candidate.source_system,
      event: candidate.event_type,
      payload: JSON.parse(candidate.raw_payload) as unknown,
    };

    const matched = findAdapters(trigger.system, trigger.event);
    let retryPending = false;
    for (const { adapter, actionIndex } of matched) {
      let outcome: AdapterOutcome;
      try {
        outcome = await this.processAdapter(trigger, adapter, actionIndex);
      } catch (error) {
        console.error(
          `[trigger-processor] FAILED to persist adapter ${adapter.name} for trigger ${trigger.transactionId}`,
          error,
        );
        outcome = 'RETRY_PENDING';
      }
      if (outcome === 'RETRY_PENDING') {
        retryPending = true;
      }
    }

    this.tarLogger.updateTriggerStatus(this.db, trigger.transactionId, retryPending ? 'pending' : 'processed');
  }

  private async processAdapter(
    trigger: WebhookTrigger,
    adapter: WebhookAdapter,
    actionIndex: number,
  ): Promise<AdapterOutcome> {
    const context: WebhookAdapterContext = {
      transactionId: trigger.transactionId,
      system: trigger.system,
      event: trigger.event,
      actionIndex,
      targetSystem: adapter.targetSystem,
      appClient: this.options.appClient,
    };

    const stored = this.tarLogger.loadResult(
      this.db,
      trigger.transactionId,
      actionIndex,
    );
    if (stored?.status === 'SUCCESS' || stored?.status === 'FAILED') {
      return stored.status;
    }
    if (stored?.status === 'RETRY_PENDING') {
      const state = this.parseState(stored.response_payload);
      if (state?.mappingIntent) {
        return await this.persistMapping(trigger, actionIndex, state, stored.http_status);
      }
    }

    let prepared: unknown;
    try {
      prepared = await adapter.prepare(trigger, context);
    } catch (error) {
      const category = error instanceof AppClientError
        ? 'APP_CLIENT'
        : error instanceof ZodError
          ? 'TRANSFORMATION'
          : 'INTERNAL';
      const outcome = appClientFailureOutcome(error);
      return this.failBeforeDelivery(
        trigger,
        adapter,
        actionIndex,
        category,
        error,
        outcome,
      );
    }

    let operation: TransformedOperation;
    try {
      operation = adapter.transform(trigger, prepared, context);
    } catch (error) {
      return this.failBeforeDelivery(trigger, adapter, actionIndex, 'TRANSFORMATION', error);
    }

    try {
      this.tarLogger.logAction(
        this.db,
        trigger.transactionId,
        actionIndex,
        adapter.targetSystem,
        operation.payload,
      );
    } catch (error) {
      return this.failBeforeDelivery(
        trigger,
        adapter,
        actionIndex,
        'INTERNAL',
        error,
      );
    }

    let response: DeliveryResponse;
    try {
      response = await this.deliver({
        targetSystem: adapter.targetSystem,
        operation: operation.operation,
        ...(operation.operation === 'updateEmployee'
          ? { targetId: operation.targetId }
          : {}),
        payload: operation.payload,
        idempotencyKey: `${trigger.transactionId}#${actionIndex}`,
      });
    } catch (error) {
      const ambiguous = !(error instanceof DeliveryError) || error.ambiguous;
      return this.fail(
        trigger,
        actionIndex,
        'DELIVERY',
        ambiguous
          ? `AMBIGUOUS: ${errorMessage(error)}`
          : error,
        null,
        ambiguous ? 'RETRY_PENDING' : 'FAILED',
      );
    }

    if (!isSuccessHttpStatus(response.httpStatus)) {
      return this.fail(
        trigger,
        actionIndex,
        'DELIVERY',
        `target responded with HTTP ${response.httpStatus}`,
        response.httpStatus,
        response.httpStatus >= 500 && response.httpStatus <= 599
          ? 'RETRY_PENDING'
          : 'FAILED',
      );
    }

    if (!operation.mappingIntent) {
      this.tarLogger.logResult(
        this.db,
        trigger.transactionId,
        actionIndex,
        response.httpStatus,
        response.body,
        'SUCCESS',
      );
      return 'SUCCESS';
    }

    return await this.persistMapping(
      trigger,
      actionIndex,
      {
        targetSystem: adapter.targetSystem,
        mappingIntent: {
          ...operation.mappingIntent,
          externalId: operation.mappingIntent.externalId ?? response.externalId,
        },
        body: response.body,
      },
      response.httpStatus,
    );
  }

  private async persistMapping(
    trigger: WebhookTrigger,
    actionIndex: number,
    state: ResultState,
    httpStatus: number | null,
  ): Promise<AdapterOutcome> {
    const intent = state.mappingIntent;
    if (!intent) {
      throw new Error('persistMapping requires a mapping intent');
    }
    if (!intent.externalId) {
      this.tarLogger.logResult(
        this.db,
        trigger.transactionId,
        actionIndex,
        httpStatus,
        state,
        'FAILED',
        'DELIVERY: target response did not provide an external identifier',
      );
      return 'FAILED';
    }
    try {
      await this.options.appClient.createMapping(
        intent.entityId,
        intent.internalId,
        intent.targetSystem,
        intent.externalId,
      );
    } catch (error) {
      const outcome = appClientFailureOutcome(error);
      this.tarLogger.logResult(
        this.db,
        trigger.transactionId,
        actionIndex,
        httpStatus,
        state,
        outcome,
        `MAPPING_PERSISTENCE: ${errorMessage(error)}`,
      );
      return outcome;
    }

    this.tarLogger.logResult(this.db, trigger.transactionId, actionIndex, httpStatus, state, 'SUCCESS');
    return 'SUCCESS';
  }

  /**
   * Records a failure before any outbound request. An Action with a null payload is
   * logged first so Core ships the failed Result with its Action.
   */
  private failBeforeDelivery(
    trigger: WebhookTrigger,
    adapter: WebhookAdapter,
    actionIndex: number,
    category: FailureCategory,
    error: unknown,
    outcome: 'FAILED' | 'RETRY_PENDING' = 'FAILED',
  ): AdapterOutcome {
    this.tarLogger.logAction(this.db, trigger.transactionId, actionIndex, adapter.targetSystem, null);
    return this.fail(trigger, actionIndex, category, error, null, outcome);
  }

  private fail(
    trigger: WebhookTrigger,
    actionIndex: number,
    category: FailureCategory,
    error: unknown,
    httpStatus: number | null = null,
    outcome: 'FAILED' | 'RETRY_PENDING' = 'FAILED',
  ): AdapterOutcome {
    this.tarLogger.logResult(
      this.db,
      trigger.transactionId,
      actionIndex,
      httpStatus,
      null,
      outcome,
      `${category}: ${errorMessage(error)}`,
    );
    return outcome;
  }

  private parseState(payload: string | null): ResultState | undefined {
    return payload ? (JSON.parse(payload) as ResultState) : undefined;
  }
}

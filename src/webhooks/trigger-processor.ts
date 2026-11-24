import type Database from 'better-sqlite3';
import {
  findAdapters,
  type MappingIntent,
  type TransformedOperation,
  type WebhookAdapter,
  type WebhookAdapterContext,
  type WebhookTrigger,
} from '../adapters/registry.js';
import { AppClientError, type AppClient } from './app-client.js';
import { TARLogger } from './tar-logger.js';

export interface DeliveryRequest {
  targetSystem: string;
  payload: unknown;
  idempotencyKey: string;
}

export interface DeliveryResponse {
  httpStatus: number;
  body: unknown;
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

interface PendingTrigger {
  id: string;
  source_system: string;
  event_type: string;
  raw_payload: string;
}

interface StoredResult {
  status: string;
  http_status: number | null;
  response_payload: string | null;
}

type AdapterOutcome = 'SUCCESS' | 'FAILED' | 'RETRY_PENDING';

type FailureCategory =
  | 'TRANSFORMATION'
  | 'APP_CLIENT'
  | 'DELIVERY'
  | 'DELIVERY_AMBIGUOUS'
  | 'INTERNAL';

const DEFAULT_CLAIM_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 25;

/**
 * Deliver to a target system. With MOCK_OUTBOUND=true the call is short-circuited
 * and a simulated 200 is returned. Without a configured client, delivery fails.
 */
function createDefaultDeliver(): DeliveryFn {
  return async ({ targetSystem }) => {
    if (process.env.MOCK_OUTBOUND === 'true') {
      return { httpStatus: 200, body: { mock: true, targetSystem } };
    }
  throw new DeliveryError(`No delivery client configured for target system ${targetSystem}`, false);
  };
}

function formatSqlTimestamp(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function isSuccessStatus(httpStatus: number): boolean {
  return httpStatus >= 200 && httpStatus < 300;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
    this.deliver = options.deliver ?? createDefaultDeliver();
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
    const candidates = this.db.prepare(`
      SELECT id, source_system, event_type, raw_payload
      FROM triggers
      WHERE status = 'pending'
        OR (status = 'processing' AND processing_started_at < ?)
      ORDER BY created_at
      LIMIT ?
    `).all(staleBefore, this.batchSize) as PendingTrigger[];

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

  private async processTrigger(candidate: PendingTrigger): Promise<void> {
    const trigger: WebhookTrigger = {
      transactionId: candidate.id,
      system: candidate.source_system,
      event: candidate.event_type,
      payload: JSON.parse(candidate.raw_payload) as unknown,
    };

    const matched = findAdapters(trigger.system, trigger.event);
    let retryPending = false;
    for (const { adapter, actionIndex } of matched) {
      const outcome = await this.processAdapter(trigger, adapter, actionIndex);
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

    const stored = this.loadResult(trigger.transactionId, actionIndex);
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
      const category = error instanceof AppClientError ? 'APP_CLIENT' : 'INTERNAL';
      return this.failBeforeDelivery(trigger, adapter, actionIndex, category, error);
    }

    let operation: TransformedOperation;
    try {
      operation = adapter.transform(trigger, prepared, context);
    } catch (error) {
      return this.failBeforeDelivery(trigger, adapter, actionIndex, 'TRANSFORMATION', error);
    }

    this.tarLogger.logAction(
      this.db,
      trigger.transactionId,
      actionIndex,
      adapter.targetSystem,
      operation.payload,
    );

    let response: DeliveryResponse;
    try {
      response = await this.deliver({
        targetSystem: adapter.targetSystem,
        payload: operation.payload,
        idempotencyKey: `${trigger.transactionId}#${actionIndex}`,
      });
    } catch (error) {
      const ambiguous = !(error instanceof DeliveryError) || error.ambiguous;
      return this.fail(trigger, actionIndex, ambiguous ? 'DELIVERY_AMBIGUOUS' : 'DELIVERY', error);
    }

    if (!isSuccessStatus(response.httpStatus)) {
      return this.fail(
        trigger,
        actionIndex,
        'DELIVERY',
        `target responded with HTTP ${response.httpStatus}`,
        response.httpStatus,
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
      { targetSystem: adapter.targetSystem, mappingIntent: operation.mappingIntent, body: response.body },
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
    try {
      await this.options.appClient.createMapping(
        intent.entityId,
        intent.internalId,
        intent.targetSystem,
        intent.externalId,
      );
    } catch (error) {
      this.tarLogger.logResult(
        this.db,
        trigger.transactionId,
        actionIndex,
        httpStatus,
        state,
        'RETRY_PENDING',
        `MAPPING_PERSISTENCE: ${errorMessage(error)}`,
      );
      return 'RETRY_PENDING';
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
  ): AdapterOutcome {
    this.tarLogger.logAction(this.db, trigger.transactionId, actionIndex, adapter.targetSystem, null);
    return this.fail(trigger, actionIndex, category, error);
  }

  private fail(
    trigger: WebhookTrigger,
    actionIndex: number,
    category: FailureCategory,
    error: unknown,
    httpStatus: number | null = null,
  ): AdapterOutcome {
    this.tarLogger.logResult(
      this.db,
      trigger.transactionId,
      actionIndex,
      httpStatus,
      null,
      'FAILED',
      `${category}: ${errorMessage(error)}`,
    );
    return 'FAILED';
  }

  private loadResult(transactionId: string, actionIndex: number): StoredResult | undefined {
    return this.db.prepare(`
      SELECT status, http_status, response_payload
      FROM results
      WHERE transaction_id = ? AND action_index = ?
    `).get(transactionId, actionIndex) as StoredResult | undefined;
  }

  private parseState(payload: string | null): ResultState | undefined {
    return payload ? (JSON.parse(payload) as ResultState) : undefined;
  }
}

// SPDX-License-Identifier: Apache-2.0
import { ZodError } from 'zod';
import type { AppPersistence } from '../persistence/database.js';
import { AppClientError, type AppClient } from './app-client.js';
import { TARLogger } from './tar-logger.js';
import { config } from '../../env.js';
import type {
  ProcessReaction,
  ProcessReactionContext,
  ProcessReactionOutput,
  ProcessReactionRegistry,
  ProcessReactionTrigger,
} from '../contracts/process-reaction.js';
import {
  type ActionOperationRegistry,
} from '../contracts/action-operation.js';
import {
  emptyEntityPersistenceContribution,
  EntityPersistenceRegistry,
  type EntityPersistenceContribution,
} from '../contracts/entity-persistence.js';

export {
  DeliveryError,
  type DeliveryRequest,
  type DeliveryFn,
} from './action-delivery.js';

export interface TriggerProcessorOptions {
  appClient: AppClient;
  tarLogger?: TARLogger;
  claimTimeoutMs?: number;
  batchSize?: number;
  maxAttempts?: number;
  now?: () => Date;
  processReactionRegistry: ProcessReactionRegistry;
  operationRegistry: ActionOperationRegistry;
  entityPersistence?: EntityPersistenceContribution;
}

const DEFAULT_CLAIM_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 25;

function formatSqlTimestamp(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

/**
 * Processes pending Triggers asynchronously by atomically persisting the complete
 * Action set. Delivery and mapping persistence are owned by a later stage.
 */
export class TriggerProcessor {
  private readonly tarLogger: TARLogger;
  private readonly claimTimeoutMs: number;
  private readonly batchSize: number;
  private readonly now: () => Date;
  private readonly maxAttempts: number;
  private readonly operationRegistry: ActionOperationRegistry;
  private readonly entityPersistence: EntityPersistenceRegistry;

  public constructor(
    private readonly db: AppPersistence,
    private readonly options: TriggerProcessorOptions,
  ) {
    this.tarLogger = options.tarLogger ?? new TARLogger();
    this.claimTimeoutMs = options.claimTimeoutMs ?? DEFAULT_CLAIM_TIMEOUT_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.maxAttempts = options.maxAttempts
      ?? config.triggerProcessingMaxAttempts;
    this.now = options.now ?? (() => new Date());
    this.operationRegistry = options.operationRegistry;
    this.entityPersistence = new EntityPersistenceRegistry(
      options.entityPersistence ?? emptyEntityPersistenceContribution,
    );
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
      if (candidate.processing_attempts >= this.maxAttempts) {
        this.tarLogger.updateTriggerStatus(
          this.db,
          candidate.id,
          'failed',
          'PROCESSING_ATTEMPTS_EXHAUSTED',
        );
        continue;
      }
      if (!this.tarLogger.claimTrigger(this.db, candidate.id, staleBefore)) {
        continue;
      }
      try {
        await this.processTrigger(candidate);
        processed += 1;
      } catch (error) {
        const attempt = candidate.processing_attempts + 1;
        const retryable = !(error instanceof TriggerProcessingError)
          || error.retryable;
        const terminal = !retryable || attempt >= this.maxAttempts;
        const message = error instanceof Error ? error.message : String(error);
        console.error(
          `[trigger-processor] FAILED to process trigger ${candidate.id}`,
          error,
        );
        this.tarLogger.updateTriggerStatus(
          this.db,
          candidate.id,
          terminal ? 'failed' : 'pending',
          terminal
            ? (retryable
              ? `PROCESSING_ATTEMPTS_EXHAUSTED: ${message}`
              : message)
            : message,
        );
      }
    }
    return processed;
  }

  private async processTrigger(candidate: {
    id: string;
    source_system: string;
    event_type: string;
    raw_payload: string;
  }): Promise<void> {
    let payload: unknown;
    try {
      payload = JSON.parse(candidate.raw_payload) as unknown;
    } catch (error) {
      throw new TriggerProcessingError('INVALID_INPUT', error, false);
    }
    const trigger: ProcessReactionTrigger = {
      transactionId: candidate.id,
      system: candidate.source_system,
      event: candidate.event_type,
      payload,
    };

    const actions: Array<{
      actionIndex: number;
      targetSystem: string;
      operation: ProcessReactionOutput;
    }> = [];
    let nextActionIndex = 0;
    for (const { reaction } of this.options.processReactionRegistry.find({
      sourceSystem: trigger.system,
      event: trigger.event,
    })) {
      const prepared = await this.prepareActions(
        trigger,
        reaction,
        nextActionIndex,
      );
      actions.push(...prepared);
      nextActionIndex += prepared.length;
    }

    this.db.transaction(() => {
      const persistedActions = actions.map(({ operation, ...action }) => {
        const {
          projectionIntent,
          mappingRekeyIntents,
          ...persistableOperation
        } = operation;
        for (const intent of mappingRekeyIntents ?? []) {
          this.db.replaceMapping(
            String(intent.entityId),
            String(intent.internalId),
            this.entityPersistence.mappingSystemId(intent.system),
            String(intent.externalId),
          );
        }
        if (projectionIntent !== undefined) {
          this.entityPersistence.updateProjection(
            this.db,
            projectionIntent.entity,
            String(projectionIntent.internalId),
            projectionIntent.projection,
          );
        }
        if (!persistableOperation.materializationIntent) {
          return { ...action, operation: persistableOperation };
        }
        const intent = persistableOperation.materializationIntent;
        const sourceSystem =
          this.entityPersistence.mappingSystemId(intent.sourceSystem);
        let internalId = this.db.resolveCanonicalIdentity(
          intent.entityId,
          sourceSystem,
          intent.sourceExternalId,
        );
        if (internalId === undefined) {
          internalId = this.entityPersistence.materialize(
            this.db,
            intent,
          ).internalId;
        }
        this.db.replaceMapping(
          intent.entityId,
          internalId,
          sourceSystem,
          intent.sourceExternalId,
        );
        const {
          materializationIntent: _materializationIntent,
          ...materializedOperation
        } = persistableOperation;
        return {
          ...action,
          operation: {
            ...materializedOperation,
            mappingIntent: {
              ...materializedOperation.mappingIntent,
              internalId,
            },
          },
        };
      });
      this.tarLogger.logActionSet(
        this.db,
        trigger.transactionId,
        persistedActions.map(({ operation, ...action }) => ({
          ...action,
          operation: operation.operation,
          transformedPayload: operation.payload,
          ...(operation.targetId !== undefined
            ? { targetId: operation.targetId }
            : {}),
          ...(operation.mappingIntent
            ? { mappingIntent: operation.mappingIntent }
            : {}),
          ...(operation.dependencyActionIndexes
            ? {
                dependencyActionIndexes:
                  operation.dependencyActionIndexes,
              }
            : {}),
        })),
      );
      this.tarLogger.updateTriggerStatus(
        this.db,
        trigger.transactionId,
        'processed',
      );
      this.db.completeSyncProcess({
        transactionId: trigger.transactionId,
      });
    })();
  }

  private async prepareActions(
    trigger: ProcessReactionTrigger,
    adapter: ProcessReaction,
    actionIndex: number,
  ): Promise<Array<{
    actionIndex: number;
    targetSystem: string;
    operation: ProcessReactionOutput;
  }>> {
    const context: ProcessReactionContext = {
      transactionId: trigger.transactionId,
      system: trigger.system,
      event: trigger.event,
      actionIndex,
      targetSystem: adapter.targetSystem,
      appClient: this.options.appClient,
    };

    let prepared: unknown;
    try {
      prepared = await adapter.prepare(trigger, context);
    } catch (error) {
      if (error instanceof AppClientError) {
        throw new TriggerProcessingError(
          'APP_CLIENT',
          error,
          error.reason === 'DATABASE_UNAVAILABLE',
        );
      }
      throw new TriggerProcessingError(
        error instanceof ZodError ? 'TRANSFORMATION' : 'INTERNAL',
        error,
        !(error instanceof ZodError),
      );
    }

    let output: unknown;
    try {
      output = adapter.transform(trigger, prepared, context);
    } catch (error) {
      throw new TriggerProcessingError('TRANSFORMATION', error, false);
    }
    const outputs = Array.isArray(output) ? output : [output];
    return outputs.map((candidate, outputIndex) => {
      try {
        this.operationRegistry.validateProcessOutput(candidate);
        if (!isProcessReactionOutput(candidate)) {
          throw new Error(
            'Process output must include operation and payload properties',
          );
        }
        return {
          actionIndex: actionIndex + outputIndex,
          targetSystem: adapter.targetSystem,
          operation: candidate,
        };
      } catch (error) {
        throw new TriggerProcessingError('CONTRACT', error, false);
      }
    });
  }
}

function isProcessReactionOutput(
  input: unknown,
): input is ProcessReactionOutput {
  return (
    typeof input === 'object'
    && input !== null
    && 'operation' in input
    && typeof input.operation === 'string'
    && 'payload' in input
  );
}

class TriggerProcessingError extends Error {
  public constructor(
    category: string,
    cause: unknown,
    public readonly retryable: boolean,
  ) {
    const message = cause instanceof Error ? cause.message : String(cause);
    super(`${category}: ${message}`, { cause });
    this.name = 'TriggerProcessingError';
  }
}

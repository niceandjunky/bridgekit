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
import {
  sourceVersionFromObservation,
} from '../contracts/desire-generation.js';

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
      const persistedActions = actions.flatMap(({ operation, ...action }) => {
        const {
          projectionIntent,
          mappingRekeyIntents,
          ...persistableOperation
        } = operation;
        let materializedOperation = persistableOperation;
        const mappingInternalId =
          materializedOperation.mappingIntent !== undefined &&
          'internalId' in materializedOperation.mappingIntent
            ? String(materializedOperation.mappingIntent.internalId)
            : undefined;
        let internalId = mappingInternalId
          ?? (projectionIntent === undefined
            ? undefined
            : String(projectionIntent.internalId));
        if (persistableOperation.materializationIntent) {
          const intent = persistableOperation.materializationIntent;
          const sourceSystem =
            this.entityPersistence.mappingSystemId(intent.sourceSystem);
          internalId = this.db.resolveCanonicalIdentity(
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
          const {
            materializationIntent: _materializationIntent,
            ...operationWithoutMaterialization
          } = persistableOperation;
          materializedOperation = {
            ...operationWithoutMaterialization,
            mappingIntent: {
              ...operationWithoutMaterialization.mappingIntent,
              internalId,
            },
          };
        }
        const desire = this.recordDesireObservation(
          trigger,
          action,
          materializedOperation,
          internalId,
        );
        if (desire?.accepted === false) return [];

        for (const intent of mappingRekeyIntents ?? []) {
          this.db.replaceMapping(
            String(intent.entityId),
            String(intent.internalId),
            this.entityPersistence.mappingSystemId(intent.system),
            String(intent.externalId),
          );
        }
        if (persistableOperation.materializationIntent && internalId) {
          const intent = persistableOperation.materializationIntent;
          this.db.replaceMapping(
            intent.entityId,
            internalId,
            this.entityPersistence.mappingSystemId(intent.sourceSystem),
            intent.sourceExternalId,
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
        return [{
          ...action,
          operation: {
            ...materializedOperation,
          },
          desire: desire === undefined ? undefined : {
            ...desire,
            internalId: internalId as string,
          },
        }];
      });
      this.tarLogger.logActionSet(
        this.db,
        trigger.transactionId,
        persistedActions.map(({
          operation,
          desire: _desire,
          ...action
        }) => ({
          ...action,
          operation: operation.operation,
          transformedPayload: operation.payload,
          ...(operation.targetId !== undefined
            ? { targetId: operation.targetId }
            : {}),
          ...(operation.mappingIntent &&
          'internalId' in operation.mappingIntent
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
      for (const action of persistedActions) {
        if (action.desire === undefined) continue;
        if (action.desire.observed) {
          this.db.linkActionToDesire({
            transactionId: trigger.transactionId,
            actionIndex: action.actionIndex,
            ...action.desire,
          });
        } else {
          this.db.linkActionToCurrentDesire(
            trigger.transactionId,
            action.actionIndex,
            action.desire.entityId,
            action.desire.internalId,
            action.desire.targetSystemId,
          );
        }
      }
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

  private recordDesireObservation(
    trigger: ProcessReactionTrigger,
    action: { targetSystem: string },
    operation: ProcessReactionOutput,
    internalId: string | undefined,
  ): {
    accepted: boolean;
    observed: boolean;
    entityId: string;
    internalId?: string;
    sourceSystemId: string;
    sourceExternalId: string;
    targetSystemId: string;
    generation: number;
  } | undefined {
    const mappingIntent = operation.mappingIntent !== undefined &&
      'internalId' in operation.mappingIntent
      ? operation.mappingIntent
      : undefined;
    const sourceExternalId = mappingIntent?.sourceExternalId
      ?? sourceExternalIdFromPayload(trigger.payload);
    if (sourceExternalId === undefined) return undefined;
    const sourceSystemId = this.entityPersistence.mappingSystemId(
      mappingIntent?.sourceSystem ?? trigger.system,
    );
    const resolved = this.db.resolveDesireIdentity(
      sourceSystemId,
      sourceExternalId,
    );
    const entityId = mappingIntent?.entityId !== undefined
      ? String(mappingIntent.entityId)
      : resolved?.entityId;
    internalId ??= resolved?.internalId;
    if (entityId === undefined || internalId === undefined) {
      return undefined;
    }
    const targetSystemId =
      this.entityPersistence.mappingSystemId(action.targetSystem);
    if (isCompleteSnapshotTrigger(trigger)) {
      return {
        accepted: true,
        observed: false,
        entityId,
        internalId,
        sourceSystemId,
        sourceExternalId,
        targetSystemId,
        generation: 0,
      };
    }
    const data = extractPayloadData(trigger.payload);
    const sourceVersion = sourceVersionFromObservation(data);
    if (sourceVersion === undefined) return undefined;
    const observed = this.db.recordDesireObservation({
      entityId,
      internalId,
      sourceSystemId,
      sourceExternalId,
      targetSystemId,
      ...(sourceVersion === undefined ? {} : { sourceVersion }),
      observedAt: typeof data?.time === 'string'
        ? data.time
        : new Date().toISOString(),
      completeSnapshot: false,
      desiredSignature: JSON.stringify({
        operation: operation.operation,
        targetId: operation.targetId,
        payload: operation.payload,
      }),
    });
    return {
      ...observed,
      observed: true,
      entityId,
      internalId,
      sourceSystemId,
      sourceExternalId,
      targetSystemId,
    };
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

function extractPayloadData(
  payload: unknown,
): Record<string, unknown> | undefined {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return undefined;
  }
  const data = (payload as Record<string, unknown>).data;
  return typeof data === 'object' && data !== null && !Array.isArray(data)
    ? data as Record<string, unknown>
    : undefined;
}

function sourceExternalIdFromPayload(payload: unknown): string | undefined {
  const id = extractPayloadData(payload)?.id;
  return typeof id === 'string' || typeof id === 'number'
    ? String(id)
    : undefined;
}

function isCompleteSnapshotTrigger(trigger: ProcessReactionTrigger): boolean {
  if (trigger.event === 'sync-schedule') return true;
  return typeof trigger.payload === 'object' &&
    trigger.payload !== null &&
    'processName' in trigger.payload;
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

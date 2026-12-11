// SPDX-License-Identifier: Apache-2.0
import { ZodError } from 'zod';
import type {
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
} from '../persistence/app-persistence-contract.js';
import type {
  CompleteSyncTriggerProcessingInput,
  SyncTriggerDesireEffect,
} from '../contracts/sync-persistence.js';
import { isAppClientError, type AppClient } from './app-client.js';
import {
  getEngineTar,
  type EngineTar,
} from '../persistence/engine-tar.js';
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
  emptyAsyncEntityPersistenceContribution,
  EntityPersistenceRegistry,
  type AsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import { errorCategory } from '../error-category.js';

export {
  DeliveryError,
  type DeliveryRequest,
  type DeliveryFn,
} from './action-delivery.js';

export interface TriggerProcessorOptions {
  appClient: AppClient;
  tar?: EngineTar;
  claimTimeoutMs?: number;
  batchSize?: number;
  maxAttempts?: number;
  now?: () => Date;
  processReactionRegistry: ProcessReactionRegistry;
  operationRegistry: ActionOperationRegistry;
  entityPersistence?: AsyncEntityPersistenceContribution;
}

function hasExec(
  database: AppPersistence | AsyncAppPersistence,
): database is AppPersistence & {
  exec(sql: string): unknown;
} {
  return 'exec' in database &&
    typeof database.exec === 'function';
}

const DEFAULT_CLAIM_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 25;

function formatSqlTimestamp(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function isPromiseLike<Result>(
  value: Result | Promise<Result>,
): value is Promise<Result> {
  return value !== null
    && (typeof value === 'object' || typeof value === 'function')
    && typeof (value as Promise<Result>).then === 'function';
}

/**
 * Processes pending Triggers asynchronously by atomically persisting the complete
 * Action set. Delivery and mapping persistence are owned by a later stage.
 */
export class TriggerProcessor {
  private readonly tar: EngineTar;
  private readonly claimTimeoutMs: number;
  private readonly batchSize: number;
  private readonly now: () => Date;
  private readonly maxAttempts: number;
  private readonly operationRegistry: ActionOperationRegistry;
  private readonly entityPersistence: EntityPersistenceRegistry;

  public constructor(
    private readonly db: AppPersistence | AsyncAppPersistence,
    private readonly options: TriggerProcessorOptions,
  ) {
    this.tar = options.tar ?? getEngineTar(db);
    this.claimTimeoutMs = options.claimTimeoutMs ?? DEFAULT_CLAIM_TIMEOUT_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.maxAttempts = options.maxAttempts
      ?? 3;
    this.now = options.now ?? (() => new Date());
    this.operationRegistry = options.operationRegistry;
    this.entityPersistence = new EntityPersistenceRegistry(
      options.entityPersistence ?? emptyAsyncEntityPersistenceContribution,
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
    const candidates = await this.tar.claimTriggers({
      staleBefore,
      limit: this.batchSize,
      maxAttempts: this.maxAttempts,
    });

    let processed = 0;
    for (const candidate of candidates) {
      try {
        await this.processTrigger(candidate);
        processed += 1;
      } catch (error) {
        const attempt = candidate.processingAttempt;
        const retryable = !(error instanceof TriggerProcessingError)
          || error.retryable;
        const terminal = !retryable || attempt >= this.maxAttempts;
        const message = error instanceof Error ? error.message : String(error);
        console.error(
          `[trigger-processor] FAILED to process trigger ` +
            `${candidate.transactionId}; ` +
            `reason=${errorCategory(error)}; message=${
              error instanceof Error ? error.message : String(error)
            }`,
        );
        await this.tar.completeTrigger({
          transactionId: candidate.transactionId,
          outcome: terminal ? 'FAILED' : 'RETRY',
          error: terminal
            ? (retryable
              ? `PROCESSING_ATTEMPTS_EXHAUSTED: ${message}`
              : message)
            : message,
        });
      }
    }
    return processed;
  }

  private async processTrigger(candidate: {
    transactionId: string;
    sourceSystem: string;
    eventType: string;
    rawPayload: unknown;
    rawPayloadError?: string;
  }): Promise<void> {
    if (candidate.rawPayloadError !== undefined) {
      throw new TriggerProcessingError(
        'INVALID_INPUT',
        new Error(candidate.rawPayloadError),
        false,
      );
    }
    const trigger: ProcessReactionTrigger = {
      transactionId: candidate.transactionId,
      system: candidate.sourceSystem,
      event: candidate.eventType,
      payload: candidate.rawPayload,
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

    const persistActionSet = async (
      persistence:
        | AppPersistence
        | AsyncAppPersistence
        | AsyncAppPersistenceTransaction,
    ): Promise<void> => {
      const mappings: Array<
        CompleteSyncTriggerProcessingInput['mappings'][number]
      > = [];
      const persistedActions = [];
      for (const { operation, ...action } of actions) {
        const {
          projectionIntent,
          mappingRekeyIntents,
          desireIntent,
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
          const {
            materializationIntent: intent,
            ...operationWithoutMaterialization
          } = persistableOperation;
          const sourceSystem =
            this.entityPersistence.mappingSystemId(intent.sourceSystem);
          internalId = await persistence.resolveCanonicalIdentity(
            intent.entityId,
            sourceSystem,
            intent.sourceExternalId,
          );
          if (internalId === undefined) {
            internalId = (await this.entityPersistence.materialize(
              persistence,
              intent,
            )).internalId;
          }
          materializedOperation = {
            ...operationWithoutMaterialization,
            mappingIntent: {
              ...operationWithoutMaterialization.mappingIntent,
              internalId,
            },
          };
        }
        const desirePending = this.recordDesireObservation(
          persistence,
          trigger,
          action,
          materializedOperation,
          internalId,
          desireIntent,
        );
        const desire = isPromiseLike(desirePending)
          ? await desirePending
          : desirePending;
        if (desire?.accepted === false) continue;

        for (const intent of mappingRekeyIntents ?? []) {
          mappings.push({
            entityId: String(intent.entityId),
            internalId: String(intent.internalId),
            systemId: this.entityPersistence.mappingSystemId(intent.system),
            externalId: String(intent.externalId),
          });
        }
        if (operation.materializationIntent && internalId) {
          const intent = operation.materializationIntent;
          mappings.push({
            entityId: intent.entityId,
            internalId,
            systemId: this.entityPersistence.mappingSystemId(
              intent.sourceSystem,
            ),
            externalId: intent.sourceExternalId,
          });
        }
        if (projectionIntent !== undefined) {
          await this.entityPersistence.updateProjection(
            persistence,
            projectionIntent.entity,
            String(projectionIntent.internalId),
            projectionIntent.projection,
          );
        }
        persistedActions.push({
          ...action,
          operation: {
            ...materializedOperation,
          },
          desire: desire === undefined ? undefined : {
            ...desire,
            internalId: internalId as string,
          },
        });
      }
      const actionSet = persistedActions.map(({
        operation,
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
      }));
      const desires: SyncTriggerDesireEffect[] = [];
      for (const action of persistedActions) {
        if (action.desire === undefined) continue;
        if (action.desire.observed) {
          desires.push({
            observed: true,
            actionIndex: action.actionIndex,
            identity: {
              ...action.desire,
              internalId: action.desire.internalId as string,
            },
          });
        } else {
          desires.push({
            observed: false,
            actionIndex: action.actionIndex,
            entityId: action.desire.entityId,
            internalId: action.desire.internalId,
            targetSystemId: action.desire.targetSystemId,
          });
        }
      }
      await (getEngineTar(persistence)).completeTrigger({
        transactionId: trigger.transactionId,
        outcome: 'SUCCESS',
        mappings,
        actions: actionSet,
        desires,
      });
    };
    if (hasExec(this.db)) {
      this.db.exec('BEGIN');
      try {
        await persistActionSet(this.db);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    } else {
      await this.db.transaction(persistActionSet);
    }
  }

  private recordDesireObservation(
    persistence:
      | AppPersistence
      | AsyncAppPersistence
      | AsyncAppPersistenceTransaction,
    trigger: ProcessReactionTrigger,
    action: { targetSystem: string },
    operation: ProcessReactionOutput,
    internalId: string | undefined,
    desireIntent: ProcessReactionOutput['desireIntent'],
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
    if (desireIntent === undefined) {
      if (mappingIntent?.sourceSystem === undefined ||
        mappingIntent.sourceExternalId === undefined) {
        return undefined;
      }
      return {
        accepted: true,
        observed: false,
        entityId: String(mappingIntent.entityId),
        internalId: internalId ?? String(mappingIntent.internalId),
        sourceSystemId: this.entityPersistence.mappingSystemId(
          mappingIntent.sourceSystem,
        ),
        sourceExternalId: mappingIntent.sourceExternalId,
        targetSystemId:
          this.entityPersistence.mappingSystemId(action.targetSystem),
        generation: 0,
      };
    }
    const sourceExternalId = desireIntent.sourceExternalId;
    const sourceSystemId = this.entityPersistence.mappingSystemId(
      desireIntent.sourceSystem,
    );
    const entityId = String(desireIntent.entityId);
    internalId ??= desireIntent.internalId === undefined
      ? undefined
      : String(desireIntent.internalId);
    if (entityId === undefined || internalId === undefined) {
      return undefined;
    }
    const targetSystemId =
      this.entityPersistence.mappingSystemId(action.targetSystem);
    const observation = persistence.sync.observeDesire({
        entityId,
        internalId,
        sourceSystemId,
        sourceExternalId,
        targetSystemId,
        ...(desireIntent.sourceVersion === undefined
          ? {}
          : { sourceVersion: desireIntent.sourceVersion }),
        observedAt: new Date().toISOString(),
        completeSnapshot: false,
        desiredSignature: JSON.stringify(trigger.payload),
      });
    const format = (outcome: Awaited<typeof observation>) => ({
      ...outcome.desireObservation,
      observed: true,
      entityId,
      internalId,
      sourceSystemId,
      sourceExternalId,
      targetSystemId,
      generation: outcome.desireObservation.generation,
    });
    return isPromiseLike(observation)
      ? observation.then(format)
      : format(observation);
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
      if (isAppClientError(error)) {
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
    public readonly category: string,
    cause: unknown,
    public readonly retryable: boolean,
  ) {
    const message = cause instanceof Error ? cause.message : String(cause);
    super(`${category}: ${message}`, { cause });
    this.name = 'TriggerProcessingError';
  }
}

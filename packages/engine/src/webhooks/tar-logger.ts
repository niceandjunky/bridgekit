// SPDX-License-Identifier: Apache-2.0
import type {
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
} from '../persistence/app-persistence-contract.js';
import type {
  CompleteSyncTriggerProcessingInput,
} from '../contracts/sync-persistence.js';
import {
  TriggerLogError,
  type ActionDefinition,
  type DeliveryAttemptRecord,
  type PendingAction,
  type PendingTrigger,
  type StoredResult,
} from '../persistence/app-persistence-contract.js';
import {
  getEngineTar,
  type AcceptWebhookInput,
  type AcceptWebhookResult,
  type AsyncEngineTar,
  type ClaimActionsInput,
  type ClaimTriggersInput,
  type ClaimedActionBatch,
  type ClaimedTrigger,
  type CompleteTriggerInput,
  type RecordActionOutcomeInput,
  type RecordedActionOutcome,
  type SyncEngineTar,
} from '../persistence/engine-tar.js';

export {
  TriggerLogError,
  type ActionDefinition,
  type DeliveryAttemptRecord,
  type PendingAction,
  type PendingTrigger,
  type StoredResult,
};

type PersistenceResult<
  Database extends
    | AppPersistence
    | AsyncAppPersistence
    | AsyncAppPersistenceTransaction,
  Result,
> = Database extends AppPersistence ? Result : Promise<Result>;

export class TARLogger {
  public acceptWebhook<
    Database extends AppPersistence | AsyncAppPersistence,
  >(
    db: Database,
    input: AcceptWebhookInput,
  ): PersistenceResult<Database, AcceptWebhookResult> {
    return this.engineTar(db).acceptWebhook(
      input,
    ) as PersistenceResult<Database, AcceptWebhookResult>;
  }

  public claimTriggers<
    Database extends AppPersistence | AsyncAppPersistence,
  >(
    db: Database,
    input: ClaimTriggersInput,
  ): PersistenceResult<Database, ClaimedTrigger[]> {
    return this.engineTar(db).claimTriggers(
      input,
    ) as PersistenceResult<Database, ClaimedTrigger[]>;
  }

  public completeTrigger<
    Database extends
      | AppPersistence
      | AsyncAppPersistence
      | AsyncAppPersistenceTransaction,
  >(
    db: Database,
    input: CompleteTriggerInput,
  ): PersistenceResult<Database, void> {
    return this.engineTar(db).completeTrigger(
      input,
    ) as PersistenceResult<Database, void>;
  }

  public claimActions<
    Database extends AppPersistence | AsyncAppPersistence,
  >(
    db: Database,
    input: ClaimActionsInput,
  ): PersistenceResult<Database, ClaimedActionBatch> {
    return this.engineTar(db).claimActions(
      input,
    ) as PersistenceResult<Database, ClaimedActionBatch>;
  }

  public recordActionOutcome<
    Database extends AppPersistence | AsyncAppPersistence,
  >(
    db: Database,
    input: RecordActionOutcomeInput,
  ): PersistenceResult<Database, RecordedActionOutcome> {
    return this.engineTar(db).recordActionOutcome(
      input,
    ) as PersistenceResult<Database, RecordedActionOutcome>;
  }

  public acceptWebhookTrigger<
    Database extends AppPersistence | AsyncAppPersistence,
  >(
    db: Database,
    transactionId: string,
    sourceSystem: string,
    eventType: string,
    sourceId: string,
    rawPayload: unknown,
  ): PersistenceResult<Database, boolean> {
    const outcome = this.acceptWebhook(db, {
      transactionId,
      sourceSystem,
      eventType,
      sourceId,
      rawPayload,
    });
    if (isPromiseLike(outcome)) {
      return outcome.then(({ outcome: status }) =>
        status === 'ACCEPTED') as PersistenceResult<Database, boolean>;
    }
    return (
      outcome.outcome === 'ACCEPTED'
    ) as PersistenceResult<Database, boolean>;
  }

  public listPendingTriggers<
    Database extends AppPersistence | AsyncAppPersistence,
  >(
    db: Database,
    staleBefore: string,
    limit: number,
  ): PersistenceResult<Database, PendingTrigger[]> {
    return db.tar.listPendingTriggers(
      staleBefore,
      limit,
    ) as PersistenceResult<Database, PendingTrigger[]>;
  }

  public loadResult<Database extends AppPersistence | AsyncAppPersistence>(
    db: Database,
    transactionId: string,
    actionIndex: number,
  ): PersistenceResult<Database, StoredResult | undefined> {
    return db.tar.loadResult(
      transactionId,
      actionIndex,
    ) as PersistenceResult<Database, StoredResult | undefined>;
  }

  public logActionSet<Database extends AppPersistence | AsyncAppPersistence>(
    db: Database,
    transactionId: string,
    actions: readonly ActionDefinition[],
  ): PersistenceResult<Database, void> {
    return db.tar.logActionSet(
      transactionId,
      actions,
    ) as PersistenceResult<Database, void>;
  }

  public completeTriggerProcessing<
    Database extends
      | AppPersistence
      | AsyncAppPersistence
      | AsyncAppPersistenceTransaction,
  >(
    db: Database,
    input: CompleteSyncTriggerProcessingInput,
  ): PersistenceResult<Database, void> {
    return this.completeTrigger(db, {
      transactionId: input.transactionId,
      outcome: 'SUCCESS',
      actions: input.actions,
      mappings: input.mappings,
      desires: input.desires,
    });
  }

  public logTrigger<Database extends AppPersistence | AsyncAppPersistence>(
    db: Database,
    transactionId: string,
    sourceSystem: string,
    eventType: string,
    sourceId: string,
    rawPayload: unknown,
  ): PersistenceResult<Database, boolean> {
    return db.tar.logTrigger(
      transactionId,
      sourceSystem,
      eventType,
      sourceId,
      rawPayload,
    ) as PersistenceResult<Database, boolean>;
  }

  public logAction<Database extends AppPersistence | AsyncAppPersistence>(
    db: Database,
    transactionId: string,
    actionIndex: number,
    targetSystem: string,
    transformedPayload: unknown,
    operation?: ActionDefinition['operation'],
    targetId?: string,
    mappingIntent?: ActionDefinition['mappingIntent'],
    dependencyActionIndexes?: ActionDefinition['dependencyActionIndexes'],
  ): PersistenceResult<Database, string> {
    return db.tar.logAction(
      transactionId,
      actionIndex,
      targetSystem,
      transformedPayload,
      operation,
      targetId,
      mappingIntent,
      dependencyActionIndexes,
    ) as PersistenceResult<Database, string>;
  }

  public listPendingActions<
    Database extends AppPersistence | AsyncAppPersistence,
  >(
    db: Database,
    staleBefore: string,
    limit: number,
  ): PersistenceResult<Database, PendingAction[]> {
    return db.tar.listPendingActions(
      staleBefore,
      limit,
    ) as PersistenceResult<Database, PendingAction[]>;
  }

  public claimAction<Database extends AppPersistence | AsyncAppPersistence>(
    db: Database,
    actionId: string,
    staleBefore = '',
  ): PersistenceResult<Database, boolean> {
    return db.tar.claimAction(
      actionId,
      staleBefore,
    ) as PersistenceResult<Database, boolean>;
  }

  public loadAction<Database extends AppPersistence | AsyncAppPersistence>(
    db: Database,
    actionId: string,
  ): PersistenceResult<Database, PendingAction | undefined> {
    return db.tar.loadAction(
      actionId,
    ) as PersistenceResult<Database, PendingAction | undefined>;
  }

  public recordDeliveryAttempt<
    Database extends AppPersistence | AsyncAppPersistence,
  >(
    db: Database,
    record: DeliveryAttemptRecord,
  ): PersistenceResult<Database, void> {
    return db.tar.recordDeliveryAttempt(
      record,
    ) as PersistenceResult<Database, void>;
  }

  public markActionDeliveryExhausted<
    Database extends AppPersistence | AsyncAppPersistence,
  >(
    db: Database,
    action: PendingAction,
  ): PersistenceResult<Database, void> {
    return db.tar.markActionDeliveryExhausted(
      action,
    ) as PersistenceResult<Database, void>;
  }

  public logResult<Database extends AppPersistence | AsyncAppPersistence>(
    db: Database,
    transactionId: string,
    actionIndex: number,
    httpStatus: number | null,
    responsePayload: unknown,
    status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING',
    message: string | null = null,
  ): PersistenceResult<Database, void> {
    return db.tar.logResult(
      transactionId,
      actionIndex,
      httpStatus,
      responsePayload,
      status,
      message,
    ) as PersistenceResult<Database, void>;
  }

  public updateActionStatus<
    Database extends AppPersistence | AsyncAppPersistence,
  >(
    db: Database,
    transactionId: string,
    actionIndex: number,
    status: 'PENDING' | 'FAILED' | 'PROCESSING' | 'SUCCESS',
  ): PersistenceResult<Database, void> {
    return db.tar.updateActionStatus(
      transactionId,
      actionIndex,
      status,
    ) as PersistenceResult<Database, void>;
  }

  public claimTrigger<Database extends AppPersistence | AsyncAppPersistence>(
    db: Database,
    transactionId: string,
    staleBefore?: string,
  ): PersistenceResult<Database, boolean> {
    return db.tar.claimTrigger(
      transactionId,
      staleBefore,
    ) as PersistenceResult<Database, boolean>;
  }

  public updateTriggerStatus<
    Database extends AppPersistence | AsyncAppPersistence,
  >(
    db: Database,
    transactionId: string,
    status: 'pending' | 'processing' | 'processed' | 'failed',
    error?: string,
  ): PersistenceResult<Database, void> {
    return db.tar.updateTriggerStatus(
      transactionId,
      status,
      error,
    ) as PersistenceResult<Database, void>;
  }

  private engineTar(
    db:
      | AppPersistence
      | AsyncAppPersistence
      | AsyncAppPersistenceTransaction,
  ): SyncEngineTar | AsyncEngineTar {
    return getEngineTar(db);
  }
}

function isPromiseLike<Result>(
  value: Result | Promise<Result>,
): value is Promise<Result> {
  return value !== null
    && (typeof value === 'object' || typeof value === 'function')
    && typeof (value as Promise<Result>).then === 'function';
}

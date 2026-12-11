// SPDX-License-Identifier: Apache-2.0
import type {
  AppPersistence,
  AsyncAppPersistence,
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

export {
  TriggerLogError,
  type ActionDefinition,
  type DeliveryAttemptRecord,
  type PendingAction,
  type PendingTrigger,
  type StoredResult,
};

type PersistenceResult<
  Database extends AppPersistence | AsyncAppPersistence,
  Result,
> = Database extends AsyncAppPersistence ? Promise<Result> : Result;

export class TARLogger {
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
    return db.acceptWebhookTrigger(
      transactionId,
      sourceSystem,
      eventType,
      sourceId,
      rawPayload,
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
    Database extends AppPersistence | AsyncAppPersistence,
  >(
    db: Database,
    input: CompleteSyncTriggerProcessingInput,
  ): PersistenceResult<Database, void> {
    return db.sync.completeTriggerProcessing(
      input,
    ) as PersistenceResult<Database, void>;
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
}

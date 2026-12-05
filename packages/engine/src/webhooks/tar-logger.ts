// SPDX-License-Identifier: Apache-2.0
import type { AppPersistence } from '../persistence/database.js';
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
} from '../persistence/sqlite-tar-repository.js';

export {
  TriggerLogError,
  type ActionDefinition,
  type DeliveryAttemptRecord,
  type PendingAction,
  type PendingTrigger,
  type StoredResult,
};

export class TARLogger {
  public listPendingTriggers(
    db: AppPersistence,
    staleBefore: string,
    limit: number,
  ): PendingTrigger[] {
    return db.tar.listPendingTriggers(staleBefore, limit);
  }

  public loadResult(
    db: AppPersistence,
    transactionId: string,
    actionIndex: number,
  ): StoredResult | undefined {
    return db.tar.loadResult(transactionId, actionIndex);
  }

  public logActionSet(
    db: AppPersistence,
    transactionId: string,
    actions: readonly ActionDefinition[],
  ): void {
    db.sync.recordActionSet(transactionId, actions);
  }

  public completeTriggerProcessing(
    db: AppPersistence,
    input: CompleteSyncTriggerProcessingInput,
  ): void {
    this.logActionSet(db, input.transactionId, input.actions);
    db.sync.completeTriggerProcessing({
      ...input,
      actions: [],
    });
  }

  public logTrigger(
    db: AppPersistence,
    transactionId: string,
    sourceSystem: string,
    eventType: string,
    sourceId: string,
    rawPayload: unknown,
  ): void {
    db.tar.logTrigger(
      transactionId,
      sourceSystem,
      eventType,
      sourceId,
      rawPayload,
    );
  }

  public logAction(
    db: AppPersistence,
    transactionId: string,
    actionIndex: number,
    targetSystem: string,
    transformedPayload: unknown,
    operation?: ActionDefinition['operation'],
    targetId?: string,
    mappingIntent?: ActionDefinition['mappingIntent'],
    dependencyActionIndexes?: ActionDefinition['dependencyActionIndexes'],
  ): string {
    return db.tar.logAction(
      transactionId,
      actionIndex,
      targetSystem,
      transformedPayload,
      operation,
      targetId,
      mappingIntent,
      dependencyActionIndexes,
    );
  }

  public listPendingActions(
    db: AppPersistence,
    staleBefore: string,
    limit: number,
  ): PendingAction[] {
    return db.tar.listPendingActions(staleBefore, limit);
  }

  public claimAction(
    db: AppPersistence,
    actionId: string,
    staleBefore = '',
  ): boolean {
    return db.tar.claimAction(actionId, staleBefore);
  }

  public loadAction(
    db: AppPersistence,
    actionId: string,
  ): PendingAction | undefined {
    return db.tar.loadAction(actionId);
  }

  public recordDeliveryAttempt(
    db: AppPersistence,
    record: DeliveryAttemptRecord,
  ): void {
    db.tar.recordDeliveryAttempt(record);
  }

  public markActionDeliveryExhausted(
    db: AppPersistence,
    action: PendingAction,
  ): void {
    db.tar.markActionDeliveryExhausted(action);
  }

  public logResult(
    db: AppPersistence,
    transactionId: string,
    actionIndex: number,
    httpStatus: number | null,
    responsePayload: unknown,
    status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING',
    message: string | null = null,
  ): void {
    db.tar.logResult(
      transactionId,
      actionIndex,
      httpStatus,
      responsePayload,
      status,
      message,
    );
  }

  public updateActionStatus(
    db: AppPersistence,
    transactionId: string,
    actionIndex: number,
    status: 'PENDING' | 'FAILED' | 'PROCESSING' | 'SUCCESS',
  ): void {
    db.tar.updateActionStatus(transactionId, actionIndex, status);
  }

  public claimTrigger(
    db: AppPersistence,
    transactionId: string,
    staleBefore?: string,
  ): boolean {
    return db.tar.claimTrigger(transactionId, staleBefore);
  }

  public updateTriggerStatus(
    db: AppPersistence,
    transactionId: string,
    status: 'pending' | 'processing' | 'processed' | 'failed',
    error?: string,
  ): void {
    db.tar.updateTriggerStatus(transactionId, status, error);
  }
}

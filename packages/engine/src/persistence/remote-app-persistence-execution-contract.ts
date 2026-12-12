// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceContribution,
  AsyncEntityPersistenceDatabase,
  AsyncEntityPersistenceSession,
} from '../contracts/entity-persistence.js';
import type {
  ActionLifecycleStatus,
  ActionDefinition,
  DeliveryAttemptRecord,
  PendingAction,
  PendingTrigger,
  StoredResult,
} from './app-persistence-contract.js';
import type {
  ArchiveMappingByExternalIdInput,
  ArchiveMappingInput,
  EngineDesiredProjectionState,
  LoadMappedTargetStateInput,
  PersistDeliveredProjectionInput,
  PersistDesiredProjectionInput,
  ReplaceMappingInput,
  ResolveCanonicalIdentityInput,
  ResolveTargetMappingInput,
} from './engine-identity-state.js';
import type {
  EngineRetentionSelection,
} from './engine-retention.js';
import type {
  RemoteSyncPersistenceStatement,
} from './remote-sync-persistence-statements.js';

export type RemoteAppPersistenceDialect = 'postgres' | 'mysql' | 'mariadb';

export interface RemoteAppPersistenceLogAction {
  readonly transactionId: string;
  readonly actionIndex: number;
  readonly targetSystem: string;
  readonly transformedPayload: unknown;
  readonly operation?: ActionDefinition['operation'];
  readonly targetId?: string;
  readonly mappingIntent?: ActionDefinition['mappingIntent'];
  readonly dependencyActionIndexes?: readonly number[];
}

export interface RemoteAppPersistenceExecutionHost {
  readonly database: AsyncEntityPersistenceDatabase;
  transaction<Result>(
    operation: (
      database: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result>;
}

export interface RemoteSyncPersistenceDatabase
  extends AsyncEntityPersistenceDatabase {
  transaction<Result>(
    operation: (
      database: RemoteSyncPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result>;
}

export type RemoteAppPersistenceLogActionContext =
  | AsyncEntityPersistenceDatabase
  | RemoteAppPersistenceExecutionHost;

export interface RemoteAppPersistenceMappedTargetState {
  readonly externalId: string;
  readonly deliveredProjection: Record<string, unknown> | undefined;
}

export interface RemoteAppPersistenceTarPersistenceEffects {
  loadTriggerStatus(
    host: RemoteAppPersistenceExecutionHost,
    transactionId: string,
  ): Promise<'pending' | 'processing' | 'processed' | 'failed' | undefined>;
  listPendingTriggers(
    host: RemoteAppPersistenceExecutionHost,
    staleBefore: string,
    limit: number,
  ): Promise<PendingTrigger[]>;
  loadResult(
    host: RemoteAppPersistenceExecutionHost,
    transactionId: string,
    actionIndex: number,
  ): Promise<StoredResult | undefined>;
  logTrigger(
    host: RemoteAppPersistenceExecutionHost,
    transactionId: string,
    sourceSystem: string,
    eventType: string,
    sourceId: string,
    rawPayload: unknown,
  ): Promise<boolean>;
  claimWebhookDeduplication(
    host: RemoteAppPersistenceExecutionHost,
    sourceSystem: string,
    sourceId: string,
    expiresBefore: string,
  ): Promise<boolean>;
  logAction(
    host: RemoteAppPersistenceLogActionContext,
    action: RemoteAppPersistenceLogAction,
  ): Promise<string>;
  listPendingActions(
    host: RemoteAppPersistenceExecutionHost,
    staleBefore: string,
    limit: number,
  ): Promise<PendingAction[]>;
  listActionStatuses(
    host: RemoteAppPersistenceExecutionHost,
    transactionId: string,
  ): Promise<ActionLifecycleStatus[]>;
  claimAction(
    host: RemoteAppPersistenceExecutionHost,
    actionId: string,
  ): Promise<boolean>;
  loadAction(
    host: RemoteAppPersistenceExecutionHost,
    actionId: string,
  ): Promise<PendingAction | undefined>;
  recordDeliveryAttempt(
    host: RemoteAppPersistenceExecutionHost,
    record: DeliveryAttemptRecord,
  ): Promise<void>;
  updateActionFromOutcome(
    host: RemoteAppPersistenceExecutionHost,
    record: DeliveryAttemptRecord,
  ): Promise<void>;
  logResult(
    host: RemoteAppPersistenceExecutionHost,
    transactionId: string,
    actionIndex: number,
    httpStatus: number | null,
    responsePayload: unknown,
    status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING',
    message?: string | null,
  ): Promise<void>;
  updateActionStatus(
    host: RemoteAppPersistenceExecutionHost,
    transactionId: string,
    actionIndex: number,
    status: 'PENDING' | 'SUCCESS' | 'FAILED' | 'PROCESSING',
    error?: string,
  ): Promise<void>;
  claimTrigger(
    host: RemoteAppPersistenceExecutionHost,
    transactionId: string,
    staleBefore: string,
  ): Promise<boolean>;
  updateTriggerStatus(
    host: RemoteAppPersistenceExecutionHost,
    transactionId: string,
    status: string,
    error?: string,
  ): Promise<void>;
}

export interface RemoteAppPersistenceIdentityPersistenceEffects {
  resolveCanonicalIdentity(
    host: RemoteAppPersistenceExecutionHost,
    input: ResolveCanonicalIdentityInput,
  ): Promise<string | undefined>;
  resolveTargetMapping(
    host: RemoteAppPersistenceExecutionHost,
    input: ResolveTargetMappingInput,
  ): Promise<string | undefined>;
  loadMappedTargetState(
    host: RemoteAppPersistenceExecutionHost,
    input: LoadMappedTargetStateInput,
  ): Promise<RemoteAppPersistenceMappedTargetState | undefined>;
  replaceMapping(
    host: RemoteAppPersistenceExecutionHost,
    input: ReplaceMappingInput,
  ): Promise<void>;
  archiveMapping(
    host: RemoteAppPersistenceExecutionHost,
    input: ArchiveMappingInput,
  ): Promise<void>;
  archiveMappingByExternalId(
    host: RemoteAppPersistenceExecutionHost,
    input: ArchiveMappingByExternalIdInput,
  ): Promise<void>;
  persistDeliveredProjection(
    host: RemoteAppPersistenceExecutionHost,
    input: PersistDeliveredProjectionInput,
  ): Promise<void>;
  loadDesiredProjectionState(
    host: RemoteAppPersistenceExecutionHost,
    input: LoadMappedTargetStateInput,
  ): Promise<EngineDesiredProjectionState | undefined>;
  persistDesiredProjection(
    host: RemoteAppPersistenceExecutionHost,
    input: PersistDesiredProjectionInput,
  ): Promise<void>;
}

export interface RemoteAppPersistenceExecution
  extends RemoteAppPersistenceTarPersistenceEffects,
    RemoteAppPersistenceIdentityPersistenceEffects {
  readonly dialect: RemoteAppPersistenceDialect;
  execute<Row extends Record<string, unknown> = Record<string, unknown>>(
    database: AsyncEntityPersistenceDatabase,
    sql: string,
    parameters?: readonly unknown[],
  ): Promise<{ rows: Row[]; affectedRows: number }>;
  assertReadOnlySql(sql: string): void;
  readonlyTransaction<Result>(
    session: AsyncEntityPersistenceSession & {
      readonlyTransaction?<T>(
        operation: (
          transaction: AsyncEntityPersistenceDatabase,
        ) => Promise<T>,
      ): Promise<T>;
    },
    operation: (
      transaction: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result>;
  migrateEngine(database: AsyncEntityPersistenceDatabase): Promise<void>;
  migrateEntityPersistence(
    session: AsyncEntityPersistenceSession,
    contribution: AsyncEntityPersistenceContribution,
    registry?: unknown,
  ): Promise<void>;
  acquireMigrationLock(
    database: AsyncEntityPersistenceDatabase,
  ): Promise<void>;
  releaseMigrationLock?(
    database: AsyncEntityPersistenceDatabase,
  ): Promise<void>;
  executeSync<Row extends Record<string, unknown> = Record<string, unknown>>(
    host: RemoteAppPersistenceExecutionHost,
    operation: RemoteSyncPersistenceStatement,
    parameters?: readonly unknown[],
  ): Promise<{ rows: Row[]; affectedRows: number }>;
  deleteExpiredSyncRecords(
    host: RemoteAppPersistenceExecutionHost,
    selection: EngineRetentionSelection,
  ): Promise<number>;
  deleteExpiredRecords(
    host: RemoteAppPersistenceExecutionHost,
    selection: EngineRetentionSelection,
  ): Promise<number>;
}

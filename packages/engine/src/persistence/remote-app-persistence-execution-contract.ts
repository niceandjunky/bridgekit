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
  AsyncEngineIdentityState,
  AsyncEngineMappingPersistenceEffects,
  EngineCanonicalIdentityCandidate,
  EngineDesiredProjectionState,
  EngineMappedTargetCandidate,
  EngineTargetMappingCandidate,
  LoadMappedTargetStateInput,
  PersistDeliveredProjectionInput,
  PersistDesiredProjectionInput,
  ResolveCanonicalIdentityInput,
  ResolveTargetMappingInput,
} from './engine-identity-state.js';
import type {
  AsyncEngineRetentionPersistenceEffects,
  EngineRetentionSelection,
} from './engine-retention.js';
import type {
  RemoteSyncPersistenceReadStatement,
  RemoteSyncPersistenceWriteStatement,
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
  readonly identity: AsyncEngineIdentityState;
  readonly syncLifecycle: RemoteSyncPersistenceLifecycleEffects;
  read?<Row extends Record<string, unknown> = Record<string, unknown>>(
    operation: RemoteSyncPersistenceReadStatement,
    parameters?: readonly unknown[],
  ): Promise<{ rows: Row[]; affectedRows: number }>;
  write?<Row extends Record<string, unknown> = Record<string, unknown>>(
    operation: RemoteSyncPersistenceWriteStatement,
    parameters?: readonly unknown[],
  ): Promise<{ rows: Row[]; affectedRows: number }>;
  transaction<Result>(
    operation: (
      database: RemoteSyncPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result>;
}

export type RemoteAppPersistenceLogActionContext =
  | AsyncEntityPersistenceDatabase
  | RemoteAppPersistenceExecutionHost;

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
  loadCanonicalIdentityCandidates(
    host: RemoteAppPersistenceExecutionHost,
    input: ResolveCanonicalIdentityInput,
  ): Promise<readonly EngineCanonicalIdentityCandidate[]>;
  loadTargetMappingCandidates(
    host: RemoteAppPersistenceExecutionHost,
    input: ResolveTargetMappingInput,
  ): Promise<readonly EngineTargetMappingCandidate[]>;
  loadMappedTargetCandidates(
    host: RemoteAppPersistenceExecutionHost,
    input: LoadMappedTargetStateInput,
  ): Promise<readonly EngineMappedTargetCandidate[]>;
  mappingPersistence(
    host: RemoteAppPersistenceExecutionHost,
  ): AsyncEngineMappingPersistenceEffects;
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

export interface RemoteAppPersistenceSyncStatementEffects {
  read<Row extends Record<string, unknown> = Record<string, unknown>>(
    host: RemoteAppPersistenceExecutionHost,
    operation: RemoteSyncPersistenceReadStatement,
    parameters?: readonly unknown[],
  ): Promise<{ rows: Row[]; affectedRows: number }>;
  write<Row extends Record<string, unknown> = Record<string, unknown>>(
    host: RemoteAppPersistenceExecutionHost,
    operation: RemoteSyncPersistenceWriteStatement,
    parameters?: readonly unknown[],
  ): Promise<{ rows: Row[]; affectedRows: number }>;
}

export interface RemoteSyncRunLeaseState {
  readonly phase: string;
  readonly lease_owner: string | null;
  readonly lease_expires_at: string | Date | null;
  readonly completed_at: string | Date | null;
}

export interface RemoteAppPersistenceSyncLifecycleEffects {
  loadRunForUpdate(
    host: RemoteAppPersistenceExecutionHost,
    syncRunId: string,
  ): Promise<RemoteSyncRunLeaseState | undefined>;
  updateRunPhase(
    host: RemoteAppPersistenceExecutionHost,
    input: {
      readonly syncRunId: string;
      readonly leaseOwner: string;
      readonly leaseFenceAt: string | undefined;
      readonly phase: 'POLLING' | 'RECONCILING' | 'ACTIONS_READY';
    },
  ): Promise<number>;
}

export interface RemoteSyncPersistenceLifecycleEffects {
  loadRunForUpdate(
    syncRunId: string,
  ): Promise<RemoteSyncRunLeaseState | undefined>;
  updateRunPhase(input: {
    readonly syncRunId: string;
    readonly leaseOwner: string;
    readonly leaseFenceAt: string | undefined;
    readonly phase: 'POLLING' | 'RECONCILING' | 'ACTIONS_READY';
  }): Promise<number>;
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
  readonly syncStatements: RemoteAppPersistenceSyncStatementEffects;
  readonly syncLifecycle: RemoteAppPersistenceSyncLifecycleEffects;
  retentionEffects(
    host: RemoteAppPersistenceExecutionHost,
  ): AsyncEngineRetentionPersistenceEffects;
  deleteExpiredSyncRecords(
    host: RemoteAppPersistenceExecutionHost,
    selection: EngineRetentionSelection,
  ): Promise<number>;
  deleteExpiredRecords(
    host: RemoteAppPersistenceExecutionHost,
    selection: EngineRetentionSelection,
  ): Promise<number>;
}

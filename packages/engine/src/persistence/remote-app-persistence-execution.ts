// SPDX-License-Identifier: Apache-2.0
import type {
  ActionDefinition,
  DeliveryAttemptRecord,
  PendingAction,
  PendingTrigger,
  StoredResult,
} from './app-persistence-contract.js';
import type {
  AsyncEntityPersistenceContribution,
  AsyncEntityPersistenceDatabase,
  AsyncEntityPersistenceSession,
} from '../contracts/entity-persistence.js';
import {
  createMysqlAppPersistenceExecution,
} from './mysql-app-persistence-execution.js';
import {
  createPostgresAppPersistenceExecution,
} from './postgres-app-persistence-execution.js';
import {
  isRemoteSyncPersistenceStatement,
  type RemoteSyncPersistenceStatement,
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

export interface RemoteAppPersistenceExecution {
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
    retentionDays: number,
  ): Promise<number>;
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
  ): Promise<void>;
  logAction(
    host: RemoteAppPersistenceLogActionContext,
    action: RemoteAppPersistenceLogAction,
  ): Promise<string>;
  listPendingActions(
    host: RemoteAppPersistenceExecutionHost,
    staleBefore: string,
    limit: number,
  ): Promise<PendingAction[]>;
  claimAction(
    host: RemoteAppPersistenceExecutionHost,
    actionId: string,
    staleBefore: string,
  ): Promise<boolean>;
  loadAction(
    host: RemoteAppPersistenceExecutionHost,
    actionId: string,
  ): Promise<PendingAction | undefined>;
  recordDeliveryAttempt(
    host: RemoteAppPersistenceExecutionHost,
    record: DeliveryAttemptRecord,
  ): Promise<void>;
  markActionDeliveryExhausted(
    host: RemoteAppPersistenceExecutionHost,
    action: PendingAction,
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
  resolveCanonicalIdentity(
    host: RemoteAppPersistenceExecutionHost,
    entityId: string,
    systemId: string,
    externalId: string,
  ): Promise<string | undefined>;
  resolveMapping(
    host: RemoteAppPersistenceExecutionHost,
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<string | undefined>;
  getMappedTargetState(
    host: RemoteAppPersistenceExecutionHost,
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<RemoteAppPersistenceMappedTargetState | undefined>;
  replaceMapping(
    host: RemoteAppPersistenceExecutionHost,
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void>;
  updateDeliveredProjection(
    host: RemoteAppPersistenceExecutionHost,
    entityId: string,
    internalId: string,
    targetSystem: string,
    projection: Readonly<Record<string, unknown>>,
  ): Promise<void>;
  archiveMapping(
    host: RemoteAppPersistenceExecutionHost,
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<void>;
  archiveMappingByExternalId(
    host: RemoteAppPersistenceExecutionHost,
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void>;
  isDuplicate(
    host: RemoteAppPersistenceExecutionHost,
    sourceSystem: string,
    sourceId: string,
    ttlMs: number,
  ): Promise<boolean>;
  cacheEvent(
    host: RemoteAppPersistenceExecutionHost,
    sourceSystem: string,
    sourceId: string,
  ): Promise<void>;
  deleteExpiredRecords(
    host: RemoteAppPersistenceExecutionHost,
    retentionDays: number,
  ): Promise<number>;
}

export function selectRemoteAppPersistenceExecution(
  dialect: RemoteAppPersistenceDialect,
): RemoteAppPersistenceExecution {
  return dialect === 'postgres'
    ? createPostgresAppPersistenceExecution()
    : createMysqlAppPersistenceExecution(dialect);
}

export function createRemoteSyncPersistenceDatabase(
  execution: RemoteAppPersistenceExecution,
  host: RemoteAppPersistenceExecutionHost,
): RemoteSyncPersistenceDatabase {
  return {
    execute: <Row extends Record<string, unknown>>(
      operation: string,
      parameters: readonly unknown[] = [],
    ) => {
      if (!isRemoteSyncPersistenceStatement(operation)) {
        throw new Error(
          'Remote Sync persistence requires a semantic Dialect operation',
        );
      }
      return execution.executeSync<Row>(host, operation, parameters);
    },
    transaction: (operation) => host.transaction((database) =>
      operation(createRemoteSyncPersistenceDatabase(execution, {
        database,
        transaction: (nested) => nested(database),
      })),
    ),
  };
}

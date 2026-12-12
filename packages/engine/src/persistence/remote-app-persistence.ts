// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceContribution,
  AsyncEntityPersistenceDatabase,
  AsyncEntityPersistenceSession,
} from '../contracts/entity-persistence.js';
import type {
  SyncPersistenceModule,
} from '../contracts/sync-persistence.js';
import {
  emptyAsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import {
  TriggerLogError,
  type AsyncAppPersistence,
  type AsyncAppPersistenceSession,
  type AsyncAppPersistenceTransaction,
  type AsyncPersistenceModule,
  type InternalSyncSchedulePersistence,
  type SyncPersistenceContributionsProvider,
  type SyncObservability,
  type TarPersistence,
} from './app-persistence-contract.js';
import {
  createEngineTarPersistenceEffects,
  registerAsyncEngineTar,
} from './engine-tar.js';
import type { EngineTarStorage } from './engine-tar.js';
import {
  registerAsyncEngineIdentityState,
} from './engine-identity-state.js';
import type {
  EngineDesiredProjectionState,
  PersistDesiredProjectionInput,
} from './engine-identity-state.js';
import {
  registerAsyncEngineSyncLifecycle,
} from './engine-sync-lifecycle.js';
import {
  createEngineRetentionSelection,
  registerAsyncEngineRetention,
  type EngineRetentionSelection,
} from './engine-retention.js';
import {
  createRemoteSyncPersistenceDatabase,
  selectRemoteAppPersistenceExecution,
} from './remote-app-persistence-execution.js';
import type {
  RemoteAppPersistenceDialect,
  RemoteAppPersistenceExecution,
  RemoteAppPersistenceExecutionHost,
} from './remote-app-persistence-execution-contract.js';
import {
  createRemoteSyncPersistence,
  type RemoteSyncPersistenceModule,
} from './remote-sync-persistence.js';
import {
  remoteSyncStatements,
} from './remote-sync-persistence-statements.js';

export type { RemoteAppPersistenceDialect } from
  './remote-app-persistence-execution-contract.js';

abstract class RemotePersistenceOperations {
  public abstract readonly dialect: RemoteAppPersistenceDialect;
  public abstract readonly tar: AsyncPersistenceModule<TarPersistence>;
  public abstract readonly sync: AsyncPersistenceModule<
    SyncPersistenceModule & InternalSyncSchedulePersistence
  >;
  protected abstract readonly execution: RemoteAppPersistenceExecution;
  protected abstract readonly executionHost:
    RemoteAppPersistenceExecutionHost;

  public abstract execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters?: readonly unknown[],
  ): Promise<{ rows: Row[]; affectedRows: number }>;

  protected abstract atomic<Result>(
    operation: (
      transaction: AsyncAppPersistenceTransaction,
    ) => Promise<Result>,
  ): Promise<Result>;

  protected constructor() {
    registerAsyncEngineIdentityState(this, {
      resolveCanonicalIdentity: (input) =>
        this.resolveCanonicalIdentity(
          input.entityId,
          input.systemId,
          input.externalId,
        ),
      resolveTargetMapping: (input) =>
        this.resolveMapping(
          input.entityId,
          input.internalId,
          input.targetSystemId,
        ),
      loadMappedTargetState: (input) =>
        this.getMappedTargetState(
          input.entityId,
          input.internalId,
          input.targetSystemId,
        ),
      replaceMapping: (input) =>
        this.replaceMapping(
          input.entityId,
          input.internalId,
          input.systemId,
          input.externalId,
        ),
      archiveMapping: (input) =>
        this.archiveMapping(
          input.entityId,
          input.internalId,
          input.systemId,
        ),
      archiveMappingByExternalId: (input) =>
        this.archiveMappingByExternalId(
          input.entityId,
          input.systemId,
          input.externalId,
        ),
      recordDeliveredProjection: (input) =>
        this.updateDeliveredProjection(
          input.entityId,
          input.internalId,
          input.targetSystemId,
          input.projection,
        ),
      loadDesiredProjectionState: (input) =>
        this.loadDesiredProjectionState(
          input.entityId,
          input.internalId,
          input.targetSystemId,
        ),
      persistDesiredProjection: (input) =>
        this.persistDesiredProjection(input),
    });
    registerAsyncEngineSyncLifecycle(this, {
      module: () => this.sync,
    });
    registerAsyncEngineRetention(this, {
      deleteExpiredRecords: (selection) =>
        this.deleteExpiredRecordsAtSelection(selection),
      deleteExpiredSyncRecords: (selection) =>
        this.deleteExpiredSyncRecordsAtSelection(selection),
    });
    registerAsyncEngineTar(this, {
      transaction: (operation) => this.atomic(async (transaction) => {
        if (!(transaction instanceof RemotePersistenceOperations)) {
          throw new Error('Remote Engine TAR transaction adapter is invalid');
        }
        return operation(transaction.engineTarStorage());
      }),
    });
  }

  private engineTarStorage(): EngineTarStorage {
    return createEngineTarPersistenceEffects(this.tar, {
      isActionEligibleForDelivery: (actionId) =>
        this.sync.isActionEligibleForDelivery(actionId),
      updateDeliveryStatus: (transactionId) =>
        this.sync.updateDeliveryStatus(transactionId),
      replaceTriggerMapping: (mapping) =>
        this.sync.replaceTriggerMapping(mapping),
      linkActionToDesire: (identity) =>
        this.sync.linkActionToDesire(identity),
      linkActionToCurrentDesire: (
        transactionId,
        actionIndex,
        entityId,
        internalId,
        targetSystemId,
      ) => this.sync.linkActionToCurrentDesire(
        transactionId,
        actionIndex,
        entityId,
        internalId,
        targetSystemId,
      ),
      completeTriggerLifecycle: (transactionId) =>
        this.sync.completeTriggerLifecycle(transactionId),
      claimWebhookDeduplication: (sourceSystem, sourceId, expiresBefore) =>
        this.execution.claimWebhookDeduplication(
          this.executionHost,
          sourceSystem,
          sourceId,
          expiresBefore,
        ),
    });
  }

  public async resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): Promise<string | undefined> {
    return this.execution.resolveCanonicalIdentity(
      this.executionHost,
      entityId,
      systemId,
      externalId,
    );
  }

  public async resolveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<string | undefined> {
    return this.execution.resolveMapping(
      this.executionHost,
      entityId,
      internalId,
      targetSystem,
    );
  }

  public async getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<{
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined> {
    return this.execution.getMappedTargetState(
      this.executionHost,
      entityId,
      internalId,
      targetSystem,
    );
  }

  public replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void> {
    return this.execution.replaceMapping(
      this.executionHost,
      entityId,
      internalId,
      targetSystem,
      externalId,
    );
  }

  public updateDeliveredProjection(
    entityId: string,
    internalId: string,
    targetSystem: string,
    projection: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    return this.execution.updateDeliveredProjection(
      this.executionHost,
      entityId,
      internalId,
      targetSystem,
      projection,
    );
  }

  public loadDesiredProjectionState(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<EngineDesiredProjectionState | undefined> {
    return this.execution.loadDesiredProjectionState(
      this.executionHost,
      entityId,
      internalId,
      targetSystem,
    );
  }

  public persistDesiredProjection(
    input: PersistDesiredProjectionInput,
  ): Promise<void> {
    return this.execution.persistDesiredProjection(
      this.executionHost,
      input,
    );
  }

  public archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<void> {
    return this.execution.archiveMapping(
      this.executionHost,
      entityId,
      internalId,
      targetSystem,
    );
  }

  public archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void> {
    return this.execution.archiveMappingByExternalId(
      this.executionHost,
      entityId,
      targetSystem,
      externalId,
    );
  }

  public deleteExpiredRecords(retentionDays: number): Promise<number> {
    return this.deleteExpiredRecordsAtSelection(
      createEngineRetentionSelection(retentionDays),
    );
  }

  protected deleteExpiredRecordsAtSelection(
    selection: EngineRetentionSelection,
  ): Promise<number> {
    return this.execution.deleteExpiredRecords(
      this.executionHost,
      selection,
    );
  }

  public deleteExpiredSyncRecords(retentionDays: number): Promise<number> {
    return this.deleteExpiredSyncRecordsAtSelection(
      createEngineRetentionSelection(retentionDays),
    );
  }

  protected deleteExpiredSyncRecordsAtSelection(
    selection: EngineRetentionSelection,
  ): Promise<number> {
    return this.execution.deleteExpiredSyncRecords(
      this.executionHost,
      selection,
    );
  }

  public getSyncObservability(): Promise<SyncObservability> {
    return readRemoteSyncObservability(
      createRemoteSyncPersistenceDatabase(
        this.execution,
        this.executionHost,
      ),
    );
  }
}

export class RemoteAppPersistence
extends RemotePersistenceOperations
implements AsyncAppPersistence {
  public readonly dialect: RemoteAppPersistenceDialect;
  public readonly driver: RemoteAppPersistenceDialect;
  public readonly tar: AsyncPersistenceModule<TarPersistence>;
  public readonly sync: RemoteSyncPersistenceModule;
  #closed = false;

  protected get execution(): RemoteAppPersistenceExecution {
    return this.remoteExecution;
  }

  protected get executionHost(): RemoteAppPersistenceExecutionHost {
    return {
      database: this.session,
      transaction: (operation) => this.session.transaction(operation),
    };
  }

  public constructor(
    private readonly session: AsyncAppPersistenceSession,
    private readonly entityPersistence: AsyncEntityPersistenceContribution =
      emptyAsyncEntityPersistenceContribution,
    private readonly syncContributions:
      SyncPersistenceContributionsProvider = {},
    private readonly remoteExecution: RemoteAppPersistenceExecution =
      selectRemoteAppPersistenceExecution('postgres'),
  ) {
    super();
    this.dialect = remoteExecution.dialect;
    this.driver = remoteExecution.dialect;
    this.tar = remoteTarPersistence(
      this.remoteExecution,
      this.executionHost,
    );
    this.sync = createRemoteSyncPersistence(
      createRemoteSyncPersistenceDatabase(
        this.execution,
        this.executionHost,
      ),
      {
        entityPersistence,
        contributions: syncContributions,
      },
    );
  }

  public get open(): boolean {
    return !this.#closed;
  }

  public execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    return this.remoteExecution.execute<Row>(
      this.session,
      sql,
      parameters,
    );
  }

  public transaction<Result>(
    operation: (
      transaction: AsyncAppPersistenceTransaction,
    ) => Promise<Result>,
  ): Promise<Result> {
    return this.session.transaction(async (transaction) => {
      const database = new RemoteTransaction(
        transaction,
        this.entityPersistence,
        this.syncContributions,
        this.remoteExecution,
      );
      return operation(database);
    });
  }

  public async migrate(
    contribution: AsyncEntityPersistenceContribution,
    registry?: unknown,
  ): Promise<void> {
    await this.withRemoteMigrationLock(
      async () => undefined,
      contribution,
      registry,
    );
  }

  public async initialize(
    contribution: AsyncEntityPersistenceContribution,
    registry?: unknown,
  ): Promise<void> {
    await this.withRemoteMigrationLock(
      this.remoteExecution.migrateEngine.bind(this.remoteExecution),
      contribution,
      registry,
    );
  }

  public async checkHealth(): Promise<{
    dialect: RemoteAppPersistenceDialect;
    healthy: true;
  }> {
    await this.session.health();
    return { dialect: this.dialect, healthy: true };
  }

  public async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.session.close();
  }

  protected atomic<Result>(
    operation: (
      transaction: AsyncAppPersistenceTransaction,
    ) => Promise<Result>,
  ): Promise<Result> {
    return this.transaction(operation);
  }

  private async withRemoteMigrationLock(
    migrateEngine: (
      database: AsyncEntityPersistenceDatabase,
    ) => Promise<void>,
    contribution: AsyncEntityPersistenceContribution,
    registry?: unknown,
  ): Promise<void> {
    await this.transaction(async (transaction) => {
      await this.remoteExecution.acquireMigrationLock(transaction);
      try {
        await migrateEngine(transaction);
        await this.remoteExecution.migrateEntityPersistence(
          migrationSession(transaction, this.dialect),
          contribution,
          registry,
        );
      } finally {
        await this.remoteExecution.releaseMigrationLock?.(transaction);
      }
    });
  }
}

class RemoteTransaction
extends RemotePersistenceOperations
implements AsyncAppPersistenceTransaction {
  public readonly dialect: RemoteAppPersistenceDialect;
  public readonly tar: AsyncPersistenceModule<TarPersistence>;
  public readonly sync: RemoteSyncPersistenceModule;

  protected get execution(): RemoteAppPersistenceExecution {
    return this.remoteExecution;
  }

  protected get executionHost(): RemoteAppPersistenceExecutionHost {
    return {
      database: this.database,
      transaction: (operation) => operation(this.database),
    };
  }

  public constructor(
    private readonly database: AsyncEntityPersistenceDatabase,
    entityPersistence: AsyncEntityPersistenceContribution,
    syncContributions: SyncPersistenceContributionsProvider,
    private readonly remoteExecution: RemoteAppPersistenceExecution,
  ) {
    super();
    this.dialect = remoteExecution.dialect;
    this.tar = remoteTarPersistence(
      remoteExecution,
      this.executionHost,
    );
    this.sync = createRemoteSyncPersistence(
      createRemoteSyncPersistenceDatabase(
        remoteExecution,
        this.executionHost,
      ),
      {
        entityPersistence,
        contributions: syncContributions,
      },
    );
  }

  public transaction<Result>(
    operation: (
      transaction: AsyncAppPersistenceTransaction,
    ) => Promise<Result>,
  ): Promise<Result> {
    return operation(this);
  }

  public execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    return this.remoteExecution.execute<Row>(
      this.database,
      sql,
      parameters,
    );
  }

  protected atomic<Result>(
    operation: (
      transaction: AsyncAppPersistenceTransaction,
    ) => Promise<Result>,
  ): Promise<Result> {
    return operation(this);
  }
}

function migrationSession(
  transaction: AsyncAppPersistenceTransaction,
  dialect: RemoteAppPersistenceDialect,
): AsyncEntityPersistenceSession {
  return {
    dialect,
    execute: (sql, parameters) =>
      transaction.execute(sql, parameters),
    transaction: (operation) => operation(transaction),
  };
}

export class RemoteReadOnlySession
implements AsyncAppPersistenceSession {
  public readonly dialect: RemoteAppPersistenceDialect;

  public constructor(
    private readonly session: AsyncAppPersistenceSession,
    private readonly execution: RemoteAppPersistenceExecution,
  ) {
    if (session.dialect === 'sqlite') {
      throw new Error(
        'Read-only remote APP Database session requires a remote dialect',
      );
    }
    if (session.dialect !== execution.dialect) {
      throw new Error(
        `APP Database session dialect ${session.dialect} does not match ` +
          `persistence dialect ${execution.dialect}`,
      );
    }
    this.dialect = session.dialect;
  }

  public async execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    this.execution.assertReadOnlySql(sql);
    return this.transaction((transaction) =>
      transaction.execute<Row>(sql, parameters));
  }

  public transaction<Result>(
    operation: (
      transaction: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result> {
    return this.execution.readonlyTransaction(
      this.session,
      (transaction) => operation(
        new RemoteReadOnlyTransaction(transaction, this.execution),
      ),
    );
  }

  public health(): ReturnType<AsyncAppPersistenceSession['health']> {
    return this.session.health();
  }

  public close(): Promise<void> {
    return this.session.close();
  }
}

class RemoteReadOnlyTransaction
implements AsyncEntityPersistenceDatabase {
  public constructor(
    private readonly database: AsyncEntityPersistenceDatabase,
    private readonly execution: RemoteAppPersistenceExecution,
  ) {}

  public execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    this.execution.assertReadOnlySql(sql);
    return this.database.execute<Row>(sql, parameters);
  }
}

const NO_STALE_CLAIM_BEFORE = '1970-01-01T00:00:00.000Z';

function remoteTarPersistence(
  execution: RemoteAppPersistenceExecution,
  executionHost: RemoteAppPersistenceExecutionHost,
): AsyncPersistenceModule<TarPersistence> {
  return {
    loadTriggerStatus: (transactionId) =>
      tarOperation(
        'load trigger status',
        () => execution.loadTriggerStatus(executionHost, transactionId),
      ),
    listPendingTriggers: (staleBefore, limit) =>
      tarOperation(
        'list pending triggers',
        () => execution.listPendingTriggers(
          executionHost,
          staleBefore,
          limit,
        ),
      ),
    loadResult: (transactionId, actionIndex) =>
      tarOperation(
        'load result',
        () => execution.loadResult(
          executionHost,
          transactionId,
          actionIndex,
        ),
      ),
    logTrigger: (
      transactionId,
      sourceSystem,
      eventType,
      sourceId,
      rawPayload,
    ) => tarOperation(
      'log trigger',
      () => execution.logTrigger(
        executionHost,
        transactionId,
        sourceSystem,
        eventType,
        sourceId,
        rawPayload,
      ),
    ),
    logAction: (
      transactionId,
      actionIndex,
      targetSystem,
      transformedPayload,
      operation,
      targetId,
      mappingIntent,
      dependencyActionIndexes,
    ) => tarOperation(
      'log action',
      () => execution.logAction(
        executionHost,
        {
          transactionId,
          actionIndex,
          targetSystem,
          transformedPayload,
          operation,
          targetId,
          mappingIntent,
          dependencyActionIndexes,
        },
      ),
    ),
    listPendingActions: (staleBefore, limit) =>
      tarOperation(
        'list pending actions',
        () => execution.listPendingActions(
          executionHost,
          staleBefore,
          limit,
        ),
      ),
    claimAction: (actionId, staleBefore = '') =>
      tarOperation(
        'claim action',
        () => execution.claimAction(
          executionHost,
          actionId,
          staleBefore === '' ? NO_STALE_CLAIM_BEFORE : staleBefore,
        ),
      ),
    loadAction: (actionId) =>
      tarOperation(
        'load action',
        () => execution.loadAction(executionHost, actionId),
      ),
    recordDeliveryAttempt: (record) =>
      execution.recordDeliveryAttempt(executionHost, record),
    logResult: (
      transactionId,
      actionIndex,
      httpStatus,
      responsePayload,
      status,
      message,
    ) => tarOperation(
      'log result',
      () => execution.logResult(
        executionHost,
        transactionId,
        actionIndex,
        httpStatus,
        responsePayload,
        status,
        message,
      ),
    ),
    updateActionStatus: (transactionId, actionIndex, status, error) =>
      tarOperation(
        'update action status',
        () => execution.updateActionStatus(
          executionHost,
          transactionId,
          actionIndex,
          status,
          error,
        ),
      ),
    claimTrigger: (transactionId, staleBefore = '') =>
      tarOperation(
        'claim trigger',
        () => execution.claimTrigger(
          executionHost,
          transactionId,
          staleBefore === '' ? NO_STALE_CLAIM_BEFORE : staleBefore,
        ),
      ),
    updateTriggerStatus: (
      transactionId,
      status,
      error,
    ) => tarOperation(
      'update trigger status',
      () => execution.updateTriggerStatus(
        executionHost,
        transactionId,
        status,
        error,
      ),
    ),
  };
}

async function tarOperation<Result>(
  action: string,
  operation: () => Promise<Result>,
): Promise<Result> {
  try {
    return await operation();
  } catch (error) {
    throw new TriggerLogError(
      `Failed to ${action}: ${errorMessage(error)}`,
    );
  }
}

async function readRemoteSyncObservability(
  database: AsyncEntityPersistenceDatabase,
): Promise<SyncObservability> {
  const schedules = (await database.execute<{
    process_name: string;
    enabled: number | boolean;
    next_due_at: string;
    active_run_id: string | null;
    lease_owner: string | null;
    lease_expires_at: string | null;
  }>(remoteSyncStatements.selectSyncSchedules)).rows;
  const runs = (await database.execute<{
    id: string;
    process_name: string;
    phase: string;
    attempts: number;
    lease_owner: string | null;
    lease_expires_at: string | null;
    updated_at: string;
  }>(remoteSyncStatements.selectSyncRuns)).rows;
  const snapshot = (await database.execute<{
    success: number;
    incomplete: number;
    records: number;
  }>(remoteSyncStatements.selectPollingRuns)).rows[0] ??
    { success: 0, incomplete: 0, records: 0 };
  const actionRows = (await database.execute<{
    status: string;
    count: number;
  }>(remoteSyncStatements.selectActions)).rows;
  const retry = (await database.execute<{ count: number }>(
    remoteSyncStatements.selectResults,
  )).rows[0]?.count ?? 0;
  const ambiguous = (await database.execute<{ count: number }>(
    remoteSyncStatements.selectActionDeliveryAttemptsByAttemptNumber,
  )).rows[0]?.count ?? 0;
  const review = (await database.execute<{
    id: string;
    sync_run_id: string;
    source: 'NORMAL_SYNC' | 'BOOTSTRAP';
    reason: string;
    created_at: string;
  }>(remoteSyncStatements.selectSyncLogs)).rows[0];
  const actionCounts = Object.fromEntries(
    actionRows.map(({ status, count }) => [status, Number(count)]),
  );
  return {
    schedules: schedules.map((row) => ({
      processName: row.process_name,
      enabled: row.enabled === true || row.enabled === 1,
      nextDueAt: row.next_due_at,
      activeRunId: row.active_run_id,
      leaseOwner: row.lease_owner,
      leaseExpiresAt: row.lease_expires_at,
    })),
    activeRuns: runs.map((row) => ({
      id: row.id,
      processName: row.process_name,
      phase: row.phase,
      attempts: row.attempts,
      leaseOwner: row.lease_owner,
      leaseExpiresAt: row.lease_expires_at,
      updatedAt: row.updated_at,
    })),
    snapshots: {
      success: Number(snapshot.success),
      incomplete: Number(snapshot.incomplete),
      records: Number(snapshot.records),
    },
    actions: {
      pending: actionCounts.PENDING ?? 0,
      processing: actionCounts.PROCESSING ?? 0,
      success: actionCounts.SUCCESS ?? 0,
      failed: actionCounts.FAILED ?? 0,
      retryPending: Number(retry),
      ambiguous: Number(ambiguous),
      superseded: actionCounts.SUPERSEDED ?? 0,
    },
    oldestReviewCase: review === undefined ? null : {
      id: review.id,
      syncRunId: review.sync_run_id,
      source: review.source,
      reason: review.reason,
      createdAt: review.created_at,
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}


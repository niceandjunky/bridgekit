// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceContribution,
  AsyncEntityPersistenceDatabase,
  AsyncEntityPersistenceSession,
} from '../contracts/entity-persistence.js';
import {
  emptyAsyncEntityPersistenceContribution,
  runAsyncEntityPersistenceMigrations,
} from '../contracts/entity-persistence.js';
import { validateActionDependencies } from '../contracts/action-dependency.js';
import {
  TriggerLogError,
} from './sqlite-tar-repository.js';
import {
  type AsyncAppPersistence,
  type AsyncAppPersistenceSession,
  type AsyncAppPersistenceTransaction,
  type AsyncPersistenceModule,
  type SyncPersistenceContributionsProvider,
  type SyncObservability,
  type TarPersistence,
} from './database.js';
import {
  migratePostgresAppSchemaInTransaction,
} from './migrations/postgres-schema.js';
import {
  selectRemoteAppPersistenceExecution,
  type RemoteAppPersistenceDialect,
  type RemoteAppPersistenceExecution,
  type RemoteAppPersistenceExecutionHost,
} from './remote-app-persistence-execution.js';
import {
  createPostgresSyncPersistence,
  type PostgresSyncPersistenceModule,
} from './postgres-sync-persistence.js';

export type { RemoteAppPersistenceDialect } from
  './remote-app-persistence-execution.js';

interface RemoteAppPersistenceOptions {
  readonly dialect: RemoteAppPersistenceDialect;
  readonly execution: RemoteAppPersistenceExecution;
  migrateEngine(
    database: AsyncEntityPersistenceDatabase,
  ): Promise<void>;
  translateSql(sql: string): string;
  acquireMigrationLock(
    database: AsyncEntityPersistenceDatabase,
  ): Promise<void>;
  normalizeParameters?(parameters: readonly unknown[]): readonly unknown[];
  releaseMigrationLock?(
    database: AsyncEntityPersistenceDatabase,
  ): Promise<void>;
}

const POSTGRES_APP_PERSISTENCE_OPTIONS: RemoteAppPersistenceOptions = {
  dialect: 'postgres',
  execution: selectRemoteAppPersistenceExecution('postgres'),
  migrateEngine: migratePostgresAppSchemaInTransaction,
  translateSql: postgresSql,
  acquireMigrationLock: async (database) => {
    await database.execute(
      'SELECT pg_advisory_xact_lock(70102, 24024)',
    );
  },
};

export async function openPostgresAppPersistence(
  session: AsyncAppPersistenceSession,
  entityPersistence: AsyncEntityPersistenceContribution =
    emptyAsyncEntityPersistenceContribution,
  registry?: unknown,
  syncContributions: SyncPersistenceContributionsProvider = {},
): Promise<PostgresAppPersistence> {
  if (session.dialect !== 'postgres') {
    throw new Error(
      `APP Database session dialect ${session.dialect} does not match ` +
        'persistence driver postgres',
    );
  }
  const persistence = new PostgresAppPersistence(
    session,
    entityPersistence,
    syncContributions,
  );
  try {
    await persistence.initialize(entityPersistence, registry);
    return persistence;
  } catch (error) {
    await persistence.close();
    throw error;
  }
}

export function openReadOnlyPostgresAppPersistence(
  session: AsyncAppPersistenceSession,
  entityPersistence: AsyncEntityPersistenceContribution =
    emptyAsyncEntityPersistenceContribution,
  syncContributions: SyncPersistenceContributionsProvider = {},
): PostgresAppPersistence {
  return new PostgresAppPersistence(
    new ReadOnlyPostgresSession(session),
    entityPersistence,
    syncContributions,
  );
}

abstract class PostgresPersistenceOperations {
  public abstract readonly dialect: RemoteAppPersistenceDialect;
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

  public async isDuplicate(
    sourceSystem: string,
    sourceId: string,
    ttlMs: number,
  ): Promise<boolean> {
    return this.execution.isDuplicate(
      this.executionHost,
      sourceSystem,
      sourceId,
      ttlMs,
    );
  }

  public cacheEvent(
    sourceSystem: string,
    sourceId: string,
  ): Promise<void> {
    return this.execution.cacheEvent(
      this.executionHost,
      sourceSystem,
      sourceId,
    );
  }

  public deleteExpiredRecords(retentionDays: number): Promise<number> {
    return this.execution.deleteExpiredRecords(
      this.executionHost,
      retentionDays,
    );
  }

  public deleteExpiredSyncRecords(retentionDays: number): Promise<number> {
    return this.atomic((transaction) =>
      deleteExpiredPostgresSyncRecords(
        transaction,
        retentionDays,
        this.dialect,
      ),
    );
  }

  public getSyncObservability(): Promise<SyncObservability> {
    return readPostgresSyncObservability(this);
  }
}

export class PostgresAppPersistence
extends PostgresPersistenceOperations
implements AsyncAppPersistence {
  public readonly dialect: RemoteAppPersistenceDialect;
  public readonly driver: RemoteAppPersistenceDialect;
  public readonly tar: AsyncPersistenceModule<TarPersistence>;
  public readonly sync: PostgresSyncPersistenceModule;
  #closed = false;

  protected get execution(): RemoteAppPersistenceExecution {
    return this.remoteOptions.execution;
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
    private readonly remoteOptions: RemoteAppPersistenceOptions =
      POSTGRES_APP_PERSISTENCE_OPTIONS,
  ) {
    super();
    this.dialect = remoteOptions.dialect;
    this.driver = remoteOptions.dialect;
    this.tar = postgresTarPersistence(
      this,
      (operation) => this.transaction(operation),
      this.remoteOptions.execution,
      this.executionHost,
    );
    this.sync = createPostgresSyncPersistence(
      this,
      entityPersistence,
      syncContributions,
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
    return this.session.execute<Row>(
      this.remoteOptions.translateSql(sql),
      (this.remoteOptions.normalizeParameters ?? normalizeParameters)(
        parameters,
      ),
    );
  }

  public transaction<Result>(
    operation: (
      transaction: AsyncAppPersistenceTransaction,
    ) => Promise<Result>,
  ): Promise<Result> {
    return this.session.transaction(async (transaction) => {
      const database = new PostgresTransaction(
        transaction,
        this.entityPersistence,
        this.syncContributions,
        this.remoteOptions,
      );
      return operation(database);
    });
  }

  public async migrate(
    contribution: AsyncEntityPersistenceContribution,
    registry?: unknown,
  ): Promise<void> {
    await this.withPostgresMigrationLock(
      async () => undefined,
      contribution,
      registry,
    );
  }

  public async initialize(
    contribution: AsyncEntityPersistenceContribution,
    registry?: unknown,
  ): Promise<void> {
    await this.withPostgresMigrationLock(
      this.remoteOptions.migrateEngine,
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

  private async withPostgresMigrationLock(
    migrateEngine: (
      database: AsyncEntityPersistenceDatabase,
    ) => Promise<void>,
    contribution: AsyncEntityPersistenceContribution,
    registry?: unknown,
  ): Promise<void> {
    await this.transaction(async (transaction) => {
      await this.remoteOptions.acquireMigrationLock(transaction);
      try {
        await migrateEngine(transaction);
        await runAsyncEntityPersistenceMigrations(
          migrationSession(transaction, this.dialect),
          contribution,
          registry,
        );
      } finally {
        await this.remoteOptions.releaseMigrationLock?.(transaction);
      }
    });
  }
}

class PostgresTransaction
extends PostgresPersistenceOperations
implements AsyncAppPersistenceTransaction {
  public readonly dialect: RemoteAppPersistenceDialect;
  public readonly tar: AsyncPersistenceModule<TarPersistence>;
  public readonly sync: PostgresSyncPersistenceModule;

  protected get execution(): RemoteAppPersistenceExecution {
    return this.remoteOptions.execution;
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
    private readonly remoteOptions: RemoteAppPersistenceOptions,
  ) {
    super();
    this.dialect = remoteOptions.dialect;
    this.tar = postgresTarPersistence(
      this,
      async (operation) => operation(this),
      remoteOptions.execution,
      this.executionHost,
    );
    this.sync = createPostgresSyncPersistence(
      this,
      entityPersistence,
      syncContributions,
    );
  }

  public execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    return this.database.execute<Row>(
      this.remoteOptions.translateSql(sql),
      (this.remoteOptions.normalizeParameters ?? normalizeParameters)(
        parameters,
      ),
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

function postgresSql(sql: string): string {
  const tableInfo = sql.trim().match(
    /^PRAGMA table_info\((['"]?)([A-Za-z_][A-Za-z0-9_]*)\1\)$/iu,
  );
  if (tableInfo?.[2] !== undefined) {
    return `
      SELECT
        columns.column_name AS name,
        columns.data_type AS type,
        CASE WHEN columns.is_nullable = 'NO' THEN 1 ELSE 0 END AS notnull,
        CASE WHEN primary_keys.column_name IS NULL THEN 0 ELSE 1 END AS pk
      FROM information_schema.columns
      LEFT JOIN (
        SELECT usage.column_name
        FROM information_schema.table_constraints AS constraints
        INNER JOIN information_schema.key_column_usage AS usage
          ON usage.constraint_name = constraints.constraint_name
         AND usage.table_schema = constraints.table_schema
        WHERE constraints.table_schema = 'public'
          AND constraints.table_name = '${tableInfo[2]}'
          AND constraints.constraint_type = 'PRIMARY KEY'
      ) AS primary_keys
        ON primary_keys.column_name = columns.column_name
      WHERE columns.table_schema = 'public'
        AND columns.table_name = '${tableInfo[2]}'
      ORDER BY columns.ordinal_position
    `;
  }
  const foreignKeys = sql.trim().match(
    /^PRAGMA foreign_key_list\((['"]?)([A-Za-z_][A-Za-z0-9_]*)\1\)$/iu,
  );
  if (foreignKeys?.[2] !== undefined) {
    return `
      SELECT
        source.column_name AS "from",
        target.table_name AS "table",
        target.column_name AS "to"
      FROM information_schema.table_constraints AS constraints
      INNER JOIN information_schema.key_column_usage AS source
        ON source.constraint_name = constraints.constraint_name
       AND source.table_schema = constraints.table_schema
      INNER JOIN information_schema.referential_constraints AS reference
        ON reference.constraint_name = constraints.constraint_name
       AND reference.constraint_schema = constraints.table_schema
      INNER JOIN information_schema.key_column_usage AS target
        ON target.constraint_name = reference.unique_constraint_name
       AND target.table_schema = reference.unique_constraint_schema
      WHERE constraints.table_schema = 'public'
        AND constraints.table_name = '${foreignKeys[2]}'
        AND constraints.constraint_type = 'FOREIGN KEY'
    `;
  }
  let parameter = 0;
  return sql
    .replace(
      /INTEGER PRIMARY KEY AUTOINCREMENT/giu,
      'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY',
    )
    .replaceAll('?', () => `$${++parameter}`);
}

function normalizeParameters(
  parameters: readonly unknown[],
): readonly unknown[] {
  return parameters.map((value) => {
    if (typeof value === 'boolean') return value ? 1 : 0;
    return Array.isArray(value) || (
      value !== null &&
      typeof value === 'object' &&
      Object.getPrototypeOf(value) === Object.prototype
    )
      ? JSON.stringify(value)
      : value;
  });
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

class ReadOnlyPostgresSession
implements AsyncAppPersistenceSession {
  public readonly dialect = 'postgres' as const;

  public constructor(
    private readonly session: AsyncAppPersistenceSession,
  ) {}

  public execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    assertReadOnlyPostgresSql(sql);
    return this.session.execute<Row>(sql, parameters);
  }

  public transaction<Result>(
    operation: (
      transaction: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result> {
    return this.session.transaction(async (transaction) => {
      await transaction.execute('SET TRANSACTION READ ONLY');
      return operation(new ReadOnlyPostgresTransaction(transaction));
    });
  }

  public health(): Promise<{
    dialect: 'postgres';
    healthy: true;
  }> {
    return this.session.health().then(() => ({
      dialect: 'postgres',
      healthy: true,
    }));
  }

  public close(): Promise<void> {
    return this.session.close();
  }
}

class ReadOnlyPostgresTransaction
implements AsyncEntityPersistenceDatabase {
  public constructor(
    private readonly database: AsyncEntityPersistenceDatabase,
  ) {}

  public execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    assertReadOnlyPostgresSql(sql);
    return this.database.execute<Row>(sql, parameters);
  }
}

function assertReadOnlyPostgresSql(sql: string): void {
  const normalized = sql.replace(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"/gu,
    '',
  ).trimStart().toUpperCase();
  if (
    !normalized.startsWith('SELECT ')
    && !normalized.startsWith('SELECT\n')
    && !normalized.startsWith('WITH ')
    && !normalized.startsWith('WITH\n')
    && !normalized.startsWith('SHOW ')
    && !normalized.startsWith('VALUES ')
  ) {
    throw new Error('Read-only APP Database inspection cannot mutate state');
  }
  if (/\b(?:INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE|CALL)\b/u
    .test(normalized)) {
    throw new Error('Read-only APP Database inspection cannot mutate state');
  }
}

type AtomicPostgresOperation = <Result>(
  operation: (
    transaction: AsyncAppPersistenceTransaction,
  ) => Promise<Result>,
) => Promise<Result>;

const NO_STALE_CLAIM_BEFORE = '1970-01-01T00:00:00.000Z';

function postgresTarPersistence(
  database: AsyncAppPersistenceTransaction,
  atomic: AtomicPostgresOperation,
  execution: RemoteAppPersistenceExecution,
  executionHost: RemoteAppPersistenceExecutionHost,
): AsyncPersistenceModule<TarPersistence> {
  return {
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
    logActionSet: async (transactionId, actions) => {
      validateActionDependencies(actions);
      await atomic(async (transaction) => {
        for (const action of actions) {
          await transaction.tar.logAction(
            transactionId,
            action.actionIndex,
            action.targetSystem,
            action.transformedPayload,
            action.operation,
            action.targetId,
            action.mappingIntent,
            action.dependencyActionIndexes,
          );
        }
      });
    },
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
    markActionDeliveryExhausted: (action) =>
      execution.markActionDeliveryExhausted(executionHost, action),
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
    updateActionStatus: (transactionId, actionIndex, status) =>
      tarOperation(
        'update action status',
        () => execution.updateActionStatus(
          executionHost,
          transactionId,
          actionIndex,
          status,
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

async function deleteExpiredPostgresSyncRecords(
  database: AsyncAppPersistenceTransaction,
  retentionDays: number,
  dialect: RemoteAppPersistenceDialect,
): Promise<number> {
  const retentionColumn = (await database.execute<{
    exists: boolean | number | string;
  }>(`
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = 'desired_projections'
    ) AS exists
  `)).rows[0]?.exists;
  const desiredReference = (
    retentionColumn === true ||
    Number(retentionColumn) === 1
  )
    ? `
      AND NOT EXISTS (
        SELECT 1
        FROM desired_projections
        WHERE desired_projections.polling_run_id = candidate.id
      )
    `
    : '';
  const expired = `
    SELECT ${dialect === 'postgres' ? '' : 'DISTINCT '}candidate.id
    FROM polling_runs AS candidate
    WHERE candidate.completed_at < CURRENT_TIMESTAMP -
      (?::double precision * interval '1 day')
      AND candidate.status <> 'RUNNING'
      AND EXISTS (
        SELECT 1
        FROM polling_runs AS latest
        WHERE latest.system_id = candidate.system_id
          AND (
            latest.entity_id = candidate.entity_id
            OR (
              latest.entity_id IS NULL
              AND candidate.entity_id IS NULL
            )
          )
          AND latest.status = 'SUCCESS'
          AND (
            latest.completed_at > candidate.completed_at
            OR (
              latest.completed_at = candidate.completed_at
              AND latest.id > candidate.id
            )
          )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM sync_runs
        INNER JOIN actions
          ON actions.transaction_id = sync_runs.trigger_id
        WHERE sync_runs.id = candidate.sync_run_id
          AND actions.status IN ('PENDING', 'PROCESSING')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM sync_logs
        WHERE sync_logs.polling_run_id = candidate.id
          AND sync_logs.reconciliation_state = 'PENDING_MANUAL_REVIEW'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM sync_bootstrap_runs
        WHERE (
          sync_bootstrap_runs.source_polling_run_id = candidate.id
          OR sync_bootstrap_runs.target_polling_run_id = candidate.id
        )
        AND sync_bootstrap_runs.status IN (
          'BOOTSTRAPPING',
          'AWAITING_REVIEW',
          'AWAITING_ACTIVATION',
          'SUCCESS'
        )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM sync_bootstrap_runs
        INNER JOIN sync_bootstrap_review_cases
          ON sync_bootstrap_review_cases.bootstrap_run_id =
            sync_bootstrap_runs.id
        WHERE (
          sync_bootstrap_runs.source_polling_run_id = candidate.id
          OR sync_bootstrap_runs.target_polling_run_id = candidate.id
        )
        AND sync_bootstrap_review_cases.state = 'OPEN'
        AND sync_bootstrap_review_cases.snapshot_status = 'CURRENT'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM sync_schedules
        INNER JOIN sync_runs
          ON sync_runs.id = sync_schedules.active_run_id
        WHERE sync_runs.id = candidate.sync_run_id
      )
      ${desiredReference}
  `;
      if (dialect !== 'postgres') {
        const pollingRunIds = (await database.execute<{ id: string }>(
          expired,
          [retentionDays],
        )).rows.map((row) => row.id);
        let deletedLogs = 0;
        let deletedSnapshots = 0;
        for (let offset = 0; offset < pollingRunIds.length; offset += 500) {
          const batch = pollingRunIds.slice(offset, offset + 500);
          const placeholders = batch.map(() => '?').join(', ');
          deletedLogs += (await database.execute(`
            DELETE FROM sync_logs
            WHERE polling_run_id IN (${placeholders})
          `, batch)).affectedRows;
          deletedSnapshots += (await database.execute(`
            DELETE FROM polling_runs
            WHERE id IN (${placeholders})
          `, batch)).affectedRows;
        }
        const deletedRuns = (await database.execute(`
          DELETE FROM sync_runs
          WHERE completed_at < CURRENT_TIMESTAMP -
            (?::double precision * interval '1 day')
            AND NOT EXISTS (
              SELECT 1
              FROM sync_schedules
              WHERE sync_schedules.active_run_id = sync_runs.id
            )
            AND NOT EXISTS (
              SELECT 1
              FROM polling_runs
              WHERE polling_runs.sync_run_id = sync_runs.id
            )
            AND NOT EXISTS (
              SELECT 1
              FROM actions
              WHERE actions.transaction_id = sync_runs.trigger_id
                AND actions.status IN ('PENDING', 'PROCESSING')
            )
            AND NOT EXISTS (
              SELECT 1
              FROM sync_bootstrap_runs
              WHERE sync_bootstrap_runs.sync_run_id = sync_runs.id
            )
        `, [retentionDays])).affectedRows;
        return deletedLogs + deletedSnapshots + deletedRuns;
      }
  const deletedLogs = (await database.execute(`
    DELETE FROM sync_logs
    WHERE polling_run_id IN (${expired})
  `, [retentionDays])).affectedRows;
  const deletedSnapshots = (await database.execute(`
    DELETE FROM polling_runs
    WHERE id IN (${
      dialect === 'postgres'
        ? expired
        : `SELECT expired.id FROM (${expired}) AS expired`
    })
  `, [retentionDays])).affectedRows;
  const deletedRuns = (await database.execute(`
    DELETE FROM sync_runs
    WHERE completed_at < CURRENT_TIMESTAMP -
      (?::double precision * interval '1 day')
      AND NOT EXISTS (
        SELECT 1
        FROM sync_schedules
        WHERE sync_schedules.active_run_id = sync_runs.id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM polling_runs
        WHERE polling_runs.sync_run_id = sync_runs.id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM actions
        WHERE actions.transaction_id = sync_runs.trigger_id
          AND actions.status IN ('PENDING', 'PROCESSING')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM sync_bootstrap_runs
        WHERE sync_bootstrap_runs.sync_run_id = sync_runs.id
      )
  `, [retentionDays])).affectedRows;
  return deletedLogs + deletedSnapshots + deletedRuns;
}

async function readPostgresSyncObservability(
  database: AsyncAppPersistenceTransaction,
): Promise<SyncObservability> {
  const schedules = (await database.execute<{
    process_name: string;
    enabled: number | boolean;
    next_due_at: string;
    active_run_id: string | null;
    lease_owner: string | null;
    lease_expires_at: string | null;
  }>(`
    SELECT process_name, enabled, next_due_at, active_run_id,
           lease_owner, lease_expires_at
    FROM sync_schedules
    ORDER BY process_name
  `)).rows;
  const runs = (await database.execute<{
    id: string;
    process_name: string;
    phase: string;
    attempts: number;
    lease_owner: string | null;
    lease_expires_at: string | null;
    updated_at: string;
  }>(`
    SELECT id, process_name, phase, attempts, lease_owner,
           lease_expires_at, updated_at
    FROM sync_runs
    WHERE completed_at IS NULL
    ORDER BY created_at
  `)).rows;
  const snapshot = (await database.execute<{
    success: number;
    incomplete: number;
    records: number;
  }>(`
    SELECT
      COALESCE(SUM(
        CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END
      ), 0)::integer AS success,
      COALESCE(SUM(
        CASE WHEN status <> 'SUCCESS' THEN 1 ELSE 0 END
      ), 0)::integer AS incomplete,
      COALESCE(SUM(record_count), 0)::integer AS records
    FROM polling_runs
  `)).rows[0] ?? { success: 0, incomplete: 0, records: 0 };
  const actionRows = (await database.execute<{
    status: string;
    count: number;
  }>(`
    SELECT status, COUNT(*)::integer AS count
    FROM actions
    GROUP BY status
  `)).rows;
  const retry = (await database.execute<{ count: number }>(`
    SELECT COALESCE(SUM(
      CASE WHEN status = 'RETRY_PENDING' THEN 1 ELSE 0 END
    ), 0)::integer AS count
    FROM results
  `)).rows[0]?.count ?? 0;
  const ambiguous = (await database.execute<{ count: number }>(`
    SELECT COUNT(*)::integer AS count
    FROM action_delivery_attempts AS latest
    WHERE latest.ambiguous = 1
      AND latest.attempt_number = (
        SELECT MAX(attempt.attempt_number)
        FROM action_delivery_attempts AS attempt
        WHERE attempt.action_id = latest.action_id
      )
  `)).rows[0]?.count ?? 0;
  const review = (await database.execute<{
    id: string;
    sync_run_id: string;
    source: 'NORMAL_SYNC' | 'BOOTSTRAP';
    reason: string;
    created_at: string;
  }>(`
    SELECT id, sync_run_id, source, reason, created_at
    FROM (
      SELECT id, sync_run_id, 'NORMAL_SYNC' AS source,
             reconciliation_state AS reason, created_at
      FROM sync_logs
      WHERE reconciliation_state = 'PENDING_MANUAL_REVIEW'
      UNION ALL
      SELECT review.id, bootstrap.sync_run_id, 'BOOTSTRAP' AS source,
             'OPEN_BOOTSTRAP_REVIEW' AS reason, review.created_at
      FROM sync_bootstrap_review_cases AS review
      INNER JOIN sync_bootstrap_runs AS bootstrap
        ON bootstrap.id = review.bootstrap_run_id
      WHERE review.state = 'OPEN'
    ) AS oldest
    ORDER BY created_at
    LIMIT 1
  `)).rows[0];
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


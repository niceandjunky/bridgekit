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
import { randomUUID } from 'node:crypto';
import { validateActionDependencies } from '../contracts/action-dependency.js';
import {
  type ActionDefinition,
  type DeliveryAttemptRecord,
  type PendingAction,
  type PendingTrigger,
  type StoredResult,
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
} from './remote-app-persistence-execution.js';
import {
  createPostgresSyncPersistence,
  type PostgresSyncPersistenceModule,
} from './postgres-sync-persistence.js';

export type { RemoteAppPersistenceDialect } from
  './remote-app-persistence-execution.js';

export interface RemoteAppPersistenceOptions {
  readonly dialect: RemoteAppPersistenceDialect;
  readonly execution?: RemoteAppPersistenceExecution;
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
    const row = (await this.execute<{ internal_id: string }>(`
      SELECT internal_id
      FROM mappings
      WHERE entity_id = ?
        AND system_id IN (?, 'system-' || ?)
        AND external_id = ?
        AND state = 'MAPPED'
      LIMIT 1
    `, [entityId, systemId, systemId, externalId])).rows[0];
    return row?.internal_id;
  }

  public async resolveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<string | undefined> {
    return (await this.execute<{ external_id: string }>(`
      SELECT target.external_id
      FROM mappings AS source
      INNER JOIN mappings AS target
        ON target.entity_id = source.entity_id
       AND target.internal_id = source.internal_id
       AND target.system_id = ?
       AND target.state = 'MAPPED'
      WHERE source.entity_id = ?
        AND (source.internal_id = ? OR source.external_id = ?)
        AND source.state = 'MAPPED'
      LIMIT 1
    `, [
      targetSystem,
      entityId,
      internalId,
      internalId,
    ])).rows[0]?.external_id;
  }

  public async getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<{
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined> {
    const row = (await this.execute<{
      external_id: string;
      delivered_projection: string | Record<string, unknown> | null;
    }>(`
      SELECT mappings.external_id,
             desired_projections.delivered_projection
      FROM mappings
      LEFT JOIN desired_projections
        ON desired_projections.entity_id = mappings.entity_id
       AND desired_projections.internal_id = mappings.internal_id
       AND desired_projections.target_system_id = mappings.system_id
      WHERE mappings.entity_id = ?
        AND mappings.internal_id = ?
        AND mappings.system_id = ?
        AND mappings.state = 'MAPPED'
      LIMIT 1
    `, [entityId, internalId, targetSystem])).rows[0];
    if (row === undefined) return undefined;
    return {
      externalId: row.external_id,
      deliveredProjection: row.delivered_projection === null
        ? undefined
        : parseJsonObject(row.delivered_projection),
    };
  }

  public replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void> {
    return this.atomic(async (transaction) => {
      const active = (await transaction.execute<{
        id: string;
        internal_id: string;
        external_id: string;
      }>(`
        SELECT id, internal_id, external_id
        FROM mappings
        WHERE entity_id = ?
          AND system_id = ?
          AND (internal_id = ? OR external_id = ?)
          AND state = 'MAPPED'
        FOR UPDATE
      `, [entityId, targetSystem, internalId, externalId])).rows;
      if (active.some((mapping) =>
        mapping.internal_id === internalId &&
        mapping.external_id === externalId,
      )) {
        return;
      }
      for (const mapping of active) {
        await transaction.execute(`
          UPDATE mappings
          SET
            state = 'ARCHIVED',
            updated_at = CURRENT_TIMESTAMP,
            archived_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `, [mapping.id]);
      }
      await transaction.execute(`
        INSERT INTO mappings (
          id, entity_id, system_id, internal_id, external_id, state
        ) VALUES (?, ?, ?, ?, ?, 'MAPPED')
      `, [randomUUID(), entityId, targetSystem, internalId, externalId]);
    });
  }

  public updateDeliveredProjection(
    entityId: string,
    internalId: string,
    targetSystem: string,
    projection: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    return this.execute(`
      UPDATE desired_projections
      SET
        delivered_projection = ?,
        delivered_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ?
        AND internal_id = ?
        AND target_system_id = ?
    `, [
      JSON.stringify(projection),
      entityId,
      internalId,
      targetSystem,
    ]).then(() => undefined);
  }

  public archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<void> {
    return this.execute(`
      UPDATE mappings
      SET
        state = 'ARCHIVED',
        updated_at = CURRENT_TIMESTAMP,
        archived_at = CURRENT_TIMESTAMP
      WHERE entity_id = ?
        AND system_id = ?
        AND internal_id = ?
        AND state = 'MAPPED'
    `, [entityId, targetSystem, internalId]).then(() => undefined);
  }

  public archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void> {
    return this.execute(`
      UPDATE mappings
      SET
        state = 'ARCHIVED',
        updated_at = CURRENT_TIMESTAMP,
        archived_at = CURRENT_TIMESTAMP
      WHERE entity_id = ?
        AND system_id = ?
        AND external_id = ?
        AND state = 'MAPPED'
    `, [entityId, targetSystem, externalId]).then(() => undefined);
  }

  public async isDuplicate(
    sourceSystem: string,
    sourceId: string,
    ttlMs: number,
  ): Promise<boolean> {
    await this.execute(
      'DELETE FROM dedup_cache WHERE seen_at < ?',
      [new Date(Date.now() - ttlMs).toISOString()],
    );
    return (await this.execute(`
      SELECT 1
      FROM dedup_cache
      WHERE source_system = ? AND source_id = ?
    `, [sourceSystem, sourceId])).rows.length > 0;
  }

  public cacheEvent(
    sourceSystem: string,
    sourceId: string,
  ): Promise<void> {
    return this.execute(`
      INSERT INTO dedup_cache (source_system, source_id, seen_at)
      VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(source_system, source_id)
      DO UPDATE SET seen_at = EXCLUDED.seen_at
    `, [sourceSystem, sourceId]).then(() => undefined);
  }

  public deleteExpiredRecords(retentionDays: number): Promise<number> {
    return this.atomic((transaction) =>
      deleteExpiredPostgresRecords(
        transaction,
        retentionDays,
        this.dialect,
      ),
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
      this.dialect,
      this.remoteOptions.execution,
      session,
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
      remoteOptions.dialect,
      remoteOptions.execution,
      this.database,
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

function postgresTarPersistence(
  database: AsyncAppPersistenceTransaction,
  atomic: AtomicPostgresOperation,
  dialect: RemoteAppPersistenceDialect,
  execution: RemoteAppPersistenceExecution | undefined,
  executionDatabase: AsyncEntityPersistenceDatabase,
): AsyncPersistenceModule<TarPersistence> {
  return {
    listPendingTriggers: (staleBefore, limit) => tarOperation(
      'list pending triggers',
      async () => (await database.execute<
        PendingTrigger & Record<string, unknown>
      >(`
        SELECT id, source_system, event_type, raw_payload, processing_attempts
        FROM triggers
        WHERE status = 'pending'
          OR (status = 'processing' AND processing_started_at < ?)
        ORDER BY created_at
        LIMIT ?
      `, [staleBefore, limit])).rows,
    ),
    loadResult: (transactionId, actionIndex) => tarOperation(
      'load result',
      async () => (await database.execute<StoredResult & Record<string, unknown>>(`
        SELECT status, http_status, response_payload
        FROM results
        WHERE transaction_id = ? AND action_index = ?
      `, [transactionId, actionIndex])).rows[0],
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
    logTrigger: (transactionId, sourceSystem, eventType, sourceId, rawPayload) =>
      tarOperation('log trigger', async () => {
        await database.execute(`
          INSERT INTO triggers (
            id, source_system, event_type, source_id, raw_payload,
            status, idempotency_key
          ) VALUES (?, ?, ?, ?, ?, 'pending', ?)
        `, [
          transactionId,
          sourceSystem,
          eventType,
          sourceId,
          JSON.stringify(rawPayload),
          `${transactionId}#trigger`,
        ]);
      }),
    logAction: (
      transactionId,
      actionIndex,
      targetSystem,
      transformedPayload,
      operation,
      targetId,
      mappingIntent,
      dependencyActionIndexes,
    ) => logRemoteAction(
      database,
      executionDatabase,
      execution,
      transactionId,
      actionIndex,
      targetSystem,
      transformedPayload,
      operation,
      targetId,
      mappingIntent,
      dependencyActionIndexes,
      dialect,
    ),
    listPendingActions: (staleBefore, limit) => tarOperation(
      'list pending actions',
      async () => (await database.execute<PendingAction & Record<string, unknown>>(`
        SELECT
          id, transaction_id, action_index, target_system, transformed_payload,
          status, idempotency_key, operation, target_id, mapping_intent,
          delivery_attempts, delivery_phase, delivery_completed_at,
          delivery_http_status, delivery_external_id, delivery_response_payload,
          dependency_action_indexes
        FROM actions
        WHERE status = 'PENDING'
          OR (
            status = 'PROCESSING'
            AND COALESCE(
              delivery_started_at, updated_at, created_at
            ) < ?
          )
        ORDER BY created_at, action_index
        LIMIT ?
      `, [staleBefore, limit])).rows.map(normalizePendingAction),
    ),
    claimAction: (actionId, staleBefore = '') => tarOperation(
      'claim action',
      async () => {
        if (dialect !== 'postgres') {
          return claimMysqlAction(atomic, actionId, staleBefore);
        }
        const updated = await database.execute(`
          UPDATE actions
          SET
            status = 'PROCESSING',
            delivery_started_at = CURRENT_TIMESTAMP,
            delivery_attempts = delivery_attempts + 1,
            delivery_error = NULL
          WHERE id = ?
            AND (
              status = 'PENDING'
              OR (
                status = 'PROCESSING'
                AND COALESCE(
                  delivery_started_at, updated_at, created_at
                ) < ?
              )
            )
            AND NOT EXISTS (
              SELECT 1
              FROM jsonb_array_elements_text(
                COALESCE(
                  actions.dependency_action_indexes, '[]'
                )::jsonb
              ) AS dependency(value)
              LEFT JOIN actions AS prerequisite
                ON prerequisite.transaction_id = actions.transaction_id
               AND prerequisite.action_index::text = dependency.value
              WHERE prerequisite.id IS NULL
                 OR prerequisite.status <> 'SUCCESS'
            )
        `, [actionId, staleBefore]);
        return updated.affectedRows === 1;
      },
    ),
    loadAction: (actionId) => tarOperation(
      'load action',
      async () => {
        const row = (await database.execute<
          PendingAction & Record<string, unknown>
        >(`
          SELECT
            id, transaction_id, action_index, target_system, transformed_payload,
            status, idempotency_key, operation, target_id, mapping_intent,
            delivery_attempts, delivery_phase, delivery_completed_at,
            delivery_http_status, delivery_external_id, delivery_response_payload,
            dependency_action_indexes
          FROM actions
          WHERE id = ?
        `, [actionId])).rows[0];
        return row === undefined ? undefined : normalizePendingAction(row);
      },
    ),
    recordDeliveryAttempt: (record) => atomic(async (transaction) => {
      await recordPostgresDeliveryAttempt(transaction, record);
    }),
    markActionDeliveryExhausted: (action) => atomic(async (transaction) => {
      const message = 'ACTION_DELIVERY_ATTEMPTS_EXHAUSTED';
      await logPostgresResult(
        transaction,
        action.transaction_id,
        action.action_index,
        action.delivery_http_status,
        action.delivery_response_payload === null
          ? null
          : JSON.parse(action.delivery_response_payload),
        'FAILED',
        message,
      );
      await transaction.execute(`
        UPDATE actions
        SET status = 'FAILED', delivery_error = ?
        WHERE id = ?
      `, [message, action.id]);
    }),
    logResult: (
      transactionId,
      actionIndex,
      httpStatus,
      responsePayload,
      status,
      message,
    ) => logPostgresResult(
      database,
      transactionId,
      actionIndex,
      httpStatus,
      responsePayload,
      status,
      message,
    ),
    updateActionStatus: (transactionId, actionIndex, status) => tarOperation(
      'update action status',
      async () => {
        await database.execute(`
          UPDATE actions
          SET status = ?, updated_at = CURRENT_TIMESTAMP
          WHERE transaction_id = ? AND action_index = ?
        `, [status, transactionId, actionIndex]);
      },
    ),
    claimTrigger: (transactionId, staleBefore = '') => tarOperation(
      'claim trigger',
      async () => {
        const updated = await database.execute(`
          UPDATE triggers
          SET
            status = 'processing',
            processing_started_at = CURRENT_TIMESTAMP,
            processing_attempts = processing_attempts + 1,
            processing_error = NULL
          WHERE id = ?
            AND (
              status = 'pending'
              OR (
                status = 'processing'
                AND processing_started_at < ?
              )
            )
        `, [transactionId, staleBefore]);
        return updated.affectedRows === 1;
      },
    ),
    updateTriggerStatus: (
      transactionId,
      status,
      error,
    ) => tarOperation('update trigger status', async () => {
      await database.execute(`
        UPDATE triggers
        SET status = ?, processing_error = ?
        WHERE id = ?
      `, [status, error ?? null, transactionId]);
    }),
  };
}

async function claimMysqlAction(
  atomic: AtomicPostgresOperation,
  actionId: string,
  staleBefore: string,
): Promise<boolean> {
  return atomic(async (transaction) => {
    const action = (await transaction.execute<{
      id: string;
      transaction_id: string;
      status: string;
      dependency_action_indexes: unknown;
      delivery_started_at: string | Date | null;
      updated_at: string | Date;
      created_at: string | Date;
    }>(`
      SELECT
        id, transaction_id, status, dependency_action_indexes,
        delivery_started_at, updated_at, created_at
      FROM actions
      WHERE id = ?
      FOR UPDATE
    `, [actionId])).rows[0];
    if (action === undefined || !actionIsClaimable(action, staleBefore)) {
      return false;
    }
    const dependencyIndexes = parseDependencyActionIndexes(
      action.dependency_action_indexes,
    );
    if (dependencyIndexes.length > 0) {
      const prerequisites = (await transaction.execute<{
        action_index: number;
        status: string;
      }>(`
        SELECT action_index, status
        FROM actions
        WHERE transaction_id = ?
      `, [action.transaction_id])).rows;
      const prerequisiteStatus = new Map(
        prerequisites.map((row) => [Number(row.action_index), row.status]),
      );
      if (dependencyIndexes.some((index) =>
        prerequisiteStatus.get(index) !== 'SUCCESS')) {
        return false;
      }
    }
    const updated = await transaction.execute(`
      UPDATE actions
      SET
        status = 'PROCESSING',
        delivery_started_at = CURRENT_TIMESTAMP,
        delivery_attempts = delivery_attempts + 1,
        delivery_error = NULL
      WHERE id = ?
    `, [actionId]);
    return updated.affectedRows === 1;
  });
}

function actionIsClaimable(
  action: {
    status: string;
    delivery_started_at: string | Date | null;
    updated_at: string | Date;
    created_at: string | Date;
  },
  staleBefore: string,
): boolean {
  if (action.status === 'PENDING') return true;
  if (action.status !== 'PROCESSING') return false;
  const previousAttemptAt =
    action.delivery_started_at ?? action.updated_at ?? action.created_at;
  const timestamp = previousAttemptAt instanceof Date
    ? previousAttemptAt.toISOString()
    : previousAttemptAt;
  return staleBefore !== '' && timestamp < staleBefore;
}

function parseDependencyActionIndexes(value: unknown): readonly number[] {
  if (value === null || value === undefined) return [];
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  if (
    !Array.isArray(parsed)
    || parsed.some((index) => !Number.isInteger(index))
  ) {
    throw new Error('Invalid Action dependency indexes in APP Database');
  }
  return parsed as number[];
}

async function logRemoteAction(
  legacyDatabase: AsyncEntityPersistenceDatabase,
  executionDatabase: AsyncEntityPersistenceDatabase,
  execution: RemoteAppPersistenceExecution | undefined,
  transactionId: string,
  actionIndex: number,
  targetSystem: string,
  transformedPayload: unknown,
  operation?: ActionDefinition['operation'],
  targetId?: string,
  mappingIntent?: ActionDefinition['mappingIntent'],
  dependencyActionIndexes?: readonly number[],
  dialect: RemoteAppPersistenceDialect = 'postgres',
): Promise<string> {
  if (execution === undefined) {
    return logPostgresAction(
      legacyDatabase,
      transactionId,
      actionIndex,
      targetSystem,
      transformedPayload,
      operation,
      targetId,
      mappingIntent,
      dependencyActionIndexes,
      dialect,
    );
  }
  try {
    return await execution.logAction(executionDatabase, {
      transactionId,
      actionIndex,
      targetSystem,
      transformedPayload,
      operation,
      targetId,
      mappingIntent,
      dependencyActionIndexes,
    });
  } catch (error) {
    if (error instanceof TriggerLogError) throw error;
    throw new TriggerLogError(
      `Failed to log action: ${errorMessage(error)}`,
    );
  }
}

async function logPostgresAction(
  database: AsyncEntityPersistenceDatabase,
  transactionId: string,
  actionIndex: number,
  targetSystem: string,
  transformedPayload: unknown,
  operation?: ActionDefinition['operation'],
  targetId?: string,
  mappingIntent?: ActionDefinition['mappingIntent'],
  dependencyActionIndexes?: readonly number[],
  dialect: RemoteAppPersistenceDialect = 'postgres',
): Promise<string> {
  const idempotencyKey = `${transactionId}#${actionIndex}#action`;
  try {
    const id = randomUUID();
    const row = (await database.execute<{ id: string }>(`
      INSERT INTO actions (
        id, transaction_id, action_index, target_system,
        transformed_payload, status, idempotency_key, operation,
        target_id, mapping_intent, dependency_action_indexes
      ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)
      ON CONFLICT(transaction_id, action_index) DO UPDATE SET
        target_system = EXCLUDED.target_system,
        transformed_payload = EXCLUDED.transformed_payload,
        status = EXCLUDED.status,
        idempotency_key = EXCLUDED.idempotency_key,
        operation = EXCLUDED.operation,
        target_id = EXCLUDED.target_id,
        mapping_intent = EXCLUDED.mapping_intent,
        dependency_action_indexes = EXCLUDED.dependency_action_indexes,
        updated_at = CURRENT_TIMESTAMP
      RETURNING id
    `, [
    id,
      transactionId,
      actionIndex,
      targetSystem,
      transformedPayload === null || transformedPayload === undefined
        ? null
        : JSON.stringify(transformedPayload),
      idempotencyKey,
      operation ?? null,
      targetId ?? null,
      mappingIntent === undefined ? null : JSON.stringify(mappingIntent),
      dependencyActionIndexes === undefined
        ? null
        : JSON.stringify(dependencyActionIndexes),
    ])).rows[0];
    if (dialect !== 'postgres') {
      return (await database.execute<{ id: string }>(`
        SELECT id
        FROM actions
        WHERE transaction_id = ? AND action_index = ?
      `, [transactionId, actionIndex])).rows[0]?.id ?? id;
    }
    if (row === undefined) {
      throw new Error(`Action ${idempotencyKey} was not returned`);
    }
    return row.id;
  } catch (error) {
    throw new TriggerLogError(
      `Failed to log action: ${errorMessage(error)}`,
    );
  }
}

async function recordPostgresDeliveryAttempt(
  database: AsyncEntityPersistenceDatabase,
  record: DeliveryAttemptRecord,
): Promise<void> {
  const responsePayload = record.responsePayload === null ||
    record.responsePayload === undefined
    ? null
    : JSON.stringify(record.responsePayload);
  const completed = record.deliveryCompleted;
  await database.execute(`
    INSERT INTO action_delivery_attempts (
      id, action_id, attempt_number, phase, status, ambiguous,
      http_status, response_payload, message, idempotency_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    randomUUID(),
    record.actionId,
    record.attemptNumber,
    record.phase,
    record.status,
    record.ambiguous ? 1 : 0,
    record.httpStatus,
    responsePayload,
    record.message ?? null,
    record.idempotencyKey ?? null,
  ]);
  await logPostgresResult(
    database,
    record.transactionId,
    record.actionIndex,
    record.httpStatus,
    record.responsePayload,
    record.status,
    record.message ?? null,
  );
  await database.execute(`
    UPDATE actions
    SET
      status = ?,
      delivery_phase = ?,
      delivery_completed_at = COALESCE(?, delivery_completed_at),
      delivery_http_status = COALESCE(?, delivery_http_status),
      delivery_external_id = COALESCE(?, delivery_external_id),
      delivery_response_payload = COALESCE(
        ?, delivery_response_payload
      ),
      delivery_error = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `, [
    record.nextActionStatus,
    record.nextPhase ?? record.phase,
    completed?.at ?? null,
    completed?.httpStatus ?? null,
    completed?.externalId ?? null,
    completed === undefined
      ? null
      : JSON.stringify(completed.responsePayload),
    record.message ?? null,
    record.actionId,
  ]);
}

async function logPostgresResult(
  database: AsyncEntityPersistenceDatabase,
  transactionId: string,
  actionIndex: number,
  httpStatus: number | null,
  responsePayload: unknown,
  status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING',
  message: string | null = null,
): Promise<void> {
  await tarOperation('log result', async () => {
    await database.execute(`
      INSERT INTO results (
        id, transaction_id, action_index, http_status, response_payload,
        status, message, idempotency_key
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(transaction_id, action_index) DO UPDATE SET
        http_status = EXCLUDED.http_status,
        response_payload = EXCLUDED.response_payload,
        status = EXCLUDED.status,
        message = EXCLUDED.message,
        idempotency_key = EXCLUDED.idempotency_key
    `, [
      randomUUID(),
      transactionId,
      actionIndex,
      httpStatus,
      responsePayload === null || responsePayload === undefined
        ? null
        : JSON.stringify(responsePayload),
      status,
      message,
      `${transactionId}#${actionIndex}#result`,
    ]);
  });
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

function normalizePendingAction(
  row: PendingAction & Record<string, unknown>,
): PendingAction {
  return {
    ...row,
    transformed_payload: stringifyJson(row.transformed_payload),
    mapping_intent: row.mapping_intent === null
      ? null
      : stringifyJson(row.mapping_intent),
    delivery_response_payload: row.delivery_response_payload === null
      ? null
      : stringifyJson(row.delivery_response_payload),
    dependency_action_indexes: row.dependency_action_indexes === null
      ? null
      : stringifyJson(row.dependency_action_indexes),
  };
}

async function deleteExpiredPostgresRecords(
  database: AsyncAppPersistenceTransaction,
  retentionDays: number,
  dialect: RemoteAppPersistenceDialect,
): Promise<number> {
  const expired = `
    SELECT triggers.id
    FROM triggers
    WHERE triggers.created_at < CURRENT_TIMESTAMP -
      (?::double precision * interval '1 day')
      AND NOT EXISTS (
        SELECT 1
        FROM actions
        WHERE actions.transaction_id = triggers.id
          AND actions.status IN ('PENDING', 'PROCESSING')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM sync_runs
        WHERE sync_runs.trigger_id = triggers.id
          AND (
            sync_runs.completed_at IS NULL
            OR EXISTS (
              SELECT 1
              FROM sync_schedules
              WHERE sync_schedules.active_run_id = sync_runs.id
            )
          )
      )
  `;
  if (dialect !== 'postgres') {
    return deleteExpiredMysqlTriggers(
      database,
      expired,
      retentionDays,
    );
  }
  await database.execute(`
    DELETE FROM sync_runs
    WHERE trigger_id IN (${expired})
      AND completed_at IS NOT NULL
  `, [retentionDays]);
  return (await database.execute(`
    DELETE FROM triggers
    WHERE id IN (${
      dialect === 'postgres'
        ? expired
        : `SELECT expired.id FROM (${expired}) AS expired`
    })
  `, [retentionDays])).affectedRows;
}

async function deleteExpiredMysqlTriggers(
  database: AsyncAppPersistenceTransaction,
  expired: string,
  retentionDays: number,
): Promise<number> {
  const triggerIds = (await database.execute<{ id: string }>(
    expired,
    [retentionDays],
  )).rows.map((row) => row.id);
  let deleted = 0;
  for (let offset = 0; offset < triggerIds.length; offset += 500) {
    const batch = triggerIds.slice(offset, offset + 500);
    const placeholders = batch.map(() => '?').join(', ');
    await database.execute(`
      DELETE FROM sync_runs
      WHERE trigger_id IN (${placeholders})
        AND completed_at IS NOT NULL
    `, batch);
    deleted += (await database.execute(`
      DELETE FROM triggers
      WHERE id IN (${placeholders})
    `, batch)).affectedRows;
  }
  return deleted;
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

function parseJsonObject(
  value: string | Record<string, unknown>,
): Record<string, unknown> {
  return typeof value === 'string'
    ? JSON.parse(value) as Record<string, unknown>
    : value;
}

function stringifyJson(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}


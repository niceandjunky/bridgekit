// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type {
  DeliveryAttemptRecord,
  PendingAction,
} from './app-persistence-contract.js';
import type {
  AsyncEntityPersistenceDatabase,
} from '../contracts/entity-persistence.js';
import {
  createAsyncEntityPersistenceMigrationOperations,
  runAsyncEntityPersistenceMigrations,
} from '../contracts/entity-persistence.js';
import type {
  RemoteAppPersistenceExecution,
  RemoteAppPersistenceExecutionHost,
  RemoteAppPersistenceLogAction,
} from './remote-app-persistence-execution-contract.js';
import {
  createRemoteSyncLifecycleEffects,
} from './remote-sync-lifecycle-effects.js';
import {
  normalizeRemotePendingAction,
  parseRemoteJsonObject,
  remoteLogActionDatabase,
  stringifyRemoteJson,
} from './remote-values.js';
import {
  createRemoteSyncRetentionPersistenceEffects,
  deleteExpiredRemoteSyncRecords,
} from './remote-sync-cleanup.js';
import {
  resolveRemoteSyncStatement,
} from './remote-sync-persistence-statements.js';
import {
  migratePostgresAppSchemaInTransaction,
} from './migrations/postgres-schema.js';
import {
  type AsyncEngineMappingPersistenceEffects,
  type EngineMappingState,
} from './engine-identity-state.js';
import {
  classifyEngineTarSyncHistory,
  engineSyncHistoryFact,
} from './engine-sync-lifecycle.js';
import {
  executeAsyncEngineRetentionTarCleanup,
  type AsyncEngineRetentionPersistenceEffects,
} from './engine-retention.js';

export function createPostgresAppPersistenceExecution(
): RemoteAppPersistenceExecution {
  return {
    dialect: 'postgres',

    execute(database, sql, parameters = []) {
      return database.execute(
        adaptPostgresClientSql(sql),
        normalizePostgresParameters(parameters),
      );
    },

    assertReadOnlySql: assertReadOnlyPostgresSql,

    async readonlyTransaction(session, operation) {
      return session.transaction(async (transaction) => {
        await transaction.execute('SET TRANSACTION READ ONLY');
        return operation(transaction);
      });
    },

    migrateEngine: migratePostgresAppSchemaInTransaction,

    migrateEntityPersistence(session, contribution, registry) {
      return runAsyncEntityPersistenceMigrations(
        session,
        contribution,
        registry,
        postgresEntityPersistenceMigrationOperations,
      );
    },

    async acquireMigrationLock(database) {
      await database.execute('SELECT pg_advisory_xact_lock(70102, 24024)');
    },

    syncStatements: {
      read: executePostgresSyncStatementEffect,
      write: executePostgresSyncStatementEffect,
    },

    syncLifecycle: createRemoteSyncLifecycleEffects(
      executePostgresSyncStatementEffect,
    ),

    retentionEffects(host) {
      return createPostgresEngineRetentionPersistenceEffects(host);
    },

    deleteExpiredSyncRecords(host, selection) {
      return deleteExpiredRemoteSyncRecords(
        host,
        selection,
        'candidate.completed_at <= ?::timestamptz',
        'candidate.completed_at < ?::timestamptz',
        `SELECT EXISTS (
          SELECT 1
          FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name = 'desired_projections'
        ) AS table_exists`,
        (database, sql, parameters = []) => postgresSyncExecute(
          { database, transaction: (operation) => operation(database) },
          sql,
          parameters,
        ),
      );
    },

    async loadTriggerStatus(host, transactionId) {
      return (await host.database.execute<{
        status: 'pending' | 'processing' | 'processed' | 'failed';
      }>(`
        SELECT status
        FROM triggers
        WHERE id = $1
      `, [transactionId])).rows[0]?.status;
    },

    async listPendingTriggers(host, staleBefore, limit) {
      return (await host.database.execute<{
        id: string;
        source_system: string;
        event_type: string;
        raw_payload: string;
        processing_attempts: number;
      }>(`
        SELECT id, source_system, event_type, raw_payload, processing_attempts
        FROM triggers
        WHERE status = 'pending'
          OR (status = 'processing' AND processing_started_at < $1)
        ORDER BY created_at
        LIMIT $2
      `, [staleBefore, limit])).rows;
    },

    async loadResult(host, transactionId, actionIndex) {
      return (await host.database.execute<{
        status: string;
        http_status: number | null;
        response_payload: string | null;
      }>(`
        SELECT status, http_status, response_payload
        FROM results
        WHERE transaction_id = $1 AND action_index = $2
      `, [transactionId, actionIndex])).rows[0];
    },

    async logTrigger(
      host,
      transactionId,
      sourceSystem,
      eventType,
      sourceId,
      rawPayload,
    ) {
      const result = await host.database.execute(`
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload,
          status, idempotency_key
        ) VALUES ($1, $2, $3, $4, $5, 'pending', $6)
        ON CONFLICT(id) DO NOTHING
      `, [
        transactionId,
        sourceSystem,
        eventType,
        sourceId,
        JSON.stringify(rawPayload),
        `${transactionId}#trigger`,
      ]);
      return result.affectedRows === 1;
    },

    async claimWebhookDeduplication(
      host,
      sourceSystem,
      sourceId,
      expiresBefore,
    ) {
      const result = await host.database.execute(`
        INSERT INTO dedup_cache (source_system, source_id, seen_at)
        VALUES ($1, $2, CURRENT_TIMESTAMP)
        ON CONFLICT(source_system, source_id)
        DO UPDATE SET seen_at = CURRENT_TIMESTAMP
        WHERE dedup_cache.seen_at <= $3
      `, [sourceSystem, sourceId, expiresBefore]);
      return result.affectedRows === 1;
    },

    async logAction(host, action) {
      const database = remoteLogActionDatabase(host);
      const idempotencyKey =
        `${action.transactionId}#${action.actionIndex}#action`;
      const row = (await database.execute<{ id: string }>(`
        INSERT INTO actions (
          id, transaction_id, action_index, target_system,
          transformed_payload, status, idempotency_key, operation,
          target_id, mapping_intent, dependency_action_indexes
        ) VALUES (
          $1, $2, $3, $4, $5, 'PENDING', $6, $7, $8, $9, $10
        )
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
      `, postgresLogActionParameters(action, idempotencyKey))).rows[0];
      if (row === undefined) {
        throw new Error(`Action ${idempotencyKey} was not returned`);
      }

      return row.id;
    },

    async listPendingActions(host, staleBefore, limit) {
      return (await host.database.execute<
        PendingAction & Record<string, unknown>
      >(`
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
            ) < $1
          )
        ORDER BY created_at, action_index
        LIMIT $2
      `, [staleBefore, limit])).rows.map(normalizeRemotePendingAction);
    },

    async listActionStatuses(host, transactionId) {
      return (await host.database.execute<{
        action_index: number;
        status: 'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED';
      }>(`
        SELECT action_index, status
        FROM actions
        WHERE transaction_id = $1
        ORDER BY action_index
        FOR UPDATE
      `, [transactionId])).rows;
    },

    async claimAction(host, actionId) {
      const updated = await host.database.execute(`
        UPDATE actions
        SET
          status = 'PROCESSING',
          delivery_started_at = CURRENT_TIMESTAMP,
          delivery_attempts = delivery_attempts + 1,
          delivery_error = NULL
        WHERE id = $1
          AND status = 'PENDING'
      `, [actionId]);
      return updated.affectedRows === 1;
    },

    async loadAction(host, actionId) {
      const row = (await host.database.execute<
        PendingAction & Record<string, unknown>
      >(`
        SELECT
          id, transaction_id, action_index, target_system, transformed_payload,
          status, idempotency_key, operation, target_id, mapping_intent,
          delivery_attempts, delivery_phase, delivery_completed_at,
          delivery_http_status, delivery_external_id, delivery_response_payload,
          dependency_action_indexes
        FROM actions
        WHERE id = $1
      `, [actionId])).rows[0];
      return row === undefined ? undefined : normalizeRemotePendingAction(row);
    },

    async recordDeliveryAttempt(host, record) {
      await insertDeliveryAttempt(host.database, record);
    },

    async updateActionFromOutcome(host, record) {
      await updateActionFromAttempt(host.database, record);
    },

    async logResult(
      host,
      transactionId,
      actionIndex,
      httpStatus,
      responsePayload,
      status,
      message,
    ) {
      await insertResult(
        host.database,
        transactionId,
        actionIndex,
        httpStatus,
        responsePayload,
        status,
        message ?? null,
      );
    },

    async updateActionStatus(
      host,
      transactionId,
      actionIndex,
      status,
      error,
    ) {
      await host.database.execute(`
        UPDATE actions
        SET
          status = $1,
          delivery_error = COALESCE($2, delivery_error),
          updated_at = CURRENT_TIMESTAMP
        WHERE transaction_id = $3 AND action_index = $4
      `, [status, error ?? null, transactionId, actionIndex]);
    },

    async claimTrigger(host, transactionId, staleBefore) {
      const updated = await host.database.execute(`
        UPDATE triggers
        SET
          status = 'processing',
          processing_started_at = CURRENT_TIMESTAMP,
          processing_attempts = processing_attempts + 1,
          processing_error = NULL
        WHERE id = $1
          AND (
            status = 'pending'
            OR (
              status = 'processing'
              AND processing_started_at < $2
            )
          )
      `, [transactionId, staleBefore]);
      return updated.affectedRows === 1;
    },

    async updateTriggerStatus(
      host,
      transactionId,
      status,
      error,
    ) {
      await host.database.execute(`
        UPDATE triggers
        SET status = $1, processing_error = $2
        WHERE id = $3
      `, [status, error ?? null, transactionId]);
    },

    async loadCanonicalIdentityCandidates(
      host,
      input,
    ) {
      const { entityId, externalId } = input;
      return (await host.database.execute<{
        internal_id: string;
        system_id: string;
        external_id: string;
        state: EngineMappingState;
      }>(`
        SELECT internal_id, system_id, external_id, state
        FROM mappings
        WHERE entity_id = $1
          AND external_id = $2
      `, [entityId, externalId])).rows.map((row) => ({
        internalId: row.internal_id,
        systemId: row.system_id,
        externalId: row.external_id,
        state: row.state,
      }));
    },

    async loadTargetMappingCandidates(
      host,
      input,
    ) {
      const {
        entityId,
        targetSystemId,
      } = input;
      return (await host.database.execute<{
        source_internal_id: string;
        source_external_id: string;
        source_state: EngineMappingState;
        target_system_id: string | null;
        target_external_id: string | null;
        target_state: EngineMappingState | null;
      }>(`
        SELECT
          source.internal_id AS source_internal_id,
          source.external_id AS source_external_id,
          source.state AS source_state,
          target.system_id AS target_system_id,
          target.external_id AS target_external_id,
          target.state AS target_state
        FROM mappings AS source
        LEFT JOIN mappings AS target
          ON target.entity_id = source.entity_id
         AND target.internal_id = source.internal_id
         AND target.system_id = $1
        WHERE source.entity_id = $2
      `, [targetSystemId, entityId])).rows.map((row) => ({
        sourceInternalId: row.source_internal_id,
        sourceExternalId: row.source_external_id,
        sourceState: row.source_state,
        targetSystemId: row.target_system_id ?? undefined,
        targetExternalId: row.target_external_id ?? undefined,
        targetState: row.target_state ?? undefined,
      }));
    },

    async loadMappedTargetCandidates(
      host,
      input,
    ) {
      const {
        entityId,
        internalId,
        targetSystemId,
      } = input;
      const row = (await host.database.execute<{
        external_id: string;
        state: EngineMappingState;
        delivered_projection: string | Record<string, unknown> | null;
      }>(`
        SELECT mappings.external_id, mappings.state,
               desired_projections.delivered_projection
        FROM mappings
        LEFT JOIN desired_projections
          ON desired_projections.entity_id = mappings.entity_id
         AND desired_projections.internal_id = mappings.internal_id
         AND desired_projections.target_system_id = mappings.system_id
        WHERE mappings.entity_id = $1
          AND mappings.internal_id = $2
          AND mappings.system_id = $3
      `, [entityId, internalId, targetSystemId])).rows;
      return row.map((candidate) => ({
        externalId: candidate.external_id,
        mappingState: candidate.state,
        deliveredProjection: candidate.delivered_projection === null
          ? undefined
          : parseRemoteJsonObject(candidate.delivered_projection),
      }));
    },

    mappingPersistence(host) {
      return postgresMappingPersistenceEffects(host);
    },

    async persistDeliveredProjection(
      host,
      input,
    ) {
      const {
        entityId,
        internalId,
        targetSystemId,
        projection,
        deliveredAt,
      } = input;
      const result = await host.database.execute(`
        UPDATE desired_projections
        SET
          delivered_projection = $1,
          delivered_at = $2,
          updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = $3
          AND internal_id = $4
          AND target_system_id = $5
      `, [
        JSON.stringify(projection),
        deliveredAt,
        entityId,
        internalId,
        targetSystemId,
      ]);
      if (result.affectedRows === 0) {
        throw new Error(
          `No desired projection exists for ${entityId}:${internalId} ` +
            `and ${targetSystemId}`,
        );
      }
    },

    async loadDesiredProjectionState(host, input) {
      const {
        entityId,
        internalId,
        targetSystemId,
      } = input;
      const row = (await host.database.execute<{
        delivered_projection: string | Record<string, unknown> | null;
        delivered_at: string | Date | null;
      }>(`
        SELECT delivered_projection, delivered_at
        FROM desired_projections
        WHERE entity_id = $1
          AND internal_id = $2
          AND target_system_id = $3
        LIMIT 1
      `, [entityId, internalId, targetSystemId])).rows[0];
      if (row === undefined) return undefined;
      return {
        deliveredProjection: row.delivered_projection === null
          ? undefined
          : parseRemoteJsonObject(row.delivered_projection),
        deliveredAt: row.delivered_at === null
          ? undefined
          : row.delivered_at instanceof Date
            ? row.delivered_at.toISOString()
            : row.delivered_at,
      };
    },

    async persistDesiredProjection(host, input) {
      await host.database.execute(`
        INSERT INTO desired_projections (
          entity_id, internal_id, source_system_id, source_external_id,
          target_system_id, projection, source_present, polling_run_id,
          delivered_projection, delivered_at, source_version_kind,
          source_version, desire_generation
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        ON CONFLICT (
          entity_id, source_system_id, target_system_id, internal_id
        ) DO UPDATE SET
          source_external_id = EXCLUDED.source_external_id,
          projection = EXCLUDED.projection,
          source_present = EXCLUDED.source_present,
          polling_run_id = EXCLUDED.polling_run_id,
          delivered_projection = EXCLUDED.delivered_projection,
          delivered_at = EXCLUDED.delivered_at,
          source_version_kind = EXCLUDED.source_version_kind,
          source_version = EXCLUDED.source_version,
          desire_generation = EXCLUDED.desire_generation,
          updated_at = CURRENT_TIMESTAMP
      `, [
        input.entityId,
        input.internalId,
        input.sourceSystemId,
        input.sourceExternalId,
        input.targetSystemId,
        JSON.stringify(input.projection),
        input.sourcePresent,
        input.pollingRunId,
        input.deliveredProjection === undefined
          ? null
          : JSON.stringify(input.deliveredProjection),
        input.deliveredAt ?? null,
        input.sourceVersionKind ?? null,
        input.sourceVersion ?? null,
        input.desireGeneration,
      ]);
    },

    async deleteExpiredRecords(host, selection) {
      return executeAsyncEngineRetentionTarCleanup(
        createPostgresEngineRetentionPersistenceEffects(host),
        selection,
      );
    },
  };
}

function createPostgresEngineRetentionPersistenceEffects(
  host: RemoteAppPersistenceExecutionHost,
): AsyncEngineRetentionPersistenceEffects {
  return {
    mode: 'async',
    tar: {
      transaction: (operation) => host.transaction(async (database) =>
        operation({
          loadCandidates: async (selection) => {
        const candidateRows = (await database.execute<{
          id: string;
          expired: boolean | number | string | null;
          hasPendingDelivery: boolean | number | string | null;
          hasActiveRun: boolean | number | string | null;
          hasSnapshot: boolean | number | string | null;
          hasBootstrapEvidence: boolean | number | string | null;
          hasFailedBootstrap: boolean | number | string | null;
          hasActiveBootstrapReview: boolean | number | string | null;
          hasSuccessfulBootstrap: boolean | number | string | null;
        }
        >(`
          SELECT
            candidate.id,
            candidate.created_at < $1::timestamptz AS expired,
            EXISTS (
              SELECT 1
              FROM actions
              WHERE actions.transaction_id = candidate.id
                AND actions.status IN ('PENDING', 'PROCESSING')
            ) AS hasPendingDelivery,
            EXISTS (
              SELECT 1
              FROM sync_runs
              WHERE sync_runs.trigger_id = candidate.id
                AND (
                  sync_runs.completed_at IS NULL
                  OR EXISTS (
                    SELECT 1
                    FROM sync_schedules
                    WHERE sync_schedules.active_run_id = sync_runs.id
                  )
                )
            ) AS hasActiveRun,
            EXISTS (
              SELECT 1
              FROM sync_runs
              WHERE sync_runs.trigger_id = candidate.id
                AND EXISTS (
                  SELECT 1
                  FROM polling_runs
                  WHERE polling_runs.sync_run_id = sync_runs.id
                )
            ) AS hasSnapshot,
            EXISTS (
              SELECT 1
              FROM sync_runs
              INNER JOIN sync_bootstrap_runs
                ON sync_bootstrap_runs.sync_run_id = sync_runs.id
              WHERE sync_runs.trigger_id = candidate.id
            ) AS hasBootstrapEvidence,
            EXISTS (
              SELECT 1
              FROM sync_runs
              INNER JOIN sync_bootstrap_runs
                ON sync_bootstrap_runs.sync_run_id = sync_runs.id
              WHERE sync_runs.trigger_id = candidate.id
                AND sync_bootstrap_runs.status = 'FAILED'
            ) AS hasFailedBootstrap,
            EXISTS (
              SELECT 1
              FROM sync_runs
              INNER JOIN sync_bootstrap_runs
                ON sync_bootstrap_runs.sync_run_id = sync_runs.id
              WHERE sync_runs.trigger_id = candidate.id
                AND sync_bootstrap_runs.status = 'AWAITING_REVIEW'
            ) AS hasActiveBootstrapReview,
            EXISTS (
              SELECT 1
              FROM sync_runs
              INNER JOIN sync_bootstrap_runs
                ON sync_bootstrap_runs.sync_run_id = sync_runs.id
              WHERE sync_runs.trigger_id = candidate.id
                AND sync_bootstrap_runs.status = 'SUCCESS'
            ) AS hasSuccessfulBootstrap
          FROM triggers AS candidate
          WHERE candidate.created_at <= $1::timestamptz
        `, [selection.cutoffAt])).rows;
        const candidates = candidateRows.map((candidate) => ({
          id: candidate.id,
          expired: candidate.expired,
          hasPendingDelivery: engineSyncHistoryFact(
            candidate,
            'hasPendingDelivery',
          ),
          syncHistory: classifyEngineTarSyncHistory(candidate),
        }));
            return candidates;
          },
          deleteResults: async (triggerIds) =>
            deletePostgresTarRetentionRows(
              triggerIds,
              database,
              'results',
            ),
          deleteDeliveryAttempts: async (triggerIds) =>
            deletePostgresTarRetentionRows(
              triggerIds,
              database,
              'delivery-attempts',
            ),
          deleteActions: async (triggerIds) =>
            deletePostgresTarRetentionRows(
              triggerIds,
              database,
              'actions',
            ),
          deleteCompletedSyncRuns: async (triggerIds) =>
            deletePostgresRetentionIds(
              triggerIds,
              database,
              `sync_runs`,
            ),
          deleteTriggers: async (triggerIds) =>
            deletePostgresRetentionIds(
              triggerIds,
              database,
              `triggers`,
            ),
        })),
    },
    sync: createRemoteSyncRetentionPersistenceEffects(
      host,
      'candidate.completed_at <= ?::timestamptz',
      'candidate.completed_at < ?::timestamptz',
      `SELECT EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = 'desired_projections'
      ) AS table_exists`,
      (database, sql, parameters = []) => postgresSyncExecute(
        { database, transaction: (operation) => operation(database) },
        sql,
        parameters,
      ),
    ),
  };
}

async function deletePostgresRetentionIds(
  ids: readonly string[],
  database: AsyncEntityPersistenceDatabase,
  table: 'sync_runs' | 'triggers',
): Promise<number> {
  let deleted = 0;
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    const placeholders = batch.map(
      (_id, index) => `$${index + 1}`,
    ).join(', ');
    if (table === 'sync_runs') {
      await database.execute(`
            DELETE FROM sync_runs
            WHERE trigger_id IN (${placeholders})
              AND completed_at IS NOT NULL
          `, batch);
    } else {
      deleted += (await database.execute(`
            DELETE FROM triggers
            WHERE id IN (${placeholders})
          `, batch)).affectedRows;
    }
  }
  return deleted;
}

async function deletePostgresTarRetentionRows(
  ids: readonly string[],
  database: AsyncEntityPersistenceDatabase,
  operation: 'results' | 'delivery-attempts' | 'actions',
): Promise<number> {
  let deleted = 0;
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    const placeholders = batch.map(
      (_id, index) => `$${index + 1}`,
    ).join(', ');
    let sql: string;
    if (operation === 'results') {
      sql = `
        DELETE FROM results
        WHERE transaction_id IN (${placeholders})
      `;
    } else if (operation === 'delivery-attempts') {
      sql = `
        DELETE FROM action_delivery_attempts
        WHERE action_id IN (
          SELECT id
          FROM actions
          WHERE transaction_id IN (${placeholders})
        )
      `;
    } else {
      sql = `
        DELETE FROM actions
        WHERE transaction_id IN (${placeholders})
      `;
    }
    deleted += (await database.execute(sql, batch)).affectedRows;
  }
  return deleted;
}

const postgresEntityPersistenceMigrationOperations =
  createAsyncEntityPersistenceMigrationOperations({
    ensureHistoryTable: async (database) => {
      await database.execute(`
        CREATE TABLE IF NOT EXISTS _entity_schema_version (
          name TEXT PRIMARY KEY,
          version INTEGER UNIQUE,
          applied_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        )
      `);
    },
    historyColumns: async (database) =>
      (await database.execute<{ name: string }>(`
        SELECT column_name AS name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = '_entity_schema_version'
      `)).rows.map(({ name }) => name),
  });

function adaptPostgresClientSql(sql: string): string {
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
       AND target.constraint_schema = reference.unique_constraint_schema
      WHERE constraints.table_schema = 'public'
        AND constraints.table_name = '${foreignKeys[2]}'
        AND constraints.constraint_type = 'FOREIGN KEY'
    `;
  }
  return bindPostgresPlaceholders(sql
    .replace(
      /INTEGER PRIMARY KEY AUTOINCREMENT/giu,
      'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY',
    ));
}

function executePostgresSyncStatementEffect<
  Row extends Record<string, unknown>,
>(
  host: RemoteAppPersistenceExecutionHost,
  operation: Parameters<
    RemoteAppPersistenceExecution['syncStatements']['read']
  >[1] | Parameters<
    RemoteAppPersistenceExecution['syncStatements']['write']
  >[1],
  parameters: readonly unknown[] = [],
): Promise<{ rows: Row[]; affectedRows: number }> {
  return postgresSyncExecute(
    host,
    resolveRemoteSyncStatement(operation, parameters),
    parameters,
  );
}

function assertReadOnlyPostgresSql(sql: string): void {
  const normalized = sql.replace(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"/gu,
    '',
  )
    .replace(/--[^\r\n]*|\/\*[\s\S]*?\*\//gu, ' ')
    .trimStart()
    .toUpperCase();
  if (
    !normalized.startsWith('SELECT ') &&
    !normalized.startsWith('SELECT\n') &&
    !normalized.startsWith('WITH ') &&
    !normalized.startsWith('WITH\n') &&
    !normalized.startsWith('SHOW ') &&
    !normalized.startsWith('VALUES ')
  ) {
    throw new Error('Read-only APP Database inspection cannot mutate state');
  }
  if (/\b(?:INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE|CALL)\b/u
      .test(normalized) ||
    /\b(?:NEXTVAL|SETVAL|PG_ADVISORY_LOCK|PG_ADVISORY_UNLOCK(?:_ALL)?|PG_TRY_ADVISORY_LOCK|LO_IMPORT|LO_EXPORT|LO_UNLINK)\s*\(/u
      .test(normalized) ||
    /\bFOR\s+(?:UPDATE|NO\s+KEY\s+UPDATE|SHARE|KEY\s+SHARE)\b/u
      .test(normalized)) {
    throw new Error('Read-only APP Database inspection cannot mutate state');
  }
}

function postgresLogActionParameters(
  action: RemoteAppPersistenceLogAction,
  idempotencyKey: string,
): readonly unknown[] {
  return [
    randomUUID(),
    action.transactionId,
    action.actionIndex,
    action.targetSystem,
    stringifyRemoteJson(action.transformedPayload),
    idempotencyKey,
    action.operation ?? null,
    action.targetId ?? null,
    stringifyRemoteJson(action.mappingIntent),
    stringifyRemoteJson(action.dependencyActionIndexes),
  ];
}

async function insertDeliveryAttempt(
  database: AsyncEntityPersistenceDatabase,
  record: DeliveryAttemptRecord,
): Promise<void> {
  await database.execute(`
    INSERT INTO action_delivery_attempts (
      id, action_id, attempt_number, phase, status, ambiguous,
      http_status, response_payload, message, idempotency_key
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
  `, [
    randomUUID(),
    record.actionId,
    record.attemptNumber,
    record.phase,
    record.status,
    record.ambiguous ? 1 : 0,
    record.httpStatus,
    stringifyRemoteJson(record.responsePayload),
    record.message ?? null,
    record.idempotencyKey ?? null,
  ]);
}

async function updateActionFromAttempt(
  database: AsyncEntityPersistenceDatabase,
  record: DeliveryAttemptRecord,
): Promise<void> {
  const completed = record.deliveryCompleted;
  await database.execute(`
    UPDATE actions
    SET
      status = $1,
      delivery_phase = $2,
      delivery_completed_at = COALESCE($3, delivery_completed_at),
      delivery_http_status = COALESCE($4, delivery_http_status),
      delivery_external_id = COALESCE($5, delivery_external_id),
      delivery_response_payload = COALESCE(
        $6, delivery_response_payload
      ),
      delivery_error = $7,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = $8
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

async function insertResult(
  database: AsyncEntityPersistenceDatabase,
  transactionId: string,
  actionIndex: number,
  httpStatus: number | null,
  responsePayload: unknown,
  status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING',
  message: string | null,
): Promise<void> {
  await database.execute(`
    INSERT INTO results (
      id, transaction_id, action_index, http_status, response_payload,
      status, message, idempotency_key
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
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
    stringifyRemoteJson(responsePayload),
    status,
    message,
    `${transactionId}#${actionIndex}#result`,
  ]);
}

function postgresMappingPersistenceEffects(
  host: RemoteAppPersistenceExecutionHost,
): AsyncEngineMappingPersistenceEffects {
  return {
    mode: 'async',
    transaction: (operation) => host.transaction((database) =>
      operation({
        loadActiveMappings: async (input) => {
          return (await database.execute<{
            id: string;
            internalId: string;
            externalId: string;
          }>(`
            SELECT id,
                   internal_id AS "internalId",
                   external_id AS "externalId"
            FROM mappings
            WHERE entity_id = $1
              AND system_id = $2
              AND (internal_id = $3 OR external_id = $4)
              AND state = 'MAPPED'
            FOR UPDATE
          `, [
            input.entityId,
            input.systemId,
            input.internalId,
            input.externalId,
          ])).rows;
        },
        loadActiveMappingsForArchival: async (input) => {
          const byCanonicalReference = 'internalId' in input;
          return (await database.execute<{
            id: string;
            internalId: string;
            externalId: string;
          }>(`
            SELECT id,
                   internal_id AS "internalId",
                   external_id AS "externalId"
            FROM mappings
            WHERE entity_id = $1
              AND system_id = $2
              AND ${byCanonicalReference ? 'internal_id' : 'external_id'} = $3
              AND state = 'MAPPED'
            FOR UPDATE
          `, [
            input.entityId,
            input.systemId,
            byCanonicalReference ? input.internalId : input.externalId,
          ])).rows;
        },
        archiveMappings: async (mappingIds) => {
          for (const mappingId of mappingIds) {
            await database.execute(`
              UPDATE mappings
              SET
                state = 'ARCHIVED',
                updated_at = CURRENT_TIMESTAMP,
                archived_at = CURRENT_TIMESTAMP
              WHERE id = $1
            `, [mappingId]);
          }
        },
        loadInactiveMapping: async (input) => {
          return (await database.execute<{ id: string }>(`
            SELECT id
            FROM mappings
            WHERE entity_id = $1
              AND system_id = $2
              AND internal_id = $3
              AND external_id = $4
              AND state <> 'MAPPED'
            LIMIT 1
            FOR UPDATE
          `, [
            input.entityId,
            input.systemId,
            input.internalId,
            input.externalId,
          ])).rows[0];
        },
        reactivateMapping: async (mappingId) => {
          await database.execute(`
            UPDATE mappings
            SET state = 'MAPPED',
                updated_at = CURRENT_TIMESTAMP,
                archived_at = NULL
            WHERE id = $1
          `, [mappingId]);
        },
        insertMapping: async (input) => {
          await database.execute(`
            INSERT INTO mappings (
              id, entity_id, system_id, internal_id, external_id, state
            ) VALUES ($1, $2, $3, $4, $5, 'MAPPED')
          `, [
            randomUUID(),
            input.entityId,
            input.systemId,
            input.internalId,
            input.externalId,
          ]);
        },
      })),
  };
}

function postgresSyncExecute<
  Row extends Record<string, unknown> = Record<string, unknown>,
>(
  host: RemoteAppPersistenceExecutionHost,
  sql: string,
  parameters: readonly unknown[] = [],
): Promise<{ rows: Row[]; affectedRows: number }> {
  return host.database.execute<Row>(
    bindPostgresPlaceholders(sql),
    normalizePostgresParameters(parameters),
  );
}

function bindPostgresPlaceholders(sql: string): string {
  let parameter = 0;
  return sql.replaceAll('?', () => `$${++parameter}`);
}

export function normalizePostgresParameters(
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


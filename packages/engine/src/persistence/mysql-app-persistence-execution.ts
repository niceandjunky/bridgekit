// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type {
  AsyncEntityPersistenceDatabase,
} from '../contracts/entity-persistence.js';
import {
  createAsyncEntityPersistenceMigrationOperations,
  runAsyncEntityPersistenceMigrations,
} from '../contracts/entity-persistence.js';
import type {
  DeliveryAttemptRecord,
  PendingAction,
} from './app-persistence-contract.js';
import type {
  RemoteAppPersistenceDialect,
  RemoteAppPersistenceExecution,
} from './remote-app-persistence-execution-contract.js';
import {
  normalizeRemotePendingAction,
  parseRemoteJsonObject,
  recordRemoteDeliveryAttempt,
  remoteLogActionDatabase,
  stringifyRemoteJson,
} from './remote-values.js';
import {
  deleteExpiredRemoteSyncRecords,
} from './remote-sync-cleanup.js';
import {
  resolveMysqlRemoteSyncStatement,
} from './mysql-sync-persistence-statements.js';
import {
  migrateMysqlAppSchemaInTransaction,
} from './migrations/mysql-schema.js';
import {
  planEngineMappingReplacement,
} from './engine-identity-state.js';
import {
  selectEngineTarRetentionIds,
  type EngineTarRetentionCandidate,
} from './engine-retention.js';

const MYSQL_MIGRATION_LOCK = 'bridgekit:app-schema:70102:24024';

function isMysqlDuplicateEntryError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === 'ER_DUP_ENTRY';
}

export function createMysqlAppPersistenceExecution(
  dialect: Exclude<RemoteAppPersistenceDialect, 'postgres'>,
): RemoteAppPersistenceExecution {
  return {
    dialect,

    execute(database, sql, parameters = []) {
      return mysqlExecute(
        database,
        adaptMysqlClientSql(sql),
        parameters,
      );
    },

    assertReadOnlySql: assertReadOnlyMysqlSql,

    readonlyTransaction(session, operation) {
      if (session.readonlyTransaction === undefined) {
        throw new Error(
          'Read-only MySQL APP Database inspection is not supported ' +
            'by this Database Adapter',
        );
      }
      return session.readonlyTransaction(operation);
    },

    migrateEngine: migrateMysqlAppSchemaInTransaction,

    migrateEntityPersistence(session, contribution, registry) {
      return runAsyncEntityPersistenceMigrations(
        session,
        contribution,
        registry,
        mysqlEntityPersistenceMigrationOperations,
      );
    },

    async acquireMigrationLock(database) {
      const acquired = (await database.execute<{ acquired: number | string }>(
        'SELECT GET_LOCK(SHA2(CONCAT(DATABASE(), ?), 256), 30) AS acquired',
        [MYSQL_MIGRATION_LOCK],
      )).rows[0]?.acquired;
      if (Number(acquired) !== 1) {
        throw new Error('Unable to acquire the MySQL APP Database migration lock');
      }
    },

    async releaseMigrationLock(database) {
      await database.execute(
        'SELECT RELEASE_LOCK(SHA2(CONCAT(DATABASE(), ?), 256))',
        [MYSQL_MIGRATION_LOCK],
      );
    },

    executeSync(host, operation, parameters = []) {
      return mysqlExecute(
        host.database,
        resolveMysqlRemoteSyncStatement(operation, parameters),
        parameters,
      );
    },

    deleteExpiredSyncRecords(host, selection) {
      return deleteExpiredRemoteSyncRecords(
        host,
        selection,
        `candidate.completed_at <=
          STR_TO_DATE(?, '%Y-%m-%dT%H:%i:%s.%fZ')`,
        `candidate.completed_at <
          STR_TO_DATE(?, '%Y-%m-%dT%H:%i:%s.%fZ')`,
        `SELECT EXISTS (
          SELECT 1
          FROM information_schema.tables
          WHERE table_schema = DATABASE()
            AND table_name = 'desired_projections'
        ) AS table_exists`,
        (database, sql, parameters = []) => mysqlExecute(
          database,
          sql,
          parameters,
        ),
      );
    },

    async loadTriggerStatus(host, transactionId) {
      return (await mysqlExecute<{
        status: 'pending' | 'processing' | 'processed' | 'failed';
      }>(host.database, `
        SELECT status
        FROM triggers
        WHERE id = ?
      `, [transactionId])).rows[0]?.status;
    },

    async listPendingTriggers(host, staleBefore, limit) {
      return (await mysqlExecute<{
        id: string;
        source_system: string;
        event_type: string;
        raw_payload: string;
        processing_attempts: number;
      }>(host.database, `
        SELECT id, source_system, event_type, raw_payload, processing_attempts
        FROM triggers
        WHERE status = 'pending'
          OR (status = 'processing' AND processing_started_at < ?)
        ORDER BY created_at
        LIMIT ?
      `, [staleBefore, limit])).rows;
    },

    async loadResult(host, transactionId, actionIndex) {
      return (await mysqlExecute<{
        status: string;
        http_status: number | null;
        response_payload: string | null;
      }>(host.database, `
        SELECT status, http_status, response_payload
        FROM results
        WHERE transaction_id = ? AND action_index = ?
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
      try {
        const result = await mysqlExecute(host.database, `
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
        if (result.affectedRows !== 1) {
          throw new Error(
            'Trigger insert did not persist exactly one row',
          );
        }
        return true;
      } catch (error) {
        if (!isMysqlDuplicateEntryError(error)) {
          throw error;
        }
        const duplicate = await mysqlExecute<{ id: string }>(
          host.database,
          `
            SELECT id
            FROM triggers
            WHERE id = ?
            LIMIT 1
          `,
          [transactionId],
        );
        if (duplicate.rows.length === 0) {
          throw error;
        }
        return false;
      }
    },

    async claimWebhookDeduplication(
      host,
      sourceSystem,
      sourceId,
      expiresBefore,
    ) {
      await mysqlExecute(host.database, `
        SET @bridgekit_dedup_claimed = 1
      `);
      await mysqlExecute(host.database, `
        INSERT INTO dedup_cache (source_system, source_id, seen_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON DUPLICATE KEY UPDATE seen_at = IF(
          (@bridgekit_dedup_claimed := seen_at <= ?),
          CURRENT_TIMESTAMP,
          seen_at
        )
      `, [sourceSystem, sourceId, expiresBefore]);
      const claim = await mysqlExecute<{ claimed: number }>(
        host.database,
        `
          SELECT @bridgekit_dedup_claimed AS claimed
        `,
      );
      return Number(claim.rows[0]?.claimed) === 1;
    },

    async logAction(host, action) {
      const database = remoteLogActionDatabase(host);
      const idempotencyKey =
        `${action.transactionId}#${action.actionIndex}#action`;
      const id = randomUUID();
      await mysqlExecute(database, `
        INSERT INTO actions (
          id, transaction_id, action_index, target_system,
          transformed_payload, status, idempotency_key, operation,
          target_id, mapping_intent, dependency_action_indexes
        ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          target_system = VALUES(target_system),
          transformed_payload = VALUES(transformed_payload),
          status = VALUES(status),
          idempotency_key = VALUES(idempotency_key),
          operation = VALUES(operation),
          target_id = VALUES(target_id),
          mapping_intent = VALUES(mapping_intent),
          dependency_action_indexes = VALUES(dependency_action_indexes),
          updated_at = CURRENT_TIMESTAMP
      `, [
        id,
        action.transactionId,
        action.actionIndex,
        action.targetSystem,
        stringifyRemoteJson(action.transformedPayload),
        idempotencyKey,
        action.operation ?? null,
        action.targetId ?? null,
        stringifyRemoteJson(action.mappingIntent),
        stringifyRemoteJson(action.dependencyActionIndexes),
      ]);
      return (await mysqlExecute<{ id: string }>(database, `
        SELECT id
        FROM actions
        WHERE transaction_id = ? AND action_index = ?
      `, [action.transactionId, action.actionIndex])).rows[0]?.id ?? id;
    },

    async listPendingActions(host, staleBefore, limit) {
      return (await mysqlExecute<
        PendingAction & Record<string, unknown>
      >(host.database, `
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
      `, [staleBefore, limit])).rows.map(normalizeRemotePendingAction);
    },

    async claimAction(host, actionId, staleBefore) {
      return host.transaction(async (database) => {
        const action = (await mysqlExecute<{
          id: string;
          transaction_id: string;
          status: string;
          dependency_action_indexes: unknown;
          delivery_started_at: string | Date | null;
          updated_at: string | Date;
          created_at: string | Date;
        }>(database, `
          SELECT
            id, transaction_id, status, dependency_action_indexes,
            delivery_started_at, updated_at, created_at
          FROM actions
          WHERE id = ?
          FOR UPDATE
        `, [actionId])).rows[0];
        if (
          action === undefined ||
          !actionIsClaimable(action, staleBefore)
        ) {
          return false;
        }
        const dependencyIndexes = parseDependencyActionIndexes(
          action.dependency_action_indexes,
        );
        if (dependencyIndexes.length > 0) {
          const prerequisites = (await mysqlExecute<{
            action_index: number;
            status: string;
          }>(database, `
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
        const updated = await mysqlExecute(database, `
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
    },

    async loadAction(host, actionId) {
      const row = (await mysqlExecute<
        PendingAction & Record<string, unknown>
      >(host.database, `
        SELECT
          id, transaction_id, action_index, target_system, transformed_payload,
          status, idempotency_key, operation, target_id, mapping_intent,
          delivery_attempts, delivery_phase, delivery_completed_at,
          delivery_http_status, delivery_external_id, delivery_response_payload,
          dependency_action_indexes
        FROM actions
        WHERE id = ?
      `, [actionId])).rows[0];
      return row === undefined ? undefined : normalizeRemotePendingAction(row);
    },

    async recordDeliveryAttempt(host, record) {
      await recordRemoteDeliveryAttempt(host, record, {
        insertAttempt: insertDeliveryAttempt,
        insertResult,
        updateAction: updateActionFromAttempt,
      });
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
      await mysqlExecute(host.database, `
        UPDATE actions
        SET
          status = ?,
          delivery_error = COALESCE(?, delivery_error),
          updated_at = CURRENT_TIMESTAMP
        WHERE transaction_id = ? AND action_index = ?
      `, [status, error ?? null, transactionId, actionIndex]);
    },

    async claimTrigger(host, transactionId, staleBefore) {
      const updated = await mysqlExecute(host.database, `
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

    async updateTriggerStatus(
      host,
      transactionId,
      status,
      error,
    ) {
      await mysqlExecute(host.database, `
        UPDATE triggers
        SET status = ?, processing_error = ?
        WHERE id = ?
      `, [status, error ?? null, transactionId]);
    },

    async resolveCanonicalIdentity(
      host,
      entityId,
      systemId,
      externalId,
    ) {
      return (await mysqlExecute<{ internal_id: string }>(host.database, `
        SELECT internal_id
        FROM mappings
        WHERE entity_id = ?
          AND system_id IN (?, CONCAT('system-', ?))
          AND external_id = ?
          AND state = 'MAPPED'
        LIMIT 1
      `, [entityId, systemId, systemId, externalId]))
        .rows[0]?.internal_id;
    },

    async resolveMapping(
      host,
      entityId,
      internalId,
      targetSystem,
    ) {
      return (await mysqlExecute<{ external_id: string }>(host.database, `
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
      `, [targetSystem, entityId, internalId, internalId]))
        .rows[0]?.external_id;
    },

    async getMappedTargetState(
      host,
      entityId,
      internalId,
      targetSystem,
    ) {
      const row = (await mysqlExecute<{
        external_id: string;
        delivered_projection: string | Record<string, unknown> | null;
      }>(host.database, `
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
          : parseRemoteJsonObject(row.delivered_projection),
      };
    },

    async replaceMapping(
      host,
      entityId,
      internalId,
      targetSystem,
      externalId,
    ) {
      await host.transaction(async (database) => {
        const active = (await mysqlExecute<{
          id: string;
          internalId: string;
          externalId: string;
        }>(database, `
          SELECT id, internal_id AS internalId, external_id AS externalId
          FROM mappings
          WHERE entity_id = ?
            AND system_id = ?
            AND (internal_id = ? OR external_id = ?)
            AND state = 'MAPPED'
          FOR UPDATE
        `, [entityId, targetSystem, internalId, externalId])).rows;
        const replacement = planEngineMappingReplacement({
          entityId,
          internalId,
          systemId: targetSystem,
          externalId,
        }, active);
        if (replacement === undefined) {
          return;
        }
        for (const mapping of replacement.archive) {
          await mysqlExecute(database, `
            UPDATE mappings
            SET
              state = 'ARCHIVED',
              updated_at = CURRENT_TIMESTAMP,
              archived_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `, [mapping.id]);
        }
        if (replacement.mapping === undefined) return;
        const inactive = (await mysqlExecute<{ id: string }>(database, `
          SELECT id
          FROM mappings
          WHERE entity_id = ?
            AND system_id = ?
            AND internal_id = ?
            AND external_id = ?
            AND state <> 'MAPPED'
          LIMIT 1
          FOR UPDATE
        `, [entityId, targetSystem, internalId, externalId])).rows[0];
        if (inactive !== undefined) {
          await mysqlExecute(database, `
            UPDATE mappings
            SET state = 'MAPPED',
                updated_at = CURRENT_TIMESTAMP,
                archived_at = NULL
            WHERE id = ?
          `, [inactive.id]);
          return;
        }
        await mysqlExecute(database, `
          INSERT INTO mappings (
            id, entity_id, system_id, internal_id, external_id, state
          ) VALUES (?, ?, ?, ?, ?, 'MAPPED')
        `, [randomUUID(), entityId, targetSystem, internalId, externalId]);
      });
    },

    async updateDeliveredProjection(
      host,
      entityId,
      internalId,
      targetSystem,
      projection,
    ) {
      await mysqlExecute(host.database, `
        UPDATE desired_projections
        SET
          delivered_projection = ?,
          delivered_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ?
          AND internal_id = ?
          AND target_system_id = ?
      `, [JSON.stringify(projection), entityId, internalId, targetSystem]);
    },

    async loadDesiredProjectionState(host, entityId, internalId, targetSystem) {
      const row = (await mysqlExecute<{
        delivered_projection: string | Record<string, unknown> | null;
        delivered_at: string | Date | null;
      }>(host.database, `
        SELECT delivered_projection, delivered_at
        FROM desired_projections
        WHERE entity_id = ?
          AND internal_id = ?
          AND target_system_id = ?
        LIMIT 1
      `, [entityId, internalId, targetSystem])).rows[0];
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
      await mysqlExecute(host.database, `
        INSERT INTO desired_projections (
          entity_id, internal_id, source_system_id, source_external_id,
          target_system_id, projection, source_present, polling_run_id,
          delivered_projection, delivered_at, source_version_kind,
          source_version, desire_generation
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          source_external_id = VALUES(source_external_id),
          projection = VALUES(projection),
          source_present = VALUES(source_present),
          polling_run_id = VALUES(polling_run_id),
          delivered_projection = VALUES(delivered_projection),
          delivered_at = VALUES(delivered_at),
          source_version_kind = VALUES(source_version_kind),
          source_version = VALUES(source_version),
          desire_generation = VALUES(desire_generation),
          updated_at = CURRENT_TIMESTAMP
      `, [
        input.entityId,
        input.internalId,
        input.sourceSystemId,
        input.sourceExternalId,
        input.targetSystemId,
        JSON.stringify(input.projection),
        input.sourcePresent ? 1 : 0,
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

    async archiveMapping(
      host,
      entityId,
      internalId,
      targetSystem,
    ) {
      await mysqlExecute(host.database, `
        UPDATE mappings
        SET
          state = 'ARCHIVED',
          updated_at = CURRENT_TIMESTAMP,
          archived_at = CURRENT_TIMESTAMP
        WHERE entity_id = ?
          AND system_id = ?
          AND internal_id = ?
          AND state = 'MAPPED'
      `, [entityId, targetSystem, internalId]);
    },

    async archiveMappingByExternalId(
      host,
      entityId,
      targetSystem,
      externalId,
    ) {
      await mysqlExecute(host.database, `
        UPDATE mappings
        SET
          state = 'ARCHIVED',
          updated_at = CURRENT_TIMESTAMP,
          archived_at = CURRENT_TIMESTAMP
        WHERE entity_id = ?
          AND system_id = ?
          AND external_id = ?
          AND state = 'MAPPED'
      `, [entityId, targetSystem, externalId]);
    },

    async isDuplicate(host, sourceSystem, sourceId, ttlMs) {
      await mysqlExecute(
        host.database,
        'DELETE FROM dedup_cache WHERE seen_at < ?',
        [new Date(Date.now() - ttlMs).toISOString()],
      );
      return (await mysqlExecute(host.database, `
        SELECT 1
        FROM dedup_cache
        WHERE source_system = ? AND source_id = ?
      `, [sourceSystem, sourceId])).rows.length > 0;
    },

    async cacheEvent(host, sourceSystem, sourceId) {
      await mysqlExecute(host.database, `
        INSERT INTO dedup_cache (source_system, source_id, seen_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON DUPLICATE KEY UPDATE seen_at = VALUES(seen_at)
      `, [sourceSystem, sourceId]);
    },

    async deleteExpiredRecords(host, selection) {
      return host.transaction(async (database) => {
        const candidates = (await mysqlExecute<
          EngineTarRetentionCandidate
        >(database, `
          SELECT
            candidate.id,
            candidate.created_at <
              STR_TO_DATE(?, '%Y-%m-%dT%H:%i:%s.%fZ') AS expired,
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
                AND (
                  EXISTS (
                    SELECT 1
                    FROM polling_runs
                    WHERE polling_runs.sync_run_id = sync_runs.id
                  )
                  OR EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE sync_bootstrap_runs.sync_run_id = sync_runs.id
                  )
                )
            ) AS hasProtectedSyncHistory
          FROM triggers AS candidate
          WHERE candidate.created_at <=
            STR_TO_DATE(?, '%Y-%m-%dT%H:%i:%s.%fZ')
        `, [selection.cutoffAt, selection.cutoffAt])).rows;
        const triggerIds = selectEngineTarRetentionIds(candidates);
        let deleted = 0;
        for (let offset = 0; offset < triggerIds.length; offset += 500) {
          const batch = triggerIds.slice(offset, offset + 500);
          const placeholders = batch.map(() => '?').join(', ');
          await mysqlExecute(database, `
            DELETE FROM sync_runs
            WHERE trigger_id IN (${placeholders})
              AND completed_at IS NOT NULL
          `, batch);
          deleted += (await mysqlExecute(database, `
            DELETE FROM triggers
            WHERE id IN (${placeholders})
          `, batch)).affectedRows;
        }
        return deleted;
      });
    },
  };
}

const mysqlEntityPersistenceMigrationOperations =
  createAsyncEntityPersistenceMigrationOperations({
    ensureHistoryTable: async (database) => {
      await database.execute(`
        CREATE TABLE IF NOT EXISTS _entity_schema_version (
          name VARCHAR(191) BINARY PRIMARY KEY,
          version INTEGER UNIQUE,
          applied_at DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6)
        )
      `);
    },
    historyColumns: async (database) =>
      (await database.execute<{ name: string }>(`
        SELECT column_name AS name
        FROM information_schema.columns
        WHERE table_schema = DATABASE()
          AND table_name = '_entity_schema_version'
      `)).rows.map(({ name }) => name),
  });

function adaptMysqlClientSql(sql: string): string {
  const tableInfo = sql.trim().match(
    /^PRAGMA table_info\((['"]?)([A-Za-z_][A-Za-z0-9_]*)\1\)$/iu,
  );
  if (tableInfo?.[2] !== undefined) {
    return `
      SELECT
        column_name AS name,
        data_type AS type,
        CASE WHEN is_nullable = 'NO' THEN 1 ELSE 0 END AS notnull,
        CASE WHEN column_key = 'PRI' THEN 1 ELSE 0 END AS pk,
        column_default AS dflt_value
      FROM information_schema.columns
      WHERE table_schema = DATABASE()
        AND table_name = '${tableInfo[2]}'
      ORDER BY ordinal_position
    `;
  }
  const foreignKeys = sql.trim().match(
    /^PRAGMA foreign_key_list\((['"]?)([A-Za-z_][A-Za-z0-9_]*)\1\)$/iu,
  );
  if (foreignKeys?.[2] !== undefined) {
    return `
      SELECT
        column_name AS \`from\`,
        referenced_table_name AS \`table\`,
        referenced_column_name AS \`to\`
      FROM information_schema.key_column_usage
      WHERE table_schema = DATABASE()
        AND table_name = '${foreignKeys[2]}'
        AND referenced_table_name IS NOT NULL
    `;
  }

  if (
    /\bCREATE\s+UNIQUE\s+INDEX\s+(?:IF NOT EXISTS\s+)?/iu.test(sql) &&
    /\bidx_mappings_one_mapped_(?:external_record|per_canonical)\b/iu
      .test(sql)
  ) {
    return 'SELECT 1 AS sqlite_partial_index_compatibility';
  }

  let adapted = sql
    .replace(
      /ON CONFLICT\s*\(([^)]+)\)\s*DO NOTHING/giu,
      (_match, conflict: string) => {
        const column = conflict.split(',')[0]?.trim() ?? 'id';
        return `ON DUPLICATE KEY UPDATE ${column} = ${column}`;
      },
    )
    .replace(
      /ON CONFLICT\s*\([^)]+\)\s*DO UPDATE SET/giu,
      'ON DUPLICATE KEY UPDATE',
    )
    .replace(/\bexcluded\.([A-Za-z_][A-Za-z0-9_]*)/giu, 'VALUES($1)')
    .replace(/\bINSERT OR IGNORE INTO\b/giu, 'INSERT IGNORE INTO')
    .replace(
      /^(\s*)CREATE TABLE IF NOT EXISTS mappings \(/imu,
      '$1CREATE TABLE IF NOT EXISTS mappings (',
    )
    .replace(
      /\bCREATE\s+(UNIQUE\s+)?INDEX\s+IF NOT EXISTS\b/giu,
      'CREATE $1INDEX',
    )
    .replace(
      /(\bCREATE\s+(?:UNIQUE\s+)?INDEX\b[\s\S]*?\([^)]*\))\s+WHERE\s+deleted_at IS NULL\b/giu,
      '$1',
    )
    .replaceAll("table_schema = 'public'", 'table_schema = DATABASE()')
    .replace(
      /INTEGER PRIMARY KEY AUTOINCREMENT/giu,
      'BIGINT AUTO_INCREMENT PRIMARY KEY',
    )
    .replace(
      /TEXT PRIMARY KEY/giu,
      'VARCHAR(128) BINARY PRIMARY KEY',
    )
    .replace(
      /\b([A-Za-z_][A-Za-z0-9_]*_id)\s+TEXT\b/giu,
      '$1 VARCHAR(128) BINARY',
    )
    .replace(/\bTEXT\b/giu, 'VARCHAR(191) BINARY')
    .replace(/\bTIMESTAMP\b/giu, 'DATETIME(6)')
    .replace(
      /\bDEFAULT CURRENT_TIMESTAMP(?!\s*\()/giu,
      'DEFAULT CURRENT_TIMESTAMP(6)',
    );

  if (
    /^\s*CREATE TABLE (?:IF NOT EXISTS )?mappings\s*\(/iu.test(adapted) &&
    !adapted.includes('mapping_history_key')
  ) {
    adapted = adapted.replace(
      /(\n\s*)(CHECK\s*\(\s*state\s+IN\s*\()/iu,
      `${mappingGeneratedColumns()}$1$2`,
    );
  }
  return adapted;
}

function mappingGeneratedColumns(): string {
  return `
      mapping_history_key CHAR(64) AS (
        SHA2(
          CONCAT(
            entity_id, CHAR(31), system_id, CHAR(31),
            internal_id, CHAR(31), external_id
          ),
          256
        )
      ) STORED,
      active_external_key CHAR(64) AS (
        CASE WHEN state = 'MAPPED' THEN SHA2(
          CONCAT(
            entity_id, CHAR(31), system_id, CHAR(31), external_id
          ),
          256
        ) ELSE NULL END
      ) STORED,
      active_internal_key CHAR(64) AS (
        CASE WHEN state = 'MAPPED' THEN SHA2(
          CONCAT(
            entity_id, CHAR(31), system_id, CHAR(31), internal_id
          ),
          256
        ) ELSE NULL END
      ) STORED,
      UNIQUE KEY uq_mappings_history (mapping_history_key),
      UNIQUE KEY idx_mappings_one_mapped_external_record (
        active_external_key
      ),
      UNIQUE KEY idx_mappings_one_mapped_per_canonical (
        active_internal_key
      ),
`;
}

function assertReadOnlyMysqlSql(sql: string): void {
  if (/\/\*(?:!|M!)/iu.test(sql)) {
    throw new Error('Read-only APP Database inspection cannot mutate state');
  }
  const normalized = sql.replace(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`/gu,
    '',
  )
    .replace(/--[^\r\n]*|#[^\r\n]*|\/\*[\s\S]*?\*\//gu, ' ')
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
    /\bINTO\b|\b(?:GET_LOCK|RELEASE_LOCK|RELEASE_ALL_LOCKS)\s*\(/u
      .test(normalized) ||
    /\bFOR\s+(?:UPDATE|SHARE)\b|\bLOCK\s+IN\s+SHARE\s+MODE\b/u
      .test(normalized)) {
    throw new Error('Read-only APP Database inspection cannot mutate state');
  }
}

async function insertDeliveryAttempt(
  database: AsyncEntityPersistenceDatabase,
  record: DeliveryAttemptRecord,
): Promise<void> {
  await mysqlExecute(database, `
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
  await mysqlExecute(database, `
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

async function insertResult(
  database: AsyncEntityPersistenceDatabase,
  transactionId: string,
  actionIndex: number,
  httpStatus: number | null,
  responsePayload: unknown,
  status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING',
  message: string | null,
): Promise<void> {
  await mysqlExecute(database, `
    INSERT INTO results (
      id, transaction_id, action_index, http_status, response_payload,
      status, message, idempotency_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      http_status = VALUES(http_status),
      response_payload = VALUES(response_payload),
      status = VALUES(status),
      message = VALUES(message),
      idempotency_key = VALUES(idempotency_key)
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
  return staleBefore !== '' &&
    toTimestamp(previousAttemptAt) < Date.parse(staleBefore);
}

function toTimestamp(value: string | Date): number {
  if (value instanceof Date) return value.getTime();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/u.test(value)) {
    return Date.parse(`${value.replace(' ', 'T')}Z`);
  }
  return Date.parse(value);
}

function parseDependencyActionIndexes(value: unknown): readonly number[] {
  if (value === null || value === undefined) return [];
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  if (
    !Array.isArray(parsed) ||
    parsed.some((index) => !Number.isInteger(index))
  ) {
    throw new Error('Invalid Action dependency indexes in APP Database');
  }
  return parsed as number[];
}

function mysqlExecute<
  Row extends Record<string, unknown> = Record<string, unknown>,
>(
  database: AsyncEntityPersistenceDatabase,
  sql: string,
  parameters: readonly unknown[] = [],
): Promise<{ rows: Row[]; affectedRows: number }> {
  return database.execute<Row>(sql, normalizeMysqlParameters(parameters));
}

export function normalizeMysqlParameters(
  parameters: readonly unknown[],
): readonly unknown[] {
  return parameters.map((value) => {
    if (
      typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u.test(value)
    ) {
      return `${value.slice(0, 19).replace('T', ' ')}.${
        value.slice(20, -1).padEnd(6, '0')
      }`.replace(' .', ' .000000');
    }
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

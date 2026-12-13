// SPDX-License-Identifier: Apache-2.0
import {
  createMysqlAppPersistenceExecution,
} from './mysql-app-persistence-execution.js';
import {
  createPostgresAppPersistenceExecution,
} from './postgres-app-persistence-execution.js';
import {
  isRemoteSyncPersistenceReadStatement,
  isRemoteSyncPersistenceWriteStatement,
} from './remote-sync-persistence-statements.js';
import type {
  RemoteAppPersistenceDialect,
  RemoteAppPersistenceExecution,
  RemoteAppPersistenceExecutionHost,
  RemoteSyncPersistenceDatabase,
} from './remote-app-persistence-execution-contract.js';
import {
  createAsyncEngineIdentityState,
  type AsyncEngineIdentityPersistenceEffects,
} from './engine-identity-state.js';
import {
  normalizeSyncStorageBoolean,
  normalizeSyncStorageNumber,
  normalizeSyncStorageTimestamp,
  parseSyncStorageJsonObject,
  runSyncStorageOperation,
  syncStorageMutationOutcome,
  syncStorageSnapshot,
  type SyncStorageCapabilities,
} from './sync-storage-capabilities.js';

export type {
  RemoteAppPersistenceDialect,
  RemoteAppPersistenceExecution,
  RemoteAppPersistenceExecutionHost,
  RemoteSyncPersistenceDatabase,
} from './remote-app-persistence-execution-contract.js';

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
    identity: createAsyncEngineIdentityState(
      createRemoteAppPersistenceIdentityEffects(execution, host),
    ),
    read: (operation, parameters = []) =>
      execution.syncStatements.read(host, operation, parameters),
    write: (operation, parameters = []) =>
      execution.syncStatements.write(host, operation, parameters),
    syncLifecycle: {
      loadRunForUpdate: (syncRunId) =>
        execution.syncLifecycle.loadRunForUpdate(host, syncRunId),
      updateRunPhase: (input) =>
        execution.syncLifecycle.updateRunPhase(host, input),
    },
    execute: <Row extends Record<string, unknown>>(
      operation: string,
      parameters: readonly unknown[] = [],
    ) => {
      if (isRemoteSyncPersistenceReadStatement(operation)) {
        return execution.syncStatements.read<Row>(host, operation, parameters);
      }
      if (isRemoteSyncPersistenceWriteStatement(operation)) {
        return execution.syncStatements.write<Row>(host, operation, parameters);
      }
      throw new Error(
        'Remote Sync persistence requires a semantic Dialect operation',
      );
    },
    transaction: (operation) => host.transaction((database) =>
      operation(createRemoteSyncPersistenceDatabase(execution, {
        database,
        transaction: (nested) => nested(database),
      })),
    ),
  };
}

export function createRemoteSyncStorageCapabilities(
  execution: RemoteAppPersistenceExecution,
  host: RemoteAppPersistenceExecutionHost,
): SyncStorageCapabilities {
  const dialect = execution.dialect;
  const query = <Row extends Record<string, unknown>>(
    sql: string,
    parameters: readonly unknown[] = [],
  ) => execution.execute<Row>(host.database, sql, parameters);
  return {
    schedule: {
      load: ({ processName }) => runSyncStorageOperation({
        dialect,
        capability: 'schedule',
        name: 'load',
        execute: async () => {
          const row = (await query<{
            process_name: string;
            recurrence: string | Record<string, unknown>;
            time_zone: string;
            enabled: number | boolean;
            next_due_at: string | Date;
            active_run_id: string | null;
            revision: number | string;
          }>(`
            SELECT process_name, recurrence, time_zone, enabled, next_due_at,
              active_run_id, revision
            FROM sync_schedules
            WHERE process_name = ?
          `, [processName])).rows[0];
          return syncStorageSnapshot(row === undefined ? undefined : {
            processName: row.process_name,
            recurrence: parseSyncStorageJsonObject(
              row.recurrence,
              'Sync Schedule recurrence',
            ),
            timeZone: row.time_zone,
            enabled: normalizeSyncStorageBoolean(row.enabled),
            nextDueAt: requireTimestamp(row.next_due_at),
            activeRunId: row.active_run_id,
            revision: normalizeSyncStorageNumber(row.revision),
          });
        },
      }),
      updateRecurrence: (effect) => runSyncStorageOperation({
        dialect,
        capability: 'schedule',
        name: 'updateRecurrence',
        execute: async () => syncStorageMutationOutcome({
          dialect,
          operation: {
            capability: 'schedule',
            name: 'updateRecurrence',
          },
          affectedRows: (await query(`
            UPDATE sync_schedules
            SET recurrence = ?, time_zone = ?, next_due_at = ?,
              revision = revision + 1, updated_at = CURRENT_TIMESTAMP
            WHERE process_name = ? AND revision = ?
          `, [
            JSON.stringify(effect.recurrence),
            effect.timeZone,
            effect.nextDueAt,
            effect.processName,
            effect.expectedRevision,
          ])).affectedRows,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
    },
    syncOccurrence: {
      load: ({ syncRunId }) => runSyncStorageOperation({
        dialect,
        capability: 'syncOccurrence',
        name: 'load',
        execute: async () => {
          const row = (await query<{
            id: string;
            phase: string;
            lease_owner: string | null;
            lease_expires_at: string | Date | null;
            completed_at: string | Date | null;
          }>(`
            SELECT id, phase, lease_owner, lease_expires_at, completed_at
            FROM sync_runs
            WHERE id = ?
          `, [syncRunId])).rows[0];
          return syncStorageSnapshot(row === undefined ? undefined : {
            syncRunId: row.id,
            phase: row.phase,
            leaseOwner: row.lease_owner,
            leaseExpiresAt: normalizeSyncStorageTimestamp(
              row.lease_expires_at,
            ),
            completedAt: normalizeSyncStorageTimestamp(row.completed_at),
          });
        },
      }),
      claimPhase: (effect) => runSyncStorageOperation({
        dialect,
        capability: 'syncOccurrence',
        name: 'claimPhase',
        execute: async () => syncStorageMutationOutcome({
          dialect,
          operation: {
            capability: 'syncOccurrence',
            name: 'claimPhase',
          },
          affectedRows: (await query(`
            UPDATE sync_runs
            SET phase = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND lease_owner = ? AND completed_at IS NULL
              AND (
                ${dialect === 'postgres' ? '?::timestamptz' : '?'} IS NULL
                OR lease_expires_at > ${
                  dialect === 'postgres' ? '?::timestamptz' : '?'
                }
              )
          `, [
            effect.phase,
            effect.syncRunId,
            effect.leaseOwner,
            effect.leaseFenceAt,
            effect.leaseFenceAt,
          ])).affectedRows,
          expectedRows: 1,
          success: 'CLAIMED',
          zero: 'CONFLICT',
        }),
      }),
    },
    pollingReconciliation: {
      load: ({ pollingRunId }) => runSyncStorageOperation({
        dialect,
        capability: 'pollingReconciliation',
        name: 'load',
        execute: async () => {
          const row = (await query<{
            id: string;
            status: string;
            completed_at: string | Date | null;
            record_count: number | string;
            error_message: string | null;
          }>(`
            SELECT id, status, completed_at, record_count, error_message
            FROM polling_runs
            WHERE id = ?
          `, [pollingRunId])).rows[0];
          return syncStorageSnapshot(row === undefined ? undefined : {
            pollingRunId: row.id,
            status: row.status,
            recordCount: normalizeSyncStorageNumber(row.record_count),
            completedAt: normalizeSyncStorageTimestamp(row.completed_at),
            errorMessage: row.error_message,
          });
        },
      }),
      fail: (effect) => runSyncStorageOperation({
        dialect,
        capability: 'pollingReconciliation',
        name: 'fail',
        execute: async () => syncStorageMutationOutcome({
          dialect,
          operation: {
            capability: 'pollingReconciliation',
            name: 'fail',
          },
          affectedRows: (await query(`
            UPDATE polling_runs
            SET status = 'FAILED', error_message = ?,
              completed_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `, [effect.errorMessage, effect.pollingRunId])).affectedRows,
          expectedRows: 1,
        }),
      }),
    },
    bootstrap: {
      load: ({ bootstrapRunId }) => runSyncStorageOperation({
        dialect,
        capability: 'bootstrap',
        name: 'load',
        execute: async () => {
          const row = (await query<{
            id: string;
            process_name: string;
            status: string;
            started_at: string | Date;
            completed_at: string | Date | null;
            error_message: string | null;
          }>(`
            SELECT id, process_name, status, started_at, completed_at,
              error_message
            FROM sync_bootstrap_runs
            WHERE id = ?
          `, [bootstrapRunId])).rows[0];
          return syncStorageSnapshot(row === undefined ? undefined : {
            bootstrapRunId: row.id,
            processName: row.process_name,
            status: row.status,
            startedAt: requireTimestamp(row.started_at),
            completedAt: normalizeSyncStorageTimestamp(row.completed_at),
            errorMessage: row.error_message,
          });
        },
      }),
      fail: (effect) => runSyncStorageOperation({
        dialect,
        capability: 'bootstrap',
        name: 'fail',
        execute: async () => syncStorageMutationOutcome({
          dialect,
          operation: {
            capability: 'bootstrap',
            name: 'fail',
          },
          affectedRows: (await query(`
            UPDATE sync_bootstrap_runs
            SET status = 'FAILED', error_message = ?,
              completed_at = CURRENT_TIMESTAMP
            WHERE id = ? AND status IN (
              'BOOTSTRAPPING', 'AWAITING_REVIEW', 'AWAITING_ACTIVATION'
            )
          `, [effect.errorMessage, effect.bootstrapRunId])).affectedRows,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
    },
    identityDesiredState: {
      load: (input) => runSyncStorageOperation({
        dialect,
        capability: 'identityDesiredState',
        name: 'load',
        execute: async () => {
          const row = (await query<{
            entity_id: string;
            internal_id: string;
            target_system_id: string;
            delivered_projection: string | Record<string, unknown> | null;
            delivered_at: string | Date | null;
          }>(`
            SELECT entity_id, internal_id, target_system_id,
              delivered_projection, delivered_at
            FROM desired_projections
            WHERE entity_id = ? AND internal_id = ?
              AND source_system_id = ? AND source_external_id = ?
              AND target_system_id = ?
          `, [
            input.entityId,
            input.internalId,
            input.sourceSystemId,
            input.sourceExternalId,
            input.targetSystemId,
          ])).rows[0];
          return syncStorageSnapshot(row === undefined ? undefined : {
            entityId: row.entity_id,
            internalId: row.internal_id,
            targetSystemId: row.target_system_id,
            deliveredProjection: row.delivered_projection === null
              ? null
              : parseSyncStorageJsonObject(
                  row.delivered_projection,
                  'Desired Projection delivered projection',
                ),
            deliveredAt: normalizeSyncStorageTimestamp(row.delivered_at),
          });
        },
      }),
      clearDeliveredProjection: (effect) => runSyncStorageOperation({
        dialect,
        capability: 'identityDesiredState',
        name: 'clearDeliveredProjection',
        execute: async () => syncStorageMutationOutcome({
          dialect,
          operation: {
            capability: 'identityDesiredState',
            name: 'clearDeliveredProjection',
          },
          affectedRows: (await query(`
            UPDATE desired_projections
            SET delivered_projection = NULL, delivered_at = CURRENT_TIMESTAMP,
              updated_at = CURRENT_TIMESTAMP
            WHERE entity_id = ? AND internal_id = ?
              AND source_system_id = ? AND source_external_id = ?
              AND target_system_id = ? AND source_present = 0
          `, [
            effect.entityId,
            effect.internalId,
            effect.sourceSystemId,
            effect.sourceExternalId,
            effect.targetSystemId,
          ])).affectedRows,
          expectedRows: 1,
        }),
      }),
    },
    syncTarMaterialization: {
      load: ({ transactionId }) => runSyncStorageOperation({
        dialect,
        capability: 'syncTarMaterialization',
        name: 'load',
        execute: async () => {
          const row = (await query<{
            id: string;
            status: string;
            raw_payload: string | Record<string, unknown>;
          }>(`
            SELECT id, status, raw_payload
            FROM triggers
            WHERE id = ?
          `, [transactionId])).rows[0];
          return syncStorageSnapshot(row === undefined ? undefined : {
            transactionId: row.id,
            status: row.status,
            rawPayload: parseSyncStorageJsonObject(
              row.raw_payload,
              'Sync TAR raw payload',
            ),
          });
        },
      }),
      complete: ({ transactionId }) => runSyncStorageOperation({
        dialect,
        capability: 'syncTarMaterialization',
        name: 'complete',
        execute: async () => syncStorageMutationOutcome({
          dialect,
          operation: {
            capability: 'syncTarMaterialization',
            name: 'complete',
          },
          affectedRows: (await query(`
            UPDATE triggers
            SET status = 'processed'
            WHERE id = ?
          `, [transactionId])).affectedRows,
          expectedRows: 1,
        }),
      }),
    },
  };
}

function requireTimestamp(value: unknown): string {
  const timestamp = normalizeSyncStorageTimestamp(value);
  if (timestamp === null) throw new Error('Expected a timestamp');
  return timestamp;
}

export function createRemoteAppPersistenceIdentityEffects(
  execution:
    | RemoteAppPersistenceExecution
    | (() => RemoteAppPersistenceExecution),
  host:
    | RemoteAppPersistenceExecutionHost
    | (() => RemoteAppPersistenceExecutionHost),
): AsyncEngineIdentityPersistenceEffects {
  const getExecution = typeof execution === 'function'
    ? execution
    : () => execution;
  const getHost = typeof host === 'function'
    ? host
    : () => host;
  return {
    loadCanonicalIdentityCandidates: (input) =>
      getExecution().loadCanonicalIdentityCandidates(getHost(), input),
    loadTargetMappingCandidates: (input) =>
      getExecution().loadTargetMappingCandidates(getHost(), input),
    loadMappedTargetCandidates: (input) =>
      getExecution().loadMappedTargetCandidates(getHost(), input),
    mappingPersistence: {
      mode: 'async',
      transaction: (operation) =>
        getExecution().mappingPersistence(getHost()).transaction(operation),
    },
    persistDeliveredProjection: (input) =>
      getExecution().persistDeliveredProjection(getHost(), input),
    loadDesiredProjectionState: (input) =>
      getExecution().loadDesiredProjectionState(getHost(), input),
    persistDesiredProjection: (input) =>
      getExecution().persistDesiredProjection(getHost(), input),
  };
}

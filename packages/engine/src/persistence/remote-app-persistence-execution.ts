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
  type RemoteSyncPersistenceReadStatement,
  type RemoteSyncPersistenceWriteStatement,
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
  const read = <Row extends Record<string, unknown>>(
    operation: RemoteSyncPersistenceReadStatement,
    parameters: readonly unknown[] = [],
  ) => execution.syncStatements.read<Row>(host, operation, parameters);
  const write = (
    operation: RemoteSyncPersistenceWriteStatement,
    parameters: readonly unknown[],
  ) => execution.syncStatements.write(host, operation, parameters);
  return {
    schedule: {
      load: ({ processName }) => runSyncStorageOperation({
        dialect,
        capability: 'schedule',
        name: 'load',
        execute: async () => {
          const row = (await read<{
            process_name: string;
            recurrence: string | Record<string, unknown>;
            time_zone: string;
            enabled: number | boolean;
            next_due_at: string | Date;
            active_run_id: string | null;
            revision: number | string;
          }>(
            'selectSyncSchedule',
            [processName],
          )).rows[0];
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
        conflictOnKnownDuplicate: true,
        execute: async () => syncStorageMutationOutcome({
          dialect,
          operation: {
            capability: 'schedule',
            name: 'updateRecurrence',
          },
          affectedRows: (await write(
            'updateSyncSchedulesSetRecurrenceByProcessNameAndRevision',
            [
            JSON.stringify(effect.recurrence),
            effect.timeZone,
            effect.nextDueAt,
            effect.processName,
            effect.expectedRevision,
            ],
          )).affectedRows,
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
          const row = await execution.syncLifecycle.loadRunForUpdate(
            host,
            syncRunId,
          );
          return syncStorageSnapshot(row === undefined ? undefined : {
            syncRunId,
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
        conflictOnKnownDuplicate: true,
        execute: async () => syncStorageMutationOutcome({
          dialect,
          operation: {
            capability: 'syncOccurrence',
            name: 'claimPhase',
          },
          affectedRows: await execution.syncLifecycle.updateRunPhase(
            host,
            effect,
          ),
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
          const row = (await read<{
            id: string;
            status: string;
            completed_at: string | Date | null;
            record_count: number | string;
            error_message: string | null;
          }>(
            'selectPollingRunsById',
            [pollingRunId],
          )).rows[0];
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
        conflictOnKnownDuplicate: true,
        execute: async () => syncStorageMutationOutcome({
          dialect,
          operation: {
            capability: 'pollingReconciliation',
            name: 'fail',
          },
          affectedRows: (await write(
            'updatePollingRunsSetStatusById',
            [effect.errorMessage, effect.pollingRunId],
          )).affectedRows,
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
          const row = (await read<{
            id: string;
            process_name: string;
            status: string;
            started_at: string | Date;
            completed_at: string | Date | null;
            error_message: string | null;
          }>(
            'selectBootstrapRunById',
            [bootstrapRunId],
          )).rows[0];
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
        conflictOnKnownDuplicate: true,
        execute: async () => syncStorageMutationOutcome({
          dialect,
          operation: {
            capability: 'bootstrap',
            name: 'fail',
          },
          affectedRows: (await write(
            'failBootstrapRun',
            [effect.errorMessage, effect.bootstrapRunId],
          )).affectedRows,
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
          const row = (await read<{
            delivered_projection: string | Record<string, unknown> | null;
            delivered_at: string | Date | null;
          }>(
            'selectDesiredProjectionDeliveryState',
            [
            input.entityId,
            input.internalId,
            input.targetSystemId,
            ],
          )).rows[0];
          return syncStorageSnapshot(row === undefined ? undefined : {
            entityId: input.entityId,
            internalId: input.internalId,
            targetSystemId: input.targetSystemId,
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
        conflictOnKnownDuplicate: true,
        execute: async () => syncStorageMutationOutcome({
          dialect,
          operation: {
            capability: 'identityDesiredState',
            name: 'clearDeliveredProjection',
          },
          affectedRows: (await write(
            'updateDesiredProjectionsSetDeliveredProjectionByEntityIdAndInternalId',
            [
            effect.entityId,
            effect.internalId,
            effect.sourceSystemId,
            effect.sourceExternalId,
            effect.targetSystemId,
            ],
          )).affectedRows,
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
          const payload = (await read<{
            raw_payload: string | Record<string, unknown>;
          }>(
            'selectSyncProcessPayload',
            [transactionId],
          )).rows[0];
          const summary = (await read<{
            trigger_status: string;
          }>(
            'selectTriggerDeliverySummary',
            [transactionId],
          )).rows[0];
          return syncStorageSnapshot(
            payload === undefined || summary === undefined
              ? undefined
              : {
            transactionId,
            status: summary.trigger_status,
            rawPayload: parseSyncStorageJsonObject(
              payload.raw_payload,
              'Sync TAR raw payload',
            ),
              },
          );
        },
      }),
      complete: ({ transactionId }) => runSyncStorageOperation({
        dialect,
        capability: 'syncTarMaterialization',
        name: 'complete',
        conflictOnKnownDuplicate: true,
        execute: async () => syncStorageMutationOutcome({
          dialect,
          operation: {
            capability: 'syncTarMaterialization',
            name: 'complete',
          },
          affectedRows: (await write(
            'completeBootstrapActivationTrigger',
            [transactionId],
          )).affectedRows,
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

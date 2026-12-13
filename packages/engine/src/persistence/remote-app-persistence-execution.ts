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
  registerSelectedSyncStorageCapabilities,
  runSyncStorageOperation,
  syncStorageMutationOutcome,
  syncStorageSnapshot,
  type SyncStorageCapabilities,
  type SyncStorageMutationOutcome,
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
  const database: RemoteSyncPersistenceDatabase = {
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
  registerSelectedSyncStorageCapabilities(
    database,
    createRemoteSyncStorageCapabilities(execution, host),
  );
  return database;
}

export function createRemoteSyncStorageCapabilities(
  execution: Pick<
    RemoteAppPersistenceExecution,
    'dialect' | 'syncStatements'
  >,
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
      register: (effect) => runSyncStorageOperation({
        operation: { dialect, capability: 'schedule', name: 'register' },
        conflictOnKnownDuplicate: true,
        execute: async (operation) => {
          await write(
            'registerSyncScheduleStorage',
            [
              effect.processName,
              effect.sourceSystem,
              effect.eventType,
              effect.bootstrapPolicy,
              JSON.stringify(effect.recurrence),
              effect.timeZone,
              Number(effect.enabled),
              effect.nextDueAt,
            ],
          );
          return syncStorageMutationOutcome({
            operation,
            affectedRows: (await write(
              'updateSyncSchedulePolicyStorage',
              [
                effect.bootstrapPolicy,
                effect.bootstrapPolicy,
                effect.processName,
              ],
            )).affectedRows,
            expectedRows: 1,
            zero: 'NO_CHANGE',
          });
        },
      }),
      load: ({ processName }) => runSyncStorageOperation({
        operation: { dialect, capability: 'schedule', name: 'load' },
        execute: async () => {
          const row = (await read<{
            process_name: string;
            source_system: string;
            event_type: string;
            bootstrap_policy: 'none' | 'required-once';
            recurrence: string | Record<string, unknown>;
            time_zone: string;
            enabled: number | boolean;
            next_due_at: string | Date;
            last_occurrence_at: string | Date | null;
            active_run_id: string | null;
            bootstrap_was_enabled: number | boolean | null;
            lease_owner: string | null;
            lease_expires_at: string | Date | null;
            revision: number | string;
          }>(
            'selectSyncSchedule',
            [processName],
          )).rows[0];
          return syncStorageSnapshot(row === undefined ? undefined : {
            processName: row.process_name,
            sourceSystem: row.source_system,
            eventType: row.event_type,
            bootstrapPolicy: row.bootstrap_policy,
            recurrence: parseSyncStorageJsonObject(
              row.recurrence,
              'Sync Schedule recurrence',
            ),
            timeZone: row.time_zone,
            enabled: normalizeSyncStorageBoolean(row.enabled),
            nextDueAt: requireTimestamp(row.next_due_at),
            lastOccurrenceAt: normalizeSyncStorageTimestamp(
              row.last_occurrence_at,
            ),
            activeRunId: row.active_run_id,
            bootstrapWasEnabled: row.bootstrap_was_enabled === null
              ? null
              : normalizeSyncStorageBoolean(row.bootstrap_was_enabled),
            leaseOwner: row.lease_owner,
            leaseExpiresAt: normalizeSyncStorageTimestamp(
              row.lease_expires_at,
            ),
            revision: normalizeSyncStorageNumber(row.revision),
          });
        },
      }),
      lock: ({ processName }) => runSyncStorageOperation({
        operation: { dialect, capability: 'schedule', name: 'lock' },
        execute: async () => {
          await read('lockSyncSchedulePresence', [processName]);
        },
      }),
      applyBootstrapGate: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'schedule',
          name: 'applyBootstrapGate',
        },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'applySyncScheduleBootstrapGateStorage',
            [
              Number(effect.required),
              Number(effect.required),
              effect.processName,
            ],
          )).affectedRows,
          expectedRows: 1,
          zero: 'NO_CHANGE',
        }),
      }),
      applyIntent: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'schedule',
          name: 'applyIntent',
        },
        execute: async (operation) => {
          const updated = await write(
            'updateSyncSchedulesSetBootstrapWasEnabledByProcessName',
            [
              effect.bootstrapWasEnabled === null
                ? null
                : Number(effect.bootstrapWasEnabled),
              Number(effect.enabled),
              effect.revisionIncrement,
              effect.processName,
            ],
          );
          if (effect.nextDueAt !== undefined) {
            await write(
              'updateSyncSchedulesSetNextDueAtByProcessName',
              [effect.nextDueAt, effect.processName],
            );
          }
          return syncStorageMutationOutcome({
            operation,
            affectedRows: updated.affectedRows,
            expectedRows: 1,
            zero: 'NO_CHANGE',
          });
        },
      }),
      updateRecurrence: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'schedule',
          name: 'updateRecurrence',
        },
        conflictOnKnownDuplicate: true,
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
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
      attachOccurrence: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'schedule',
          name: 'attachOccurrence',
        },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'attachSyncScheduleOccurrenceStorage',
            [
              effect.nextDueAt ?? null,
              effect.scheduledOccurrenceAt,
              effect.syncRunId,
              effect.leaseOwner,
              effect.leaseExpiresAt,
              effect.processName,
            ],
          )).affectedRows,
          expectedRows: 1,
        }),
      }),
      preserveOccurrence: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'schedule',
          name: 'preserveOccurrence',
        },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'preserveSyncScheduleOccurrenceStorage',
            [effect.nextDueAt, effect.processName],
          )).affectedRows,
          expectedRows: 1,
        }),
      }),
      claimLease: (effect) => updateScheduleLease(
        'claimSyncScheduleLeaseStorage',
        [
          effect.leaseOwner,
          effect.leaseExpiresAt,
          effect.processName,
          effect.syncRunId,
        ],
        'claimLease',
      ),
      renewLease: (effect) => updateScheduleLease(
        'renewSyncScheduleLeaseStorage',
        [
          effect.leaseExpiresAt,
          effect.processName,
          effect.syncRunId,
          effect.leaseOwner,
        ],
        'renewLease',
      ),
      releaseLease: (effect) => updateScheduleLease(
        'releaseSyncScheduleLeaseStorage',
        [effect.processName, effect.syncRunId, effect.leaseOwner],
        'releaseLease',
      ),
      completeOccurrence: (effect) => updateScheduleLease(
        'completeSyncScheduleOccurrenceStorage',
        [effect.processName, effect.syncRunId],
        'completeOccurrence',
      ),
    },
    syncOccurrence: {
      lock: ({ syncRunId }) => runSyncStorageOperation({
        operation: { dialect, capability: 'syncOccurrence', name: 'lock' },
        execute: async () => {
          await read('selectSyncRunsByIdForUpdate', [syncRunId]);
        },
      }),
      load: ({ syncRunId }) => runSyncStorageOperation({
        operation: { dialect, capability: 'syncOccurrence', name: 'load' },
        execute: async () => {
          const row = (await read<RemoteOccurrenceRow>(
            'selectSyncOccurrenceStorage',
            [syncRunId],
          )).rows[0];
          return syncStorageSnapshot(
            row === undefined
              ? undefined
              : normalizeRemoteOccurrence(row),
          );
        },
      }),
      loadForOccurrence: ({ processName, scheduledOccurrenceAt }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'syncOccurrence',
            name: 'loadForOccurrence',
          },
          execute: async () => {
            const row = (await read<RemoteOccurrenceRow>(
              'selectSyncOccurrenceStorageBySchedule',
              [processName, scheduledOccurrenceAt],
            )).rows[0];
            return syncStorageSnapshot(
              row === undefined ? undefined : normalizeRemoteOccurrence(row),
            );
          },
        }),
      loadFinalization: ({ triggerId }) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'syncOccurrence',
          name: 'loadFinalization',
        },
        execute: async () => {
          const row = (await read<{
            id: string;
            process_name: string;
            lease_owner: string | null;
            completed_at: string | Date | null;
            has_pending_manual_review: number | boolean;
            has_incomplete_action: number | boolean;
          }>(
            'selectSyncOccurrenceFinalizationStorage',
            [triggerId, triggerId],
          )).rows[0];
          return syncStorageSnapshot(row === undefined ? undefined : {
            syncRunId: row.id,
            processName: row.process_name,
            leaseOwner: row.lease_owner,
            completedAt: normalizeSyncStorageTimestamp(row.completed_at),
            hasPendingManualReview: normalizeSyncStorageBoolean(
              row.has_pending_manual_review,
            ),
            hasIncompleteAction: normalizeSyncStorageBoolean(
              row.has_incomplete_action,
            ),
          });
        },
      }),
      create: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'syncOccurrence',
          name: 'create',
        },
        execute: async () => {
          const existingTrigger = (await read<{ id: string }>(
            'selectSyncOccurrenceTriggerStorage',
            [effect.sourceSystem, effect.sourceId],
          )).rows[0];
          const triggerId = existingTrigger?.id ?? effect.triggerId;
          if (existingTrigger === undefined) {
            await write(
              'insertTriggers',
              [
                effect.triggerId,
                effect.sourceSystem,
                effect.eventType,
                effect.sourceId,
                JSON.stringify(effect.rawPayload),
                effect.idempotencyKey,
              ],
            );
          }
          await write(
            'createSyncOccurrenceStorage',
            [
              effect.syncRunId,
              effect.processName,
              effect.scheduledOccurrenceAt,
              triggerId,
              effect.leaseOwner === null ? 0 : 1,
              effect.leaseOwner,
              effect.leaseExpiresAt,
            ],
          );
          const created = (await read<RemoteOccurrenceRow>(
            'selectSyncOccurrenceStorage',
            [effect.syncRunId],
          )).rows[0];
          if (created === undefined) {
            throw new Error(`Sync Run ${effect.syncRunId} was not created`);
          }
          return normalizeRemoteOccurrence(created);
        },
      }),
      claim: (effect) => updateOccurrence(
        'claimSyncOccurrenceStorage',
        [
          effect.leaseOwner,
          effect.leaseExpiresAt,
          effect.syncRunId,
          effect.now,
        ],
        'claim',
        'CLAIMED',
      ),
      renewLease: (effect) => updateOccurrence(
        'renewSyncOccurrenceStorage',
        [
          effect.leaseExpiresAt,
          effect.syncRunId,
          effect.leaseOwner,
          effect.now,
        ],
        'renewLease',
      ),
      release: (effect) => updateOccurrence(
        'releaseSyncOccurrenceStorage',
        [
          effect.errorMessage,
          effect.syncRunId,
          effect.leaseOwner,
          effect.now ?? null,
          effect.now ?? null,
        ],
        'release',
      ),
      claimPhase: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'syncOccurrence',
          name: 'claimPhase',
        },
        conflictOnKnownDuplicate: true,
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'updateSyncRunsSetPhaseByIdAndLeaseOwner',
            [
              effect.phase,
              effect.syncRunId,
              effect.leaseOwner,
              effect.leaseFenceAt,
              effect.leaseFenceAt,
            ],
          )).affectedRows,
          expectedRows: 1,
          success: 'CLAIMED',
          zero: 'CONFLICT',
        }),
      }),
      finalize: (effect) => updateOccurrence(
        'finalizeSyncOccurrenceStorage',
        [effect.phase, effect.syncRunId],
        'finalize',
      ),
      updateFinalPhase: (effect) => updateOccurrence(
        'updateFinalSyncOccurrenceStorage',
        [effect.phase, effect.syncRunId],
        'updateFinalPhase',
      ),
    },
    pollingReconciliation: {
      load: ({ pollingRunId }) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'pollingReconciliation',
          name: 'load',
        },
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
        operation: {
          dialect,
          capability: 'pollingReconciliation',
          name: 'fail',
        },
        conflictOnKnownDuplicate: true,
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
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
        operation: { dialect, capability: 'bootstrap', name: 'load' },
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
        operation: { dialect, capability: 'bootstrap', name: 'fail' },
        conflictOnKnownDuplicate: true,
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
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
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'load',
        },
        execute: async () => {
          const row = (await read<{
            delivered_projection: string | Record<string, unknown> | null;
            delivered_at: string | Date | null;
          }>(
            'selectSyncDesiredProjectionStorageState',
            [
            input.entityId,
            input.internalId,
            input.sourceSystemId,
            input.sourceExternalId,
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
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'clearDeliveredProjection',
        },
        conflictOnKnownDuplicate: true,
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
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
        operation: {
          dialect,
          capability: 'syncTarMaterialization',
          name: 'load',
        },
        execute: async () => {
          const row = (await read<{
            id: string;
            status: string;
            raw_payload: string | Record<string, unknown>;
          }>(
            'selectSyncTarMaterializationStorageState',
            [transactionId],
          )).rows[0];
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
        operation: {
          dialect,
          capability: 'syncTarMaterialization',
          name: 'complete',
        },
        conflictOnKnownDuplicate: true,
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'completeBootstrapActivationTrigger',
            [transactionId],
          )).affectedRows,
          expectedRows: 1,
        }),
      }),
    },
  };

  function updateScheduleLease(
    operationName:
      | 'claimSyncScheduleLeaseStorage'
      | 'renewSyncScheduleLeaseStorage'
      | 'releaseSyncScheduleLeaseStorage'
      | 'completeSyncScheduleOccurrenceStorage',
    parameters: readonly unknown[],
    name: string,
  ): SyncStorageMutationOutcome | Promise<SyncStorageMutationOutcome> {
    return runSyncStorageOperation({
      operation: { dialect, capability: 'schedule', name },
      conflictOnKnownDuplicate: true,
      execute: async (operation) => syncStorageMutationOutcome({
        operation,
        affectedRows: (await write(
          operationName,
          parameters,
        )).affectedRows,
        expectedRows: 1,
        zero: 'CONFLICT',
      }),
    });
  }

  function updateOccurrence(
    operationName:
      | 'claimSyncOccurrenceStorage'
      | 'renewSyncOccurrenceStorage'
      | 'releaseSyncOccurrenceStorage'
      | 'finalizeSyncOccurrenceStorage'
      | 'updateFinalSyncOccurrenceStorage',
    parameters: readonly unknown[],
    name: string,
    success?: 'CLAIMED',
  ): SyncStorageMutationOutcome | Promise<SyncStorageMutationOutcome> {
    return runSyncStorageOperation({
      operation: { dialect, capability: 'syncOccurrence', name },
      conflictOnKnownDuplicate: true,
      execute: async (operation) => syncStorageMutationOutcome({
        operation,
        affectedRows: (await write(
          operationName,
          parameters,
        )).affectedRows,
        expectedRows: 1,
        success: success,
        zero: 'CONFLICT',
      }),
    });
  }
}

interface RemoteOccurrenceRow extends Record<string, unknown> {
  readonly id: string;
  readonly process_name: string;
  readonly scheduled_occurrence_at: string | Date;
  readonly trigger_id: string;
  readonly phase: string;
  readonly attempts: number | string;
  readonly lease_owner: string | null;
  readonly lease_expires_at: string | Date | null;
  readonly completed_at: string | Date | null;
  readonly error_message: string | null;
}

function normalizeRemoteOccurrence(
  row: RemoteOccurrenceRow,
): import('./sync-storage-capabilities.js').SyncOccurrenceStorageSnapshot {
  return {
    syncRunId: row.id,
    processName: row.process_name,
    scheduledOccurrenceAt: requireTimestamp(row.scheduled_occurrence_at),
    triggerId: row.trigger_id,
    phase: row.phase,
    attempts: normalizeSyncStorageNumber(row.attempts),
    leaseOwner: row.lease_owner,
    leaseExpiresAt: normalizeSyncStorageTimestamp(row.lease_expires_at),
    completedAt: normalizeSyncStorageTimestamp(row.completed_at),
    errorMessage: row.error_message,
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

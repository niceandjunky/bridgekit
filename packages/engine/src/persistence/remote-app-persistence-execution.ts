// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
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
  selectEngineSupersededMappingIds,
  type AsyncEngineIdentityPersistenceEffects,
} from './engine-identity-state.js';
import {
  compareSourceVersions,
  parseObservationMetadata,
  sourceVersionFromObservation,
  type DesireObservation,
  type DesireObservationResult,
} from '../contracts/desire-generation.js';
import type {
  PersistedSyncLog,
  ReconciliationState,
} from '../contracts/sync-persistence.js';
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
  type SyncPollingEvidenceStorageSnapshot,
  type SyncPollingStorageSnapshot,
  type SyncReconciliationStorageSnapshot,
} from './sync-storage-capabilities.js';

export type {
  RemoteAppPersistenceDialect,
  RemoteAppPersistenceExecution,
  RemoteAppPersistenceExecutionHost,
  RemoteSyncPersistenceDatabase,
} from './remote-app-persistence-execution-contract.js';

interface RemotePollingRow extends Record<string, unknown> {
  readonly id: string;
  readonly status: string;
  readonly record_count: number | string;
  readonly completed_at?: string | Date | null;
  readonly error_message?: string | null;
  readonly sync_run_id?: string | null;
  readonly system_id?: string;
  readonly entity_id?: string;
}

interface RemotePollingEvidenceRow extends Record<string, unknown> {
  readonly id: string;
  readonly system_id: string;
  readonly entity_id: string;
  readonly external_id: string;
  readonly sync_run_id: string;
  readonly polling_run_id: string;
}

interface RemoteSyncLogRow extends Record<string, unknown> {
  readonly id: string;
  readonly system_id: string;
  readonly external_id: string;
  readonly identifier: string | null;
  readonly payload: string | Record<string, unknown>;
  readonly transfer_projection: string | Record<string, unknown>;
  readonly observation_metadata: string | Record<string, unknown> | null;
  readonly polling_run_id: string;
}

interface RemoteReconciliationRow extends Record<string, unknown> {
  readonly status: string;
  readonly completed_at?: string | Date | null;
  readonly matched_count: number | string;
  readonly unmapped_count: number | string;
  readonly pending_manual_review_count: number | string;
  readonly policy_satisfied: number | boolean | string | null;
  readonly status_message?: string | null;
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
  execution: RemoteAppPersistenceExecution,
  host: RemoteAppPersistenceExecutionHost,
): SyncStorageCapabilities {
  const dialect = execution.dialect;
  const identity = createAsyncEngineIdentityState(
    createRemoteAppPersistenceIdentityEffects(execution, host),
  );
  const read = <Row extends Record<string, unknown>>(
    operation: RemoteSyncPersistenceReadStatement,
    parameters: readonly unknown[] = [],
  ) => execution.syncStatements.read<Row>(host, operation, parameters);
  const write = (
    operation: RemoteSyncPersistenceWriteStatement,
    parameters: readonly unknown[],
  ) => execution.syncStatements.write(host, operation, parameters);
  const recordDesireObservation = async (
    observation: DesireObservation,
  ): Promise<DesireObservationResult> => runSyncStorageOperation({
    operation: {
      dialect,
      capability: 'identityDesiredState',
      name: 'recordDesireObservation',
    },
    execute: async () => {
      let current = (await read<{
        internal_id: string | null;
        source_version_kind: 'timestamp' | 'integer' | null;
        source_version: string | null;
        observed_at: string | Date;
        complete_snapshot: number | boolean;
        desired_signature: string;
        generation: number | string;
      }>(
        'selectDesireObservationsByEntityIdAndSourceSystemIdForUpdate',
        [
          observation.entityId,
          observation.sourceSystemId,
          observation.sourceExternalId,
          observation.targetSystemId,
        ],
      )).rows[0];
      if (current === undefined) {
        const inserted = await write(
          'insertDesireObservationsOnConflict',
          [
            observation.entityId,
            observation.internalId ?? null,
            observation.sourceSystemId,
            observation.sourceExternalId,
            observation.targetSystemId,
            observation.sourceVersion?.kind ?? null,
            observation.sourceVersion?.value ?? null,
            observation.observedAt,
            Number(observation.completeSnapshot),
            observation.desiredSignature,
          ],
        );
        if (inserted.affectedRows === 0) {
          current = (await read(
            'selectDesireObservationsByEntityIdAndSourceSystemIdForUpdate',
            [
              observation.entityId,
              observation.sourceSystemId,
              observation.sourceExternalId,
              observation.targetSystemId,
            ],
          )).rows[0];
          if (current === undefined) {
            throw new Error('Desire observation disappeared after insert conflict');
          }
        } else {
          return { accepted: true, generation: 1, superseded: false };
        }
      }
      const generation = normalizeSyncStorageNumber(current.generation);
      const reject = {
        accepted: false as const,
        generation,
        superseded: false as const,
      };
      if (
        current.internal_id !== null &&
        observation.internalId !== undefined &&
        current.internal_id !== observation.internalId
      ) return reject;
      if (
        observation.sourceVersion !== undefined &&
        current.source_version_kind !== null &&
        current.source_version !== null
      ) {
        if (
          observation.sourceVersion.kind !== current.source_version_kind
        ) return reject;
        const comparison = compareSourceVersions(
          observation.sourceVersion,
          {
            kind: current.source_version_kind,
            value: current.source_version,
          },
        );
        if (
          comparison === 0 &&
          current.desired_signature === observation.desiredSignature &&
          (
            current.internal_id === null ||
            observation.internalId === undefined ||
            current.internal_id === observation.internalId
          )
        ) {
          if (
            observation.internalId !== undefined &&
            current.internal_id === null
          ) {
            await write(
              'backfillDesireObservationInternalId',
              [
                observation.internalId,
                observation.entityId,
                observation.sourceSystemId,
                observation.sourceExternalId,
                observation.targetSystemId,
              ],
            );
          }
          return {
            accepted: true,
            generation,
            superseded: false,
          };
        }
        if (comparison <= 0) return reject;
      } else if (
        observation.sourceVersion === undefined &&
        !observation.completeSnapshot
      ) {
        if (
          !normalizeSyncStorageBoolean(current.complete_snapshot) &&
          current.source_version_kind === null
        ) {
          return updateObservation();
        }
        return reject;
      } else if (
        observation.sourceVersion !== undefined &&
        (current.source_version === null ||
          current.source_version_kind === null) &&
        normalizeSyncStorageBoolean(current.complete_snapshot) &&
        observation.sourceVersion.kind === 'timestamp' &&
        Date.parse(observation.sourceVersion.value) <=
          Date.parse(requireTimestamp(current.observed_at))
      ) {
        return reject;
      }
      return updateObservation();

      async function updateObservation(): Promise<DesireObservationResult> {
        const superseded =
          current!.desired_signature !== observation.desiredSignature;
        const nextGeneration = generation + Number(superseded);
        await write(
          'advanceDesireObservation',
          [
            observation.internalId ?? null,
            observation.sourceVersion?.kind ?? null,
            observation.sourceVersion?.value ?? null,
            observation.observedAt,
            Number(observation.completeSnapshot),
            observation.desiredSignature,
            nextGeneration,
            observation.entityId,
            observation.sourceSystemId,
            observation.sourceExternalId,
            observation.targetSystemId,
          ],
        );
        if (superseded) {
          await write(
            'updateActionsSetStatusByDesireEntityIdAndDesireSourceSystemId',
            [
              observation.entityId,
              observation.sourceSystemId,
              observation.sourceExternalId,
              observation.targetSystemId,
              nextGeneration,
            ],
          );
        }
        return {
          accepted: true,
          generation: nextGeneration,
          superseded,
        };
      }
    },
  }) as Promise<DesireObservationResult>;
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
      loadCompleted: ({ systemId, entityId, syncRunId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'pollingReconciliation',
            name: 'loadCompleted',
          },
          execute: async () => {
            const row = (await read<{
              id: string;
              record_count: number | string;
            }>(
              'selectCompletedPollingRunSummary',
              [systemId, entityId, syncRunId],
            )).rows[0];
            return syncStorageSnapshot(row === undefined ? undefined : {
              pollingRunId: row.id,
              recordCount: normalizeSyncStorageNumber(row.record_count),
            });
          },
        }),
      loadLatestComplete: ({ systemId, entityId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'pollingReconciliation',
            name: 'loadLatestComplete',
          },
          execute: async () => {
            const row = (await read<{ id: string }>(
              'selectLatestCompletePollingRun',
              [systemId, entityId],
            )).rows[0];
            return syncStorageSnapshot(
              row === undefined ? undefined : { pollingRunId: row.id },
            );
          },
        }),
      listEvidence: ({ pollingRunId, lock = false }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'pollingReconciliation',
            name: lock ? 'lockEvidence' : 'listEvidence',
          },
          execute: async () => normalizeRemotePollingEvidence(
            (await read<RemotePollingEvidenceRow>(
              lock
                ? 'selectPollingEvidenceByPollingRunIdForUpdate'
                : 'selectPollingEvidenceByPollingRunId',
              [pollingRunId],
            )).rows,
          ),
        }),
      listLatestLogs: ({ systemId, entityId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'pollingReconciliation',
            name: 'listLatestLogs',
          },
          execute: async () => normalizeRemoteSyncLogs(
            (await read<RemoteSyncLogRow>(
              'selectLatestSyncLogs',
              [systemId, entityId],
            )).rows,
          ),
        }),
      listLogs: ({ pollingRunId, systemId, entityId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'pollingReconciliation',
            name: 'listLogs',
          },
          execute: async () => normalizeRemoteSyncLogs(
            (await read<RemoteSyncLogRow>(
              'selectSyncLogsForPollingRun',
              [pollingRunId, systemId, entityId],
            )).rows,
          ),
        }),
      ensureEntities: ({ system, entity }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'pollingReconciliation',
            name: 'ensureEntities',
          },
          execute: async () => {
            if (
              effect.sourceSystemId === undefined ||
              effect.targetSystemId === undefined ||
              effect.entityId === undefined
            ) {
              await write(
                'failReconciliationRun',
                [effect.message, effect.reconciliationRunId],
              );
              return;
            }
            await write(
              'insertSystemsOnConflict',
              [system.id, system.name, system.connectionType],
            );
            await write(
              'insertEntitiesOnConflict',
              [entity.id, entity.name, JSON.stringify(entity.schema)],
            );
          },
        }),
      begin: ({ pollingRunId, systemId, entityId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'pollingReconciliation',
            name: 'begin',
          },
          execute: async () => {
            await write(
              'insertPollingRunsOnConflict',
              [pollingRunId, systemId, entityId],
            );
            const existing = (await read<{ present: number | string }>(
              'selectPollingRunsByIdAndSystemId',
              [pollingRunId, systemId, entityId],
            )).rows[0];
            if (existing === undefined) {
              throw new Error(`Poll Run ${pollingRunId} cannot be resumed`);
            }
          },
        }),
      publish: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'pollingReconciliation',
          name: 'publish',
        },
        execute: async (operation) => {
          const locked = (await read(
            'selectPollingRunsByIdAndSystemIdForUpdate',
            [effect.pollingRunId, effect.systemId, effect.entityId],
          )).rows[0];
          if (locked === undefined) {
            throw new Error(
              `Poll Run ${effect.pollingRunId} cannot publish its snapshot`,
            );
          }
          const existing = (await read<{ id: string }>(
            'selectPublishedPollingRunForSync',
            [effect.systemId, effect.entityId, effect.syncRunId],
          )).rows[0];
          if (existing !== undefined) {
            return {
              pollingRunId: existing.id,
              evidence: normalizeRemotePollingEvidence(
                (await read<RemotePollingEvidenceRow>(
                  'selectPollingEvidenceByPollingRunId',
                  [existing.id],
                )).rows,
              ),
            };
          }
          await write(
            'deleteSyncLogsByPollingRunId',
            [effect.pollingRunId],
          );
          for (const record of effect.records) {
            const sourceVersion = sourceVersionFromObservation(
              record.observationMetadata,
            );
            await write(
              'insertSyncLogsOnConflict',
              [
                record.id,
                effect.systemId,
                effect.entityId,
                record.externalId,
                record.identifier,
                JSON.stringify(record.sourceRepresentation),
                JSON.stringify(record.identityProjection),
                JSON.stringify(record.transferProjection),
                JSON.stringify(record.sourceRepresentation),
                JSON.stringify(record.observationMetadata),
                effect.syncRunId,
                effect.pollingRunId,
                sourceVersion?.kind ?? null,
                sourceVersion?.value ?? null,
              ],
            );
          }
          const evidence = normalizeRemotePollingEvidence(
            (await read<RemotePollingEvidenceRow>(
              'selectPollingEvidenceByPollingRunId',
              [effect.pollingRunId],
            )).rows,
          );
          if (effect.preserveMappings !== true) {
            const externalIds = [
              ...effect.records.map(({ externalId }) => externalId),
              ...effect.records.flatMap(
                ({ mappingExternalIdAliases }) => mappingExternalIdAliases,
              ),
            ];
            await write(
              externalIds.length === 0
                ? 'archiveUnpresentedMappings'
                : 'archiveUnseenSyncMappings',
              externalIds.length === 0
                ? [effect.entityId, effect.systemId]
                : [effect.entityId, effect.systemId, ...externalIds],
            );
          }
          const updated = await write(
            'updatePollingRunsSetRecordCountById',
            [
              effect.records.length,
              effect.syncRunId,
              effect.pollingRunId,
            ],
          );
          syncStorageMutationOutcome({
            operation,
            affectedRows: updated.affectedRows,
            expectedRows: 1,
          });
          return { pollingRunId: effect.pollingRunId, evidence };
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
      loadPrerequisite: (input) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'pollingReconciliation',
          name: 'loadPrerequisite',
        },
        execute: async () => {
          const operation = input.pollingRunId === undefined
            ? 'selectLatestPollingStatus'
            : 'selectPollingRunForReconciliation';
          const parameters = input.pollingRunId === undefined
            ? [input.systemId, input.entityId]
            : [
                input.pollingRunId,
                input.syncRunId,
                input.systemId,
                input.entityId,
              ];
          const row = (await read<RemotePollingRow>(
            operation,
            parameters,
          )).rows[0];
          if (row === undefined) return { kind: 'MISSING' } as const;
          const polling = normalizeRemotePolling(row);
          return syncStorageSnapshot({
            polling,
            evidence: normalizeRemotePollingEvidence(
              (await read<RemotePollingEvidenceRow>(
                'selectPollingEvidenceByPollingRunId',
                [polling.pollingRunId],
              )).rows,
            ),
          });
        },
      }),
      loadHandoff: (input) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'pollingReconciliation',
          name: 'loadHandoff',
        },
        execute: async () => {
          const pollingRow = (await read<RemotePollingRow>(
            'selectPollingRunForHandoff',
            [
              input.pollingRunId,
              input.syncRunId,
              input.systemId,
              input.entityId,
            ],
          )).rows[0];
          const current = (await read<{ id: string }>(
            'selectCurrentPollingRunForReconciliation',
            [input.syncRunId, input.systemId, input.entityId],
          )).rows[0];
          return {
            polling: pollingRow === undefined
              ? undefined
              : normalizeRemotePolling(pollingRow),
            currentPollingRunId: current?.id,
            evidence: normalizeRemotePollingEvidence(
              (await read<RemotePollingEvidenceRow>(
                'selectPollingEvidenceByPollingRunIdForUpdate',
                [input.pollingRunId],
              )).rows,
            ),
          };
        },
      }),
      isCompleteForPhase: ({ pollingRunId, syncRunId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'pollingReconciliation',
            name: 'isCompleteForPhase',
          },
          execute: async () => (await read(
            'selectReconciliationPollingPrerequisite',
            [pollingRunId, syncRunId],
          )).rows[0] !== undefined,
        }),
      isReconciliationCompleteForPhase: (input) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'pollingReconciliation',
            name: 'isReconciliationCompleteForPhase',
          },
          execute: async () => (await read(
            'selectReconciliationRunsBySyncRunIdAndId',
            [
              input.pollingRunId,
              input.syncRunId,
              input.reconciliationRunId,
            ],
          )).rows[0] !== undefined,
        }),
      loadReconciliation: ({ reconciliationRunId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'pollingReconciliation',
            name: 'loadReconciliation',
          },
          execute: async () => {
            const row = (await read<RemoteReconciliationRow>(
              'selectReconciliationRunsById',
              [reconciliationRunId],
            )).rows[0];
            return syncStorageSnapshot(
              row === undefined
                ? undefined
                : normalizeRemoteReconciliation(
                    reconciliationRunId,
                    row,
                  ),
            );
          },
        }),
      beginReconciliation: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'pollingReconciliation',
          name: 'beginReconciliation',
        },
        execute: async () => {
          await write(
            'insertReconciliationRuns',
            [
              effect.reconciliationRunId,
              effect.sourceSystemId,
              effect.targetSystemId,
              effect.entityId,
            ],
          );
        },
      }),
      completeReconciliation: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'pollingReconciliation',
          name: 'completeReconciliation',
        },
        execute: async () => {
          const { result } = effect;
          await write(
            'completeReconciliationRunResult',
            [
              result.matchedCount,
              result.unmappedCount,
              result.pendingManualReviewCount,
              result.status,
              Number(result.policySatisfied),
              reconciliationStatusMessage(result),
              effect.reconciliationRunId,
            ],
          );
        },
      }),
      failReconciliation: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'pollingReconciliation',
          name: 'failReconciliation',
        },
        execute: async () => {
          await write(
            'failIncompleteReconciliationRun',
            [
              effect.reconciliationRunId,
              effect.sourceSystemId,
              effect.targetSystemId,
              effect.entityId,
              effect.message.startsWith('Reconciliation failed:')
                ? effect.message
                : `Reconciliation failed: ${effect.message}`,
            ],
          );
        },
      }),
      markLogsState: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'pollingReconciliation',
          name: 'markLogsState',
        },
        execute: async () => {
          for (const log of effect.logs) {
            await write(
              'updateSyncLogsSetReconciliationStateById',
              [effect.state, effect.state, log.id],
            );
          }
        },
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
      findReconciliationIdentity: (input) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'findReconciliationIdentity',
        },
        execute: async () => {
          const parameters: unknown[] = [
            input.entityId,
            input.log.system_id,
            input.log.external_id,
          ];
          const operation = input.state === 'ACTIVE'
            ? 'selectActiveReconciliationMapping' as const
            : 'selectSpecificReconciliationMapping' as const;
          if (input.state !== 'ACTIVE') parameters.push(input.state);
          const row = (await read<{ internal_id: string }>(
            operation,
            parameters,
          )).rows[0];
          return syncStorageSnapshot(
            row === undefined
              ? undefined
              : { internalId: row.internal_id },
          );
        },
      }),
      resolveCanonicalIdentity: (input) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'resolveCanonicalIdentity',
        },
        execute: async () => {
          const internalId = await identity.resolveCanonicalIdentity(input);
          return syncStorageSnapshot(
            internalId === undefined ? undefined : { internalId },
          );
        },
      }),
      loadMappedTarget: (input) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'loadMappedTarget',
        },
        execute: async () => syncStorageSnapshot(
          await identity.loadMappedTargetState(input),
        ),
      }),
      replaceMapping: (input) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'replaceMapping',
        },
        execute: async () => {
          await identity.replaceMapping(input);
          return { kind: 'APPLIED', affectedRows: 1 } as const;
        },
      }),
      archiveMapping: (input) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'archiveMapping',
        },
        execute: async () => {
          await identity.archiveMapping(input);
          return { kind: 'APPLIED', affectedRows: 1 } as const;
        },
      }),
      archiveMappingByExternalId: (input) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'archiveMappingByExternalId',
        },
        execute: async () => {
          await identity.archiveMappingByExternalId(input);
          return { kind: 'APPLIED', affectedRows: 1 } as const;
        },
      }),
      recordDeliveredProjection: (input) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'recordDeliveredProjection',
        },
        execute: async () => {
          await identity.recordDeliveredProjection(input);
          return { kind: 'APPLIED', affectedRows: 1 } as const;
        },
      }),
      updateDesiredProjection: (input) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'updateDesiredProjection',
        },
        execute: async () => {
          await identity.updateDesiredProjection(input);
          return { kind: 'APPLIED', affectedRows: 1 } as const;
        },
      }),
      upsertDesiredProjection: ({ entityId, desired }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'identityDesiredState',
            name: 'upsertDesiredProjection',
          },
          execute: async () => {
            const metadata = parseObservationMetadata(
              desired.log.observation_metadata,
            );
            const sourceVersion = sourceVersionFromObservation(metadata);
            const observed = desired.desireGeneration !== undefined
              ? {
                  accepted: true,
                  generation: desired.desireGeneration,
                  superseded: false,
                } satisfies DesireObservationResult
              : metadata === undefined
                ? undefined
                : await recordDesireObservation({
                    entityId,
                    internalId: desired.internalId,
                    sourceSystemId: desired.log.system_id,
                    sourceExternalId: desired.log.external_id,
                    targetSystemId: desired.targetSystemId,
                    ...(sourceVersion === undefined ? {} : { sourceVersion }),
                    observedAt: new Date().toISOString(),
                    completeSnapshot: true,
                    desiredSignature: JSON.stringify({
                      sourcePresent: desired.sourcePresent,
                      projection: desired.projection,
                    }),
                  });
            if (observed?.accepted === false) {
              return { kind: 'NO_CHANGE', affectedRows: 0 } as const;
            }
            if (desired.desireGeneration !== undefined) {
              const bound = await write(
                'supersedeDesireObservationInternalId',
                [
                  desired.internalId,
                  entityId,
                  desired.log.system_id,
                  desired.log.external_id,
                  desired.targetSystemId,
                  desired.desireGeneration,
                  desired.internalId,
                ],
              );
              if (bound.affectedRows !== 1) {
                return { kind: 'NO_CHANGE', affectedRows: 0 } as const;
              }
            }
            await identity.updateDesiredProjection({
              entityId,
              internalId: desired.internalId,
              sourceSystemId: desired.log.system_id,
              sourceExternalId: desired.log.external_id,
              targetSystemId: desired.targetSystemId,
              projection: desired.projection,
              sourcePresent: desired.sourcePresent,
              pollingRunId: desired.log.polling_run_id,
              ...(sourceVersion === undefined
                ? {}
                : {
                    sourceVersionKind: sourceVersion.kind,
                    sourceVersion: sourceVersion.value,
                  }),
              desireGeneration: observed?.generation ?? 1,
              ...(desired.deliveredProjection === undefined
                ? {}
                : { deliveredProjection: desired.deliveredProjection }),
            });
            return { kind: 'APPLIED', affectedRows: 1 } as const;
          },
        }),
      recordDesireObservation,
      finalizeDesiredAbsence: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'finalizeDesiredAbsence',
        },
        execute: async () => {
          const desired = (await read(
            'selectDesiredProjectionsByEntityIdAndInternalIdForUpdate',
            [
              effect.entityId,
              effect.internalId,
              effect.sourceSystemId,
              effect.sourceExternalId,
              effect.targetSystemId,
            ],
          )).rows[0];
          if (desired === undefined) {
            return { kind: 'MISSING' } as const;
          }
          for (const [systemId, externalId] of [
            [effect.sourceSystemId, effect.sourceExternalId],
            [effect.targetSystemId, effect.targetExternalId],
          ] as const) {
            await write(
              'updateMappingsSetStateByEntityIdAndInternalId',
              [effect.entityId, effect.internalId, systemId, externalId],
            );
          }
          await write(
            'updateDesiredProjectionsSetDeliveredProjectionByEntityIdAndInternalId',
            [
              effect.entityId,
              effect.internalId,
              effect.sourceSystemId,
              effect.sourceExternalId,
              effect.targetSystemId,
            ],
          );
          return syncStorageSnapshot({
            hasActiveMappings: (await read(
                'selectActiveIdentityMapping',
                [effect.entityId, effect.internalId],
              )).rows[0] !== undefined,
          });
        },
      }),
      markDesiredProjectionsAbsent: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'markDesiredProjectionsAbsent',
        },
        execute: async () => {
          await write(
            effect.presentExternalIds.length === 0
              ? 'updateDesiredProjectionsSetSourcePresentByEntityIdAndSourceSystemId'
              : 'markMissingDesiredProjectionsAbsent',
            [
              effect.pollingRunId,
              effect.entityId,
              effect.sourceSystemId,
              effect.targetSystemId,
              ...effect.presentExternalIds,
            ],
          );
          return (await read<{
            internal_id: string;
            source_external_id: string;
            target_external_id: string | null;
          }>(
            'selectDesiredProjectionsByEntityIdAndSourceSystemId',
            [
              effect.entityId,
              effect.sourceSystemId,
              effect.targetSystemId,
              effect.pollingRunId,
            ],
          )).rows.map((row) => ({
            internalId: row.internal_id,
            sourceExternalId: row.source_external_id,
            ...(row.target_external_id === null
              ? {}
              : { targetExternalId: row.target_external_id }),
          }));
        },
      }),
      upsertReconciliationMapping: ({ entityId, mapping }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'identityDesiredState',
            name: 'upsertReconciliationMapping',
          },
          execute: async () => {
            const existing = (await read<{ internal_id: string }>(
              'lockMappedIdentity',
              [
                entityId,
                mapping.log.system_id,
                mapping.log.external_id,
              ],
            )).rows[0];
            if (
              existing !== undefined &&
              mapping.state === 'MAPPED' &&
              existing.internal_id !== mapping.internalId
            ) {
              throw new Error(
                `Mapped identity conflict for ${mapping.log.system_id}:` +
                  mapping.log.external_id,
              );
            }
            if (existing !== undefined) {
              return { kind: 'NO_CHANGE', affectedRows: 0 } as const;
            }
            const unresolved = (await read<{
              internal_id: string;
              state: ReconciliationState;
              identifier: string | null;
            }>(
              'lockUnresolvedIdentityMapping',
              [
                entityId,
                mapping.log.system_id,
                mapping.log.external_id,
              ],
            )).rows.find((row) =>
              row.internal_id === mapping.internalId);
            if (
              unresolved?.state === mapping.state &&
              unresolved.identifier === (mapping.log.identifier ?? null)
            ) {
              return { kind: 'NO_CHANGE', affectedRows: 0 } as const;
            }
            await write(
              'upsertReconciliationMapping',
              [
                randomUUID(),
                entityId,
                mapping.log.system_id,
                mapping.internalId,
                mapping.log.external_id,
                mapping.log.identifier ?? null,
                mapping.state,
              ],
            );
            return { kind: 'APPLIED', affectedRows: 1 } as const;
          },
        }),
      archiveSupersededMappings: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'archiveSupersededMappings',
        },
        execute: async () => {
          let affectedRows = 0;
          for (const log of effect.logs) {
            const rows = (await read<{ id: string; internal_id: string }>(
              'lockUnresolvedIdentityMapping',
              [effect.entityId, log.system_id, log.external_id],
            )).rows;
            const desired = new Set(
              (effect.desiredMappings.get(log.id) ?? [])
                .map(({ internalId }) => internalId),
            );
            const ids = selectEngineSupersededMappingIds(
              rows.map((row) => ({
                id: row.id,
                internalId: row.internal_id,
              })),
              desired,
              effect.outcomes.has(log.id),
            );
            for (const id of ids) {
              affectedRows += (await write(
                'updateMappingsSetStateById',
                [id],
              )).affectedRows;
            }
          }
          return affectedRows === 0
            ? { kind: 'NO_CHANGE', affectedRows: 0 } as const
            : { kind: 'APPLIED', affectedRows } as const;
        },
      }),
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
      materializeTrigger: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'syncTarMaterialization',
          name: 'materializeTrigger',
        },
        execute: async (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: (await write(
            effect.status === 'processed'
              ? 'recordProcessedSyncTrigger'
              : 'upsertSyncProcessTrigger',
            [
              effect.transactionId,
              effect.sourceSystem,
              effect.eventType,
              effect.sourceId,
              JSON.stringify(effect.rawPayload),
            ],
          )).affectedRows > 0 ? 1 : 0,
          expectedRows: 1,
        }),
      }),
      updateTriggerPayload: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'syncTarMaterialization',
          name: 'updateTriggerPayload',
        },
        execute: async (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: (await write(
            'updateTriggersSetRawPayloadById',
            [JSON.stringify(effect.rawPayload), effect.transactionId],
          )).affectedRows,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      materializeAction: ({ transactionId, actionIndex, action }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'syncTarMaterialization',
            name: 'materializeAction',
          },
          execute: async () => {
            const id = `${transactionId}:${actionIndex}`;
            await write(
              'upsertSyncAction',
              [
                id,
                transactionId,
                actionIndex,
                action.targetSystem,
                JSON.stringify(action.transformedPayload),
                `${transactionId}#${actionIndex}#action`,
                action.operation,
                action.targetId ?? null,
                action.mappingIntent === undefined
                  ? null
                  : JSON.stringify(action.mappingIntent),
                action.dependencyActionIndexes === undefined
                  ? null
                  : JSON.stringify(action.dependencyActionIndexes),
              ],
            );
            return id;
          },
        }),
      linkActionToDesire: (identity) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'syncTarMaterialization',
          name: 'linkActionToDesire',
        },
        execute: async (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: (await write(
            'updateActionsSetDesireEntityIdByTransactionIdAndActionIndex',
            [
              identity.entityId,
              identity.internalId,
              identity.sourceSystemId,
              identity.sourceExternalId,
              identity.targetSystemId,
              identity.generation,
              identity.transactionId,
              identity.actionIndex,
            ],
          )).affectedRows,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      linkActionToCurrentDesire: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'syncTarMaterialization',
          name: 'linkActionToCurrentDesire',
        },
        execute: async (storageOperation) => {
          const current = (await read<{
            source_system_id: string;
            source_external_id: string;
            generation: number | string;
          }>(
            'selectDesireObservationsByEntityIdAndInternalId',
            [effect.entityId, effect.internalId, effect.targetSystemId],
          )).rows[0];
          if (current === undefined) {
            return { kind: 'NO_CHANGE', affectedRows: 0 } as const;
          }
          return syncStorageMutationOutcome({
            operation: storageOperation,
            affectedRows: (await write(
              'updateActionsSetDesireEntityIdByTransactionIdAndActionIndex',
              [
                effect.entityId,
                effect.internalId,
                current.source_system_id,
                current.source_external_id,
                effect.targetSystemId,
                normalizeSyncStorageNumber(current.generation),
                effect.transactionId,
                effect.actionIndex,
              ],
            )).affectedRows,
            expectedRows: 1,
            zero: 'CONFLICT',
          });
        },
      }),
      resetDeliveryError: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'syncTarMaterialization',
          name: 'resetDeliveryError',
        },
        execute: async (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: (await write(
            'resetBootstrapDeliveryError',
            [effect.deliveryStatus, effect.transactionId],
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

function normalizeRemotePolling(
  row: RemotePollingRow,
): SyncPollingStorageSnapshot {
  return {
    pollingRunId: row.id,
    status: row.status,
    recordCount: normalizeSyncStorageNumber(row.record_count),
    completedAt: normalizeSyncStorageTimestamp(row.completed_at),
    errorMessage: row.error_message ?? null,
    ...(row.sync_run_id === undefined
      ? {}
      : { syncRunId: row.sync_run_id }),
    ...(row.system_id === undefined ? {} : { systemId: row.system_id }),
    ...(row.entity_id === undefined ? {} : { entityId: row.entity_id }),
  };
}

function normalizeRemotePollingEvidence(
  rows: readonly RemotePollingEvidenceRow[],
): readonly SyncPollingEvidenceStorageSnapshot[] {
  return rows.map((row) => ({
    id: row.id,
    systemId: row.system_id,
    entityId: row.entity_id,
    externalId: row.external_id,
    syncRunId: row.sync_run_id,
    pollingRunId: row.polling_run_id,
  }));
}

function normalizeRemoteSyncLogs(
  rows: readonly RemoteSyncLogRow[],
): PersistedSyncLog[] {
  return rows.map((row) => ({
    id: row.id,
    system_id: row.system_id,
    external_id: row.external_id,
    identifier: row.identifier,
    payload: normalizeRemoteJson(row.payload),
    transfer_projection: normalizeRemoteJson(row.transfer_projection),
    observation_metadata: row.observation_metadata === null
      ? null
      : normalizeRemoteJson(row.observation_metadata),
    polling_run_id: row.polling_run_id,
  }));
}

function normalizeRemoteJson(
  value: string | Record<string, unknown>,
): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function normalizeRemoteReconciliation(
  reconciliationRunId: string,
  row: RemoteReconciliationRow,
): SyncReconciliationStorageSnapshot {
  return {
    reconciliationRunId,
    status: row.status,
    completedAt: normalizeSyncStorageTimestamp(row.completed_at),
    matchedCount: normalizeSyncStorageNumber(row.matched_count),
    unmappedCount: normalizeSyncStorageNumber(row.unmapped_count),
    pendingManualReviewCount: normalizeSyncStorageNumber(
      row.pending_manual_review_count,
    ),
    policySatisfied: normalizeSyncStorageBoolean(row.policy_satisfied),
    statusMessage: row.status_message ?? null,
  };
}

function reconciliationStatusMessage(result: {
  readonly matchedCount: number;
  readonly unmappedCount: number;
  readonly pendingManualReviewCount: number;
  readonly policySatisfied: boolean;
}): string {
  return `Reconciliation completed: ${result.matchedCount} matched, ` +
    `${result.unmappedCount} unmapped, ` +
    `${result.pendingManualReviewCount} pending manual review; ` +
    `policy ${result.policySatisfied ? 'satisfied' : 'unsatisfied'}`;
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

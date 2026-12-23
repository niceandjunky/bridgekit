// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type {
  RemoteAppPersistenceExecution,
  RemoteAppPersistenceExecutionHost,
} from './remote-app-persistence-execution-contract.js';
import type {
  RemoteSyncStorageOperation,
} from './remote-sync-storage-operation.js';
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
  NormalizedPollingDiagnostic,
  PersistedSyncLog,
  PollingRecord,
  ReconciliationState,
  SyncBootstrapOutcome,
  SyncBootstrapReviewDecision,
} from '../contracts/sync-persistence.js';
import type { SyncObservability } from './app-persistence-contract.js';
import {
  normalizeSyncStorageBoolean,
  normalizeSyncStorageNumber,
  normalizeSyncStorageTimestamp,
  normalizeSyncBootstrapInspectionReview,
  normalizeSyncBootstrapProposalOutcome,
  normalizeSyncBootstrapProposalReview,
  parseSyncStorageJsonObject,
  runSyncStorageOperation,
  syncStorageMutationOutcome,
  syncStorageSnapshot,
  type SyncStorageCapabilities,
  type SyncStorageMutationOutcome,
  type SyncBootstrapStorageRun,
  type SyncPollingEvidenceStorageSnapshot,
  type SyncPollingStorageSnapshot,
  type SyncReconciliationStorageSnapshot,
} from './sync-storage-capabilities.js';

interface RemotePollingRow extends Record<string, unknown> {
  readonly id: string;
  readonly status: string;
  readonly record_count: number | string;
  readonly completed_at: string | Date | null;
  readonly error_message: string | null;
  readonly sync_run_id: string | null;
  readonly system_id: string;
  readonly entity_id: string;
}

interface RemotePollingEvidenceRow extends Record<string, unknown> {
  readonly id: string;
  readonly system_id: string;
  readonly entity_id: string;
  readonly external_id: string;
  readonly sync_run_id: string;
  readonly polling_run_id: string;
}

interface RemotePollingProgressRow extends Record<string, unknown> {
  readonly checkpoint: unknown;
  readonly diagnostics: unknown;
  readonly next_attempt_at: string | Date | null;
  readonly attempt_count: number | string;
}

interface RemotePollingPageRow extends Record<string, unknown> {
  readonly page_index: number | string;
  readonly checkpoint_after: unknown;
  readonly records: unknown;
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

interface RemoteBootstrapStorageRow extends Record<string, unknown> {
  readonly id: string;
  readonly process_name: string;
  readonly status: SyncBootstrapStorageRun['status'];
  readonly sync_run_id: string;
  readonly started_at: string | Date;
  readonly completed_at: string | Date | null;
  readonly error_message: string | null;
  readonly source_system_id: string;
  readonly target_system_id: string | null;
  readonly entity_id: string | null;
  readonly source_polling_run_id: string | null;
  readonly target_polling_run_id: string | null;
  readonly schedule_was_enabled: number | boolean | null;
  readonly delivery_status: 'PENDING' | 'SUCCESS' | 'FAILED' | null;
  readonly report: string | Record<string, unknown> | null;
}

function parseRemoteJsonValue<Result>(
  value: unknown,
  label: string,
): Result {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as Result;
    } catch (error) {
      throw new Error(`${label} is invalid JSON`, { cause: error });
    }
  }
  return value as Result;
}

function parseOptionalRemoteJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  return parseRemoteJsonValue(value, 'Polling checkpoint');
}

function stringifyRemotePollingValue(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value);
}

function remoteBootstrapStorageRun(
  row: RemoteBootstrapStorageRow,
): SyncBootstrapStorageRun {
  return {
    bootstrapRunId: row.id,
    processName: row.process_name,
    status: row.status,
    syncRunId: row.sync_run_id,
    startedAt: requireTimestamp(row.started_at),
    completedAt: normalizeSyncStorageTimestamp(row.completed_at),
    errorMessage: row.error_message,
    sourceSystemId: row.source_system_id,
    targetSystemId: row.target_system_id,
    entityId: row.entity_id,
    sourcePollingRunId: row.source_polling_run_id,
    targetPollingRunId: row.target_polling_run_id,
    scheduleWasEnabled: row.schedule_was_enabled === null
      ? null
      : normalizeSyncStorageBoolean(row.schedule_was_enabled),
    deliveryStatus: row.delivery_status,
    report: row.report === null
      ? null
      : parseSyncStorageJsonObject(
          row.report,
          `Bootstrap run ${row.id} report`,
        ),
  };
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

export type RemoteSyncStorageOperationExecutor = <
  Row extends Record<string, unknown> = Record<string, unknown>,
>(
  host: RemoteAppPersistenceExecutionHost,
  operation: RemoteSyncStorageOperation,
  parameters?: readonly unknown[],
) => Promise<{ rows: Row[]; affectedRows: number }>;

export async function loadRemoteSyncObservability(
  host: RemoteAppPersistenceExecutionHost,
  execute: RemoteSyncStorageOperationExecutor,
): Promise<SyncObservability> {
  const schedules = (await execute<{
    process_name: string;
    enabled: number | boolean;
    next_due_at: string;
    active_run_id: string | null;
    lease_owner: string | null;
    lease_expires_at: string | null;
  }>(host, 'selectSyncSchedules')).rows;
  const runs = (await execute<{
    id: string;
    process_name: string;
    phase: string;
    attempts: number;
    lease_owner: string | null;
    lease_expires_at: string | null;
    updated_at: string;
  }>(host, 'selectSyncRuns')).rows;
  const snapshot = (await execute<{
    success: number;
    incomplete: number;
    records: number;
  }>(host, 'selectPollingRuns')).rows[0] ?? {
    success: 0,
    incomplete: 0,
    records: 0,
  };
  const actionRows = (await execute<{
    status: string;
    count: number;
  }>(host, 'selectActions')).rows;
  const retry = (await execute<{ count: number }>(
    host,
    'selectResults',
  )).rows[0]?.count ?? 0;
  const ambiguous = (await execute<{ count: number }>(
    host,
    'selectActionDeliveryAttemptsByAttemptNumber',
  )).rows[0]?.count ?? 0;
  const review = (await execute<{
    id: string;
    sync_run_id: string;
    source: 'NORMAL_SYNC' | 'BOOTSTRAP';
    reason: string;
    created_at: string;
  }>(host, 'selectSyncLogs')).rows[0];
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

export function createRemoteSyncStorageCapabilities(
  execution: RemoteAppPersistenceExecution,
  host: RemoteAppPersistenceExecutionHost,
  executeStorageOperation: RemoteSyncStorageOperationExecutor,
): SyncStorageCapabilities {
  const dialect = execution.dialect;
  const identity = createAsyncEngineIdentityState(
    createRemoteAppPersistenceIdentityEffects(execution, host),
  );
  const read = <Row extends Record<string, unknown>>(
    operation: RemoteSyncStorageOperation,
    parameters: readonly unknown[] = [],
  ) => executeStorageOperation<Row>(host, operation, parameters);
  const write = (
    operation: RemoteSyncStorageOperation,
    parameters: readonly unknown[],
  ) => executeStorageOperation(host, operation, parameters);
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
          zero: 'NO_CHANGE',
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
      fail: (effect) => updateOccurrence(
        'failSyncOccurrenceStorage',
        [
          effect.errorMessage,
          effect.syncRunId,
          effect.leaseOwner,
          effect.now,
        ],
        'fail',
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
          const row = (await read<RemotePollingRow>(
            'selectPollingRunsById',
            [pollingRunId],
          )).rows[0];
          return syncStorageSnapshot(
            row === undefined ? undefined : normalizeRemotePolling(row),
          );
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
      listEvidence: ({ pollingRunId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'pollingReconciliation',
            name: 'listEvidence',
          },
          execute: async () => normalizeRemotePollingEvidence(
            (await read<RemotePollingEvidenceRow>(
              'selectPollingEvidenceByPollingRunId',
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
            [
              JSON.stringify({
                classification: 'terminal',
                reason: effect.errorMessage,
              }),
              effect.errorMessage,
              effect.pollingRunId,
            ],
          )).affectedRows,
          expectedRows: 1,
        }),
      }),
      retry: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'pollingReconciliation',
          name: 'retry',
        },
        conflictOnKnownDuplicate: true,
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'updatePollingRunsSetRetryById',
            [
              effect.nextAttemptAt,
              JSON.stringify(effect.diagnostic),
              effect.errorMessage,
              effect.pollingRunId,
            ],
          )).affectedRows,
          expectedRows: 1,
        }),
      }),
      loadProgress: ({ pollingRunId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'pollingReconciliation',
            name: 'loadProgress',
          },
          execute: async () => {
            const run = (await read<RemotePollingProgressRow>(
              'selectPollingProgress',
              [pollingRunId],
            )).rows[0];
            const pages = (await read<RemotePollingPageRow>(
              'selectPollingPages',
              [pollingRunId],
            )).rows;
            const records = pages.flatMap((page) =>
              parseRemoteJsonValue<readonly PollingRecord[]>(
                page.records,
                `Poll Run ${pollingRunId} page records`,
              ));
            const latest = pages.at(-1);
            return {
              checkpoint: latest === undefined
                ? parseOptionalRemoteJsonValue(run?.checkpoint)
                : parseOptionalRemoteJsonValue(latest.checkpoint_after),
              records,
              nextPageIndex: latest === undefined
                ? 0
                : normalizeSyncStorageNumber(latest.page_index) + 1,
              terminal:
                latest !== undefined && latest.checkpoint_after === null,
              attemptCount: run === undefined
                ? 0
                : normalizeSyncStorageNumber(run.attempt_count),
              ...(run?.diagnostics === null || run?.diagnostics === undefined
                ? {}
                : {
                    diagnostic: parseRemoteJsonValue<
                      NormalizedPollingDiagnostic
                    >(
                      run.diagnostics,
                      `Poll Run ${pollingRunId} diagnostics`,
                    ),
                  }),
              ...(run?.next_attempt_at === null ||
                run?.next_attempt_at === undefined
                ? {}
                : {
                    nextAttemptAt: normalizeSyncStorageTimestamp(
                      run.next_attempt_at,
                    ),
                  }),
            };
          },
        }),
      stagePage: (effect) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'pollingReconciliation',
            name: 'stagePage',
          },
          execute: async (operation) => {
            const staged = await write(
              'stagePollingPage',
              [
                effect.pollingRunId,
                effect.pageIndex,
                stringifyRemotePollingValue(effect.checkpointBefore),
                stringifyRemotePollingValue(effect.checkpointAfter),
                JSON.stringify(effect.records),
              ],
            );
            await write(
              'updatePollingCheckpoint',
              [
                stringifyRemotePollingValue(effect.checkpointAfter),
                effect.pollingRunId,
              ],
            );
            return syncStorageMutationOutcome({
              operation,
              affectedRows: staged.affectedRows,
              expectedRows: 1,
            });
          },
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
      inspect: (input) => runSyncStorageOperation({
        operation: { dialect, capability: 'bootstrap', name: 'inspect' },
        execute: async () => {
          const run = (await read<{
            id: string;
            process_name: string;
            status: SyncBootstrapStorageRun['status'];
            sync_run_id: string;
            started_at: string | Date;
            completed_at: string | Date | null;
            error_message: string | null;
            source_system_id: string;
            target_system_id: string | null;
            entity_id: string | null;
            source_polling_run_id: string | null;
            target_polling_run_id: string | null;
            schedule_was_enabled: number | boolean | null;
            delivery_status: 'PENDING' | 'SUCCESS' | 'FAILED' | null;
            report: string | Record<string, unknown> | null;
          }>(
            input.bootstrapRunId === undefined
              ? 'selectLatestBootstrapRun'
              : 'selectBootstrapRunById',
            [input.bootstrapRunId ?? input.processName],
          )).rows[0];
          if (run === undefined) return syncStorageSnapshot(undefined);
          const reviewCases = (await read<{
            id: string;
            bootstrap_run_id: string;
            system_id: string;
            external_id: string;
            reason: string;
            outcome: string | null;
            state: 'OPEN' | 'RESOLVED';
            candidate_ids: string | string[];
            snapshot_status: 'CURRENT' | 'STALE';
            proposal: string | Record<string, unknown>;
            updated_at: string | Date | null;
          }>(
            'selectBootstrapInspectionReviewCases',
            [run.id],
          )).rows.map((reviewCase) =>
            normalizeSyncBootstrapInspectionReview({
              id: reviewCase.id,
              bootstrapRunId: reviewCase.bootstrap_run_id,
              identity: {
                systemId: reviewCase.system_id,
                externalId: reviewCase.external_id,
              },
              reason: reviewCase.reason,
              outcome: reviewCase.outcome,
              state: reviewCase.state,
              candidateRecordIds: reviewCase.candidate_ids,
              snapshotStatus: reviewCase.snapshot_status,
              proposal: reviewCase.proposal,
              updatedAt: reviewCase.updated_at,
            })
          );
          const schedule = (await read<{
            enabled: number | boolean;
            next_due_at: string | Date;
          }>(
            'selectScheduleInspectionState',
            [input.processName],
          )).rows[0];
          const activation = (await read<{
            id: string;
            action_count: number | string;
            pending_count: number | string;
            processing_count: number | string;
            success_count: number | string;
            failed_count: number | string;
          }>(
            'selectBootstrapActivationActionCounts',
            [run.id],
          )).rows[0];
          return syncStorageSnapshot({
            run: {
              bootstrapRunId: run.id,
              processName: run.process_name,
              status: run.status,
              syncRunId: run.sync_run_id,
              startedAt: requireTimestamp(run.started_at),
              completedAt: normalizeSyncStorageTimestamp(run.completed_at),
              errorMessage: run.error_message,
              sourceSystemId: run.source_system_id,
              targetSystemId: run.target_system_id,
              entityId: run.entity_id,
              sourcePollingRunId: run.source_polling_run_id,
              targetPollingRunId: run.target_polling_run_id,
              scheduleWasEnabled: run.schedule_was_enabled === null
                ? null
                : normalizeSyncStorageBoolean(run.schedule_was_enabled),
              deliveryStatus: run.delivery_status,
              report: run.report === null
                ? null
                : parseSyncStorageJsonObject(
                    run.report,
                    `Bootstrap run ${run.id} report`,
                  ),
            },
            reviewCases,
            schedule: schedule === undefined
              ? undefined
              : {
                  enabled: normalizeSyncStorageBoolean(schedule.enabled),
                  nextDueAt: requireTimestamp(schedule.next_due_at),
                },
            activation: activation === undefined
              ? undefined
              : {
                  triggerId: activation.id,
                  actionCount: normalizeSyncStorageNumber(
                    activation.action_count,
                  ),
                  pendingCount: normalizeSyncStorageNumber(
                    activation.pending_count,
                  ),
                  processingCount: normalizeSyncStorageNumber(
                    activation.processing_count,
                  ),
                  successCount: normalizeSyncStorageNumber(
                    activation.success_count,
                  ),
                  failedCount: normalizeSyncStorageNumber(
                    activation.failed_count,
                  ),
                },
          });
        },
      }),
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
      loadLatest: ({ processName }) => runSyncStorageOperation({
        operation: { dialect, capability: 'bootstrap', name: 'loadLatest' },
        execute: async () => {
          const row = (await read<RemoteBootstrapStorageRow>(
            'selectLatestBootstrapRun',
            [processName],
          )).rows[0];
          return syncStorageSnapshot(
            row === undefined ? undefined : remoteBootstrapStorageRun(row),
          );
        },
      }),
      loadLatestForUpdate: ({ processName }) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'loadLatestForUpdate',
        },
        execute: async () => {
          const row = (await read<RemoteBootstrapStorageRow>(
            'selectSyncBootstrapRunsByProcessNameForUpdate',
            [processName],
          )).rows[0];
          return syncStorageSnapshot(
            row === undefined ? undefined : remoteBootstrapStorageRun(row),
          );
        },
      }),
      loadForUpdate: ({ bootstrapRunId }) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'loadForUpdate',
        },
        execute: async () => {
          const row = (await read<RemoteBootstrapStorageRow>(
            'selectSyncBootstrapRunByIdForUpdate',
            [bootstrapRunId],
          )).rows[0];
          return syncStorageSnapshot(
            row === undefined ? undefined : remoteBootstrapStorageRun(row),
          );
        },
      }),
      loadSnapshots: ({ bootstrapRunId }) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'loadSnapshots',
        },
        execute: async () => {
          const row = (await read<{
            source_polling_run_id: string | null;
            target_polling_run_id: string | null;
          }>(
            'selectBootstrapSnapshots',
            [bootstrapRunId],
          )).rows[0];
          return syncStorageSnapshot(
            row === undefined ||
              row.source_polling_run_id === null ||
              row.target_polling_run_id === null
              ? undefined
              : {
                  sourcePollingRunId: row.source_polling_run_id,
                  targetPollingRunId: row.target_polling_run_id,
                },
          );
        },
      }),
      loadRequirement: ({ processName }) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'loadRequirement',
        },
        execute: async () => {
          const latest = (await read<{ status: string }>(
            'selectLatestBootstrapStatus',
            [processName],
          )).rows[0];
          const schedule = (await read<{
            bootstrap_policy: 'none' | 'required-once';
          }>(
            'selectBootstrapPolicy',
            [processName],
          )).rows[0];
          const successful = (await read(
            'selectSuccessfulBootstrapRun',
            [processName],
          )).rows[0];
          return {
            policy: schedule?.bootstrap_policy,
            latestStatus: latest?.status as
              | SyncBootstrapStorageRun['status']
              | undefined,
            hasSuccessfulRun: successful !== undefined,
          };
        },
      }),
      beginPolling: (effect) => runSyncStorageOperation({
        operation: { dialect, capability: 'bootstrap', name: 'beginPolling' },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'insertSyncBootstrapRunsOnConflict',
            [
              effect.bootstrapRunId,
              effect.processName,
              effect.sourceSystemId,
              effect.targetSystemId,
              effect.entityId,
              effect.syncRunId,
              effect.scheduleWasEnabled === null
                ? null
                : Number(effect.scheduleWasEnabled),
            ],
          )).affectedRows,
          expectedRows: 1,
        }),
      }),
      admitForStart: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'admitForStart',
        },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'insertSyncBootstrapRuns',
            [
              effect.bootstrapRunId,
              effect.processName,
              effect.sourceSystemId,
              effect.targetSystemId,
              effect.entityId,
              effect.syncRunId,
              effect.scheduleWasEnabled === null
                ? null
                : Number(effect.scheduleWasEnabled),
            ],
          )).affectedRows,
          expectedRows: 1,
        }),
      }),
      start: ({ bootstrapRunId }) => runSyncStorageOperation({
        operation: { dialect, capability: 'bootstrap', name: 'start' },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'startBootstrapRun',
            [bootstrapRunId],
          )).affectedRows,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      loadProposalEvidence: (input) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'loadProposalEvidence',
        },
        execute: async () => {
          const outcomes = (await read<{
            system_id: string;
            external_id: string;
            outcome: SyncBootstrapOutcome;
            reason: string;
            candidate_ids: string | unknown;
            evidence: string | Record<string, unknown>;
            proposal: string | Record<string, unknown>;
          }>(
            'selectBootstrapProposalOutcomesForUpdate',
            [input.bootstrapRunId],
          )).rows.map((outcome) =>
            normalizeSyncBootstrapProposalOutcome({
              identity: {
              systemId: outcome.system_id,
              externalId: outcome.external_id,
              },
              outcome: outcome.outcome,
              reason: outcome.reason,
              candidateRecordIds: outcome.candidate_ids,
              evidence: outcome.evidence,
              proposal: outcome.proposal,
            })
          );
          const reviewCases = (await read<{
            id: string;
            system_id: string;
            external_id: string;
            outcome: SyncBootstrapOutcome | null;
            reason: string;
            candidate_ids: string | unknown;
            evidence: string | Record<string, unknown>;
            proposal: string | Record<string, unknown>;
            state: 'OPEN' | 'RESOLVED';
            decision: SyncBootstrapReviewDecision | null;
            decision_reason: string | null;
            reviewer: string | null;
            decided_at: string | Date | null;
            approved_source_polling_run_id: string | null;
            approved_target_polling_run_id: string | null;
            approval_valid: number | boolean;
          }>(
            input.requiredForActivationOnly
              ? 'selectSyncBootstrapReviewCasesByBootstrapRunIdForUpdate'
              : 'selectBootstrapProposalReviewCasesForUpdate',
            [input.bootstrapRunId],
          )).rows.map((reviewCase) =>
            normalizeSyncBootstrapProposalReview({
              reviewCaseId: reviewCase.id,
              identity: {
                systemId: reviewCase.system_id,
                externalId: reviewCase.external_id,
              },
              outcome: reviewCase.outcome,
              reason: reviewCase.reason,
              candidateRecordIds: reviewCase.candidate_ids,
              evidence: reviewCase.evidence,
              proposal: reviewCase.proposal,
              state: reviewCase.state,
              decision: reviewCase.decision,
              decisionReason: reviewCase.decision_reason,
              reviewer: reviewCase.reviewer,
              decidedAt: reviewCase.decided_at,
              sourcePollingRunId:
                reviewCase.approved_source_polling_run_id,
              targetPollingRunId:
                reviewCase.approved_target_polling_run_id,
              approvalValid: reviewCase.approval_valid,
            })
          );
          return { outcomes, reviewCases };
        },
      }),
      persistOutcomeProposal: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'persistOutcomeProposal',
        },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'updateSyncBootstrapOutcomesSetProposalByBootstrapRunIdAndSystemId',
            [
              JSON.stringify(effect.proposal),
              effect.bootstrapRunId,
              effect.identity.systemId,
              effect.identity.externalId,
            ],
          )).affectedRows,
          expectedRows: 1,
        }),
      }),
      persistReviewDecision: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'persistReviewDecision',
        },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'recordBootstrapPairingDecision',
            [
              effect.state,
              effect.decision,
              effect.reason,
              effect.reviewer,
              effect.reviewedAt,
              effect.sourcePollingRunId,
              effect.targetPollingRunId,
              Number(effect.approvalValid),
              JSON.stringify(effect.proposal),
              effect.reviewedAt,
              effect.reviewCaseId,
            ],
          )).affectedRows,
          expectedRows: 1,
        }),
      }),
      classifyTargetOnly: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'classifyTargetOnly',
        },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'classifyBootstrapTargetOnly',
            [
              effect.reason,
              effect.reviewer,
              effect.reviewedAt,
              JSON.stringify(effect.proposal),
              effect.sourcePollingRunId,
              effect.targetPollingRunId,
              effect.reviewedAt,
              effect.reviewCaseId,
            ],
          )).affectedRows,
          expectedRows: 1,
        }),
      }),
      insertAcceptedReviewCase: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'insertAcceptedReviewCase',
        },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'insertAcceptedBootstrapReviewCase',
            [
              effect.reviewCaseId,
              effect.bootstrapRunId,
              effect.identity.systemId,
              effect.identity.externalId,
              effect.reason,
              JSON.stringify(effect.candidateRecordIds),
              JSON.stringify(effect.evidence),
              JSON.stringify(effect.proposal),
              effect.outcome,
              Number(effect.requiredForActivation),
              effect.decision,
              effect.decisionReason,
              effect.reviewer,
              effect.decidedAt,
              effect.sourcePollingRunId,
              effect.targetPollingRunId,
              effect.decidedAt,
            ],
          )).affectedRows,
          expectedRows: 1,
        }),
      }),
      updateAcceptedReviewCase: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'updateAcceptedReviewCase',
        },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'updateAcceptedBootstrapReviewCase',
            [
              effect.decision,
              effect.decisionReason,
              effect.reviewer,
              effect.decidedAt,
              effect.sourcePollingRunId,
              effect.targetPollingRunId,
              JSON.stringify(effect.proposal),
              effect.decidedAt,
              effect.reviewCaseId,
            ],
          )).affectedRows,
          expectedRows: 1,
        }),
      }),
      loadRefreshEvidence: (input) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'loadRefreshEvidence',
        },
        execute: async () => {
          const priorReviews = (await read<{
            system_id: string;
            external_id: string;
            evidence: string | Record<string, unknown>;
            proposal: string | Record<string, unknown>;
            decision: SyncBootstrapReviewDecision | null;
            decision_reason: string | null;
            reviewer: string | null;
            decided_at: string | Date | null;
            approved_source_polling_run_id: string | null;
            approved_target_polling_run_id: string | null;
            approval_valid: number | boolean;
          }>(
            'selectBootstrapReviewDecisions',
            [input.bootstrapRunId],
          )).rows.map((review) => ({
            identity: {
              systemId: review.system_id,
              externalId: review.external_id,
            },
            evidence: parseSyncStorageJsonObject(
              review.evidence,
              `Bootstrap review retention ${review.system_id}:` +
                `${review.external_id} evidence`,
            ),
            proposal: parseSyncStorageJsonObject(
              review.proposal,
              `Bootstrap review retention ${review.system_id}:` +
                `${review.external_id} proposal`,
            ),
            decision: review.decision,
            decisionReason: review.decision_reason,
            reviewer: review.reviewer,
            decidedAt: normalizeSyncStorageTimestamp(review.decided_at),
            sourcePollingRunId: review.approved_source_polling_run_id,
            targetPollingRunId: review.approved_target_polling_run_id,
            approvalValid: normalizeSyncStorageBoolean(
              review.approval_valid,
            ),
          }));
          const logs = (await read<{
            id: string;
            system_id: string;
            external_id: string;
            identity_projection: string | Record<string, unknown>;
            transfer_projection: string | Record<string, unknown>;
            polling_run_id: string;
          }>(
            'selectSyncLogsByPollingRunId',
            [input.sourcePollingRunId, input.targetPollingRunId],
          )).rows.map((log) => ({
            id: log.id,
            systemId: log.system_id,
            externalId: log.external_id,
            identityProjection: parseSyncStorageJsonObject(
              log.identity_projection,
              'Bootstrap evidence identity projection',
            ),
            transferProjection: parseSyncStorageJsonObject(
              log.transfer_projection,
              'Bootstrap evidence transfer projection',
            ),
            pollingRunId: log.polling_run_id,
          }));
          return { priorReviews, logs };
        },
      }),
      loadActivationReviewState: ({ bootstrapRunId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'bootstrap',
            name: 'loadActivationReviewState',
          },
          execute: async () =>
            (await read<{
              outcome: SyncBootstrapOutcome | null;
              state: string;
              snapshot_status: string;
              decision: string | null;
              approval_valid: number | boolean;
              approved_source_polling_run_id: string | null;
              approved_target_polling_run_id: string | null;
            }>(
              'selectBootstrapActivationReviewState',
              [bootstrapRunId],
            )).rows.map((reviewCase) => ({
              outcome: reviewCase.outcome,
              state: reviewCase.state,
              snapshotStatus: reviewCase.snapshot_status,
              decision: reviewCase.decision,
              approvalValid: normalizeSyncStorageBoolean(
                reviewCase.approval_valid,
              ),
              sourcePollingRunId:
                reviewCase.approved_source_polling_run_id,
              targetPollingRunId:
                reviewCase.approved_target_polling_run_id,
            })),
        }),
      loadActivationEvidence: ({ bootstrapRunId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'bootstrap',
            name: 'loadActivationEvidence',
          },
          execute: async () => {
            const run = (await read<{
              source_system_id: string;
              target_system_id: string | null;
              entity_id: string | null;
              source_polling_run_id: string | null;
              target_polling_run_id: string | null;
            }>(
              'selectBootstrapActivationEvidence',
              [bootstrapRunId],
            )).rows[0];
            if (
              run === undefined ||
              run.target_system_id === null ||
              run.entity_id === null ||
              run.source_polling_run_id === null ||
              run.target_polling_run_id === null
            ) return syncStorageSnapshot(undefined);
            const [sourcePolling, targetPolling] = await Promise.all([
              read<{
                status: string;
                record_count: number | string;
              }>(
                'selectPollingRunsById',
                [run.source_polling_run_id],
              ),
              read<{
                status: string;
                record_count: number | string;
              }>(
                'selectPollingRunsById',
                [run.target_polling_run_id],
              ),
            ]);
            const [sourceRecords, targetRecords, outcomes] =
              await Promise.all([
                sourcePolling.rows[0]?.status === 'SUCCESS'
                  ? read<{
                      external_id: string;
                      payload: string | Record<string, unknown>;
                      transfer_projection: string | Record<string, unknown>;
                    }>(
                      'selectBootstrapActivationLogs',
                      [
                        run.source_polling_run_id,
                        run.source_system_id,
                        run.entity_id,
                      ],
                    )
                  : Promise.resolve({ rows: [], affectedRows: 0 }),
                targetPolling.rows[0]?.status === 'SUCCESS'
                  ? read<{
                      external_id: string;
                      transfer_projection: string | Record<string, unknown>;
                    }>(
                      'selectBootstrapActivationProjections',
                      [
                        run.target_polling_run_id,
                        run.target_system_id,
                        run.entity_id,
                      ],
                    )
                  : Promise.resolve({ rows: [], affectedRows: 0 }),
                read<{
                  system_id: string;
                  external_id: string;
                  outcome: SyncBootstrapOutcome;
                  proposal: string | Record<string, unknown>;
                }>(
                  'selectSyncBootstrapOutcomesByBootstrapRunId',
                  [bootstrapRunId],
                ),
              ]);
            return syncStorageSnapshot({
              sourceSystemId: run.source_system_id,
              targetSystemId: run.target_system_id,
              entityId: run.entity_id,
              sourcePollingRunId: run.source_polling_run_id,
              targetPollingRunId: run.target_polling_run_id,
              sourceRecordCount:
                sourcePolling.rows[0]?.status === 'SUCCESS'
                  ? normalizeSyncStorageNumber(
                      sourcePolling.rows[0].record_count,
                    )
                  : null,
              targetRecordCount:
                targetPolling.rows[0]?.status === 'SUCCESS'
                  ? normalizeSyncStorageNumber(
                      targetPolling.rows[0].record_count,
                    )
                  : null,
              sourceRecords: sourceRecords.rows.map((record) => ({
                externalId: record.external_id,
                payload: parseSyncStorageJsonObject(
                  record.payload,
                  `Bootstrap activation source ${record.external_id} payload`,
                ),
                transferProjection: parseSyncStorageJsonObject(
                  record.transfer_projection,
                  `Bootstrap activation source ` +
                    `${record.external_id} desired projection`,
                ),
              })),
              targetRecords: targetRecords.rows.map((record) => ({
                externalId: record.external_id,
                transferProjection: parseSyncStorageJsonObject(
                  record.transfer_projection,
                  `Bootstrap activation target ` +
                    `${record.external_id} delivered projection`,
                ),
              })),
              outcomes: outcomes.rows.map((outcome) => ({
                identity: {
                  systemId: outcome.system_id,
                  externalId: outcome.external_id,
                },
                outcome: outcome.outcome,
                proposal: parseSyncStorageJsonObject(
                  outcome.proposal,
                  `Bootstrap activation outcome ${outcome.system_id}:` +
                    `${outcome.external_id} proposal`,
                ),
              })),
            });
          },
        }),
      completeActivation: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'completeActivation',
        },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'activateBootstrapRun',
            [
              effect.reviewer,
              effect.reason,
              effect.sourcePollingRunId,
              effect.targetPollingRunId,
              effect.maximumSnapshotAgeMs,
              effect.activatedAt,
              effect.activatedAt,
              effect.bootstrapRunId,
            ],
          )).affectedRows,
          expectedRows: 1,
          zero: 'NO_CHANGE',
        }),
      }),
      updateDeliveryStatus: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'updateDeliveryStatus',
        },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            effect.clearError
              ? 'resetBootstrapDeliveryError'
              : 'updateBootstrapDeliveryStatus',
            [
              effect.status,
              effect.bootstrapRunId,
            ],
          )).affectedRows,
          expectedRows: 1,
        }),
      }),
      persistRefresh: (effect) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'persistRefresh',
        },
        execute: async (operation) => {
          const updated = await write(
            'updateSyncBootstrapRunsSetSourcePollingRunIdById',
            [
              effect.sourcePollingRunId,
              effect.targetPollingRunId,
              effect.status,
              JSON.stringify(effect.report),
              effect.bootstrapRunId,
            ],
          );
          syncStorageMutationOutcome({
            operation,
            affectedRows: updated.affectedRows,
            expectedRows: 1,
          });
          await write(
            'deleteSyncBootstrapOutcomesByBootstrapRunId',
            [effect.bootstrapRunId],
          );
          await write(
            'updateSyncBootstrapReviewCasesSetRequiredForActivationByBootstrapRunId',
            [effect.bootstrapRunId],
          );
          for (const outcome of effect.outcomes) {
            await write(
              'insertSyncBootstrapOutcomes',
              [
                effect.bootstrapRunId,
                outcome.identity.systemId,
                outcome.identity.externalId,
                outcome.outcome,
                outcome.reason,
                JSON.stringify(outcome.candidateRecordIds),
                JSON.stringify(outcome.evidence),
                JSON.stringify(outcome.proposal),
              ],
            );
          }
          for (const reviewCase of effect.reviewCases) {
            await write(
              'insertSyncBootstrapReviewCasesOnConflict',
              [
                reviewCase.reviewCaseId,
                effect.bootstrapRunId,
                reviewCase.identity.systemId,
                reviewCase.identity.externalId,
                reviewCase.reason,
                JSON.stringify(reviewCase.candidateRecordIds),
                JSON.stringify(reviewCase.evidence),
                JSON.stringify(reviewCase.proposal),
                reviewCase.outcome,
                Number(reviewCase.requiredForActivation),
                reviewCase.state,
                reviewCase.decision,
                reviewCase.decisionReason,
                reviewCase.reviewer,
                reviewCase.decidedAt,
                reviewCase.sourcePollingRunId,
                reviewCase.targetPollingRunId,
                Number(reviewCase.approvalValid),
              ],
            );
          }
          return { kind: 'APPLIED' as const, affectedRows: 1 };
        },
      }),
      setPhase: ({ bootstrapRunId, phase }) => runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'bootstrap',
          name: 'setPhase',
        },
        execute: async (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (await write(
            'advanceBootstrapRunPhase',
            [phase, bootstrapRunId],
          )).affectedRows,
          expectedRows: 1,
        }),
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
      countExclusiveMappingViolations: ({ entityId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'identityDesiredState',
            name: 'countExclusiveMappingViolations',
          },
          execute: async () => normalizeSyncStorageNumber(
            (await read<{ count: number | string }>(
              'selectMappingsByEntityId',
              [entityId],
            )).rows[0]?.count ?? 0,
          ),
        }),
      hasOtherMappedExternalRecord: ({ entityId, log, internalId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'identityDesiredState',
            name: 'hasOtherMappedExternalRecord',
          },
          execute: async () => (await read(
            'selectOtherMappedExternalRecord',
            [entityId, log.system_id, internalId, log.external_id],
          )).rows[0] !== undefined,
        }),
      hasActiveMapping: ({ entityId, internalId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'identityDesiredState',
            name: 'hasActiveMapping',
          },
          execute: async () => (await read(
            'selectActiveIdentityMapping',
            [entityId, internalId],
          )).rows[0] !== undefined,
        }),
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
      isActionEligibleForDelivery: ({ actionId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'syncTarMaterialization',
            name: 'isActionEligibleForDelivery',
          },
          execute: async () => {
            const action = (await read<{
              desire_entity_id: string | null;
              desire_source_system_id: string | null;
              desire_source_external_id: string | null;
              desire_target_system_id: string | null;
              desire_generation: number | string | null;
              status: string;
              delivery_phase: string;
            }>('selectActionsById', [actionId])).rows[0];
            if (action === undefined) return false;
            if (
              action.desire_entity_id === null ||
              action.desire_source_system_id === null ||
              action.desire_source_external_id === null ||
              action.desire_target_system_id === null ||
              action.desire_generation === null
            ) return true;
            const current = (await read<{ generation: number | string }>(
              'selectDesireObservationsByEntityIdAndSourceSystemId',
              [
                action.desire_entity_id,
                action.desire_source_system_id,
                action.desire_source_external_id,
                action.desire_target_system_id,
              ],
            )).rows[0];
            if (
              current !== undefined &&
              normalizeSyncStorageNumber(current.generation) !==
                normalizeSyncStorageNumber(action.desire_generation)
            ) {
              if (
                action.status === 'PROCESSING' ||
                action.delivery_phase === 'MAPPING_PERSISTENCE'
              ) return true;
              const latest = (await read<{ ambiguous: number | boolean }>(
                'selectActionDeliveryAttemptsByActionId',
                [actionId],
              )).rows[0];
              return normalizeSyncStorageBoolean(latest?.ambiguous);
            }
            return (await read(
              'selectActionsByDesireEntityIdAndDesireSourceSystemId',
              [
                action.desire_entity_id,
                action.desire_source_system_id,
                action.desire_source_external_id,
                action.desire_target_system_id,
                action.desire_generation,
              ],
            )).rows[0] === undefined;
          },
        }),
      loadDelivery: ({ transactionId }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'syncTarMaterialization',
            name: 'loadDelivery',
          },
          execute: async () => {
            await read(
              'selectActionsByTransactionIdForUpdate',
              [transactionId],
            );
            const actions = (await read<{
              total: number | string;
              success: number | string;
              failed: number | string;
            }>(
              'selectActionsByTransactionId',
              [transactionId],
            )).rows[0];
            const trigger = (await read<{
              trigger_status: string;
              pending: number | string;
            }>(
              'selectTriggerDeliverySummary',
              [transactionId],
            )).rows[0];
            return {
              actionCount: normalizeSyncStorageNumber(actions?.total ?? 0),
              successCount: normalizeSyncStorageNumber(actions?.success ?? 0),
              failedCount: normalizeSyncStorageNumber(actions?.failed ?? 0),
              triggerStatus: trigger?.trigger_status,
              pendingCount: normalizeSyncStorageNumber(trigger?.pending ?? 0),
              deliveryError: undefined,
            };
          },
        }),
      updateTriggerDeliveryStatus: ({ transactionId, status }) =>
        runSyncStorageOperation({
          operation: {
            dialect,
            capability: 'syncTarMaterialization',
            name: 'updateTriggerDeliveryStatus',
          },
          execute: async (operation) => syncStorageMutationOutcome({
            operation,
            affectedRows: (await write(
              'updateTriggerStatusFromActionResult',
              [status, transactionId],
            )).affectedRows,
            expectedRows: 1,
          }),
        }),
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
    errorMessage: row.error_message,
    syncRunId: row.sync_run_id,
    systemId: row.system_id,
    entityId: row.entity_id,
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

// SPDX-License-Identifier: Apache-2.0
import type {
  DesireActionIdentity,
  DesireObservation,
  DesireObservationResult,
} from '../contracts/desire-generation.js';
import type {
  BeginSyncBootstrapInput,
  CompleteSyncProcessInput,
  NormalizedPollingDiagnostic,
  PersistedSyncBootstrapRun,
  PersistedSyncBootstrapSnapshots,
  PersistedSyncLog,
  PollingEntityRegistration,
  PollingRecord,
  PollingSystemRegistration,
  ReconciliationDesiredProjection,
  ReconciliationMappingUpdate,
  ReconciliationState,
  RecordSyncProcessInput,
  SyncBootstrapReport,
} from '../contracts/sync-persistence.js';
import type {
  AppPersistence,
} from './app-persistence-contract.js';
import {
  getSyncEngineIdentityState,
} from './engine-identity-state.js';
import type {
  EnginePollingEvidenceRecord,
} from './engine-sync-polling-transition.js';
import type {
  SqliteTarStorage,
} from './sqlite-tar-storage.js';
import {
  createSqliteBootstrapStorageCapabilities,
} from './sqlite-bootstrap-storage.js';
import {
  normalizeSyncStorageBoolean,
  normalizeSyncStorageNumber,
  normalizeSyncStorageTimestamp,
  parseSyncStorageJsonObject,
  runSyncStorageOperation,
  syncStorageMutationOutcome,
  syncStorageSnapshot,
  type SyncOccurrenceStorageSnapshot,
  type SyncPollingEvidenceStorageSnapshot,
  type SyncPollingStorageSnapshot,
  type SyncReconciliationStorageSnapshot,
  type SyncStorageCapabilities,
} from './sync-storage-capabilities.js';
import type {
  SqliteNormalizer,
  SqlitePersistenceStorage,
  SqliteRow,
} from './sqlite-shared.js';
import { hasSqlitePersistenceOperations } from './sqlite-shared.js';

export interface SqliteSyncPersistenceStorage
  extends SqlitePersistenceStorage {
  readonly tarStorage: SqliteTarStorage;
  transaction<Result>(operation: () => Result): () => Result;
  ensurePollingEntities(
    system: PollingSystemRegistration,
    entity: PollingEntityRegistration,
  ): void;
  beginPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): void;
  completePollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
    syncRunId: string,
    records: readonly PollingRecord[],
    options?: { preserveMappings?: boolean },
  ): {
    readonly pollingRunId: string;
    readonly evidence: readonly EnginePollingEvidenceRecord[];
  };
  failPollingRun(pollingRunId: string, message: string): void;
  beginReconciliationRun(
    runId: string,
    sourceSystemId: string,
    targetSystemId: string,
    entityId: string,
  ): void;
  listLatestSyncLogs(systemId: string, entityId: string): PersistedSyncLog[];
  findReconciliationIdentity(
    entityId: string,
    log: PersistedSyncLog,
    state: ReconciliationState | 'ACTIVE' | 'ARCHIVED',
  ): string | undefined;
  upsertReconciliationMapping(
    entityId: string,
    mapping: ReconciliationMappingUpdate,
  ): boolean;
  upsertDesiredProjection(
    entityId: string,
    desired: ReconciliationDesiredProjection,
  ): boolean;
  recordDesireObservation(
    observation: DesireObservation,
  ): DesireObservationResult;
  linkActionToDesire(identity: DesireActionIdentity): void;
  linkActionToCurrentDesire(
    transactionId: string,
    actionIndex: number,
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): boolean;
  isActionEligibleForDelivery(actionId: string): boolean;
  replaceReconciliationMapping(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): void;
  archiveSupersededReconciliationMappings(
    entityId: string,
    logs: readonly PersistedSyncLog[],
    desiredMappings: ReadonlyMap<
      string,
      readonly ReconciliationMappingUpdate[]
    >,
    outcomes: ReadonlyMap<string, ReconciliationState>,
  ): number;
  countExclusiveMappingViolations(entityId: string): number;
  hasOtherMappedExternalRecord(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): boolean;
  markSyncLogsState(
    logs: readonly PersistedSyncLog[],
    state: ReconciliationState,
  ): void;
  completeReconciliationRun(
    runId: string,
    result: {
      matchedCount: number;
      unmappedCount: number;
      pendingManualReviewCount: number;
      status: 'SUCCESS' | 'PARTIAL';
      policySatisfied: boolean;
    },
  ): void;
  beginSyncBootstrap(input: BeginSyncBootstrapInput): void;
  awaitSyncBootstrap(input: BeginSyncBootstrapInput): void;
  completeSyncBootstrap(report: SyncBootstrapReport): void;
  getLatestSyncBootstrapRun(
    processName: string,
  ): PersistedSyncBootstrapRun | undefined;
  getSyncBootstrapSnapshots(
    bootstrapRunId: string,
  ): PersistedSyncBootstrapSnapshots | undefined;
  isSyncBootstrapRequired(processName: string): boolean;
  checkpointSyncBootstrapActivation<Result>(
    operation: () => Result | Promise<Result>,
  ): Promise<
    | { readonly kind: 'COMPLETED'; readonly value: Result }
    | { readonly kind: 'ROLLED_BACK'; readonly error: unknown }
  >;
  recordSyncProcess(input: RecordSyncProcessInput): void;
  completeSyncProcess(input: CompleteSyncProcessInput): void;
  advanceSyncBootstrapIfReady(bootstrapRunId: string): void;
  failReconciliationRun(runId: string, message: string): void;
  getLatestCompletePollingRunId(
    systemId: string,
    entityId: string,
  ): string | undefined;
  listSyncLogsForPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[];
  getCompletedPollingRun(
    systemId: string,
    entityId: string,
    syncRunId: string,
  ): { pollingRunId: string; recordCount: number } | undefined;
  markDesiredProjectionsAbsent(
    entityId: string,
    sourceSystemId: string,
    targetSystemId: string,
    pollingRunId: string,
    presentExternalIds: readonly string[],
  ): void;
}

function isSqliteSyncStoragePersistence(
  persistence: AppPersistence,
): persistence is AppPersistence & SqliteSyncPersistenceStorage {
  return hasSqlitePersistenceOperations(persistence);
}

export function createSqliteSyncStorageCapabilities(
  persistence: AppPersistence,
): SyncStorageCapabilities {
  if (!isSqliteSyncStoragePersistence(persistence)) {
    throw new Error(
      'SQLite Sync storage capabilities require a database connection',
    );
  }
  return {
    schedule: {
      register: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'schedule',
          name: 'register',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => {
          persistence.prepare(`
            INSERT INTO sync_schedules (
              process_name, source_system, event_type, bootstrap_policy,
              recurrence, time_zone, enabled, next_due_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(process_name) DO NOTHING
          `).run(
            effect.processName,
            effect.sourceSystem,
            effect.eventType,
            effect.bootstrapPolicy,
            JSON.stringify(effect.recurrence),
            effect.timeZone,
            Number(effect.enabled),
            effect.nextDueAt,
          );
          return syncStorageMutationOutcome({
            operation: storageOperation,
            affectedRows: persistence.prepare(`
              UPDATE sync_schedules
              SET bootstrap_policy = ?,
                  revision = revision + CASE
                    WHEN bootstrap_policy != ? THEN 1
                    ELSE 0
                  END,
                  updated_at = CURRENT_TIMESTAMP
              WHERE process_name = ?
            `).run(
              effect.bootstrapPolicy,
              effect.bootstrapPolicy,
              effect.processName,
            ).changes,
            expectedRows: 1,
          });
        },
      }),
      load: ({ processName }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'schedule',
          name: 'load',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT process_name, source_system, event_type, bootstrap_policy,
              recurrence, time_zone, enabled, next_due_at, last_occurrence_at,
              active_run_id, bootstrap_was_enabled, lease_owner,
              lease_expires_at, revision
            FROM sync_schedules
            WHERE process_name = ?
          `).get<{
            process_name: string;
            source_system: string;
            event_type: string;
            bootstrap_policy: 'none' | 'required-once';
            recurrence: string;
            time_zone: string;
            enabled: number;
            next_due_at: string;
            last_occurrence_at: string | null;
            active_run_id: string | null;
            bootstrap_was_enabled: number | null;
            lease_owner: string | null;
            lease_expires_at: string | null;
            revision: number;
          }>(processName);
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
            nextDueAt: requireSqliteSyncTimestamp(row.next_due_at),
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
      lock: () => undefined,
      applyBootstrapGate: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'schedule',
          name: 'applyBootstrapGate',
        },
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_schedules
            SET bootstrap_was_enabled = CASE
                  WHEN ? THEN COALESCE(bootstrap_was_enabled, enabled)
                  ELSE NULL
                END,
                enabled = CASE
                  WHEN ? THEN 0
                  ELSE COALESCE(bootstrap_was_enabled, enabled)
                END,
                updated_at = CURRENT_TIMESTAMP
            WHERE process_name = ?
          `).run(
            Number(effect.required),
            Number(effect.required),
            effect.processName,
          ).changes,
          expectedRows: 1,
          zero: 'NO_CHANGE',
        }),
      }),
      applyIntent: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'schedule',
          name: 'applyIntent',
        },
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_schedules
            SET bootstrap_was_enabled = ?,
                enabled = ?,
                next_due_at = COALESCE(?, next_due_at),
                revision = revision + ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE process_name = ?
          `).run(
            effect.bootstrapWasEnabled === null
              ? null
              : Number(effect.bootstrapWasEnabled),
            Number(effect.enabled),
            effect.nextDueAt ?? null,
            effect.revisionIncrement,
            effect.processName,
          ).changes,
          expectedRows: 1,
        }),
      }),
      updateRecurrence: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'schedule',
          name: 'updateRecurrence',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_schedules
            SET recurrence = ?, time_zone = ?, next_due_at = ?,
              revision = revision + 1, updated_at = CURRENT_TIMESTAMP
            WHERE process_name = ? AND revision = ?
          `).run(
            JSON.stringify(effect.recurrence),
            effect.timeZone,
            effect.nextDueAt,
            effect.processName,
            effect.expectedRevision,
          ).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      attachOccurrence: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'schedule',
          name: 'attachOccurrence',
        },
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_schedules
            SET next_due_at = COALESCE(?, next_due_at),
                last_occurrence_at = ?,
                active_run_id = ?,
                lease_owner = ?,
                lease_expires_at = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE process_name = ?
          `).run(
            effect.nextDueAt ?? null,
            effect.scheduledOccurrenceAt,
            effect.syncRunId,
            effect.leaseOwner,
            effect.leaseExpiresAt,
            effect.processName,
          ).changes,
          expectedRows: 1,
        }),
      }),
      preserveOccurrence: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'schedule',
          name: 'preserveOccurrence',
        },
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_schedules
            SET next_due_at = ?,
                active_run_id = NULL,
                lease_owner = NULL,
                lease_expires_at = NULL,
                updated_at = CURRENT_TIMESTAMP
            WHERE process_name = ?
          `).run(effect.nextDueAt, effect.processName).changes,
          expectedRows: 1,
        }),
      }),
      claimLease: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'schedule',
          name: 'claimLease',
        },
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_schedules
            SET lease_owner = ?,
                lease_expires_at = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE process_name = ? AND active_run_id = ?
          `).run(
            effect.leaseOwner,
            effect.leaseExpiresAt,
            effect.processName,
            effect.syncRunId,
          ).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      renewLease: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'schedule',
          name: 'renewLease',
        },
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_schedules
            SET lease_expires_at = ?, updated_at = CURRENT_TIMESTAMP
            WHERE process_name = ?
              AND active_run_id = ?
              AND lease_owner = ?
          `).run(
            effect.leaseExpiresAt,
            effect.processName,
            effect.syncRunId,
            effect.leaseOwner,
          ).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      releaseLease: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'schedule',
          name: 'releaseLease',
        },
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_schedules
            SET lease_owner = NULL,
                lease_expires_at = NULL,
                updated_at = CURRENT_TIMESTAMP
            WHERE process_name = ?
              AND active_run_id = ?
              AND lease_owner = ?
          `).run(
            effect.processName,
            effect.syncRunId,
            effect.leaseOwner,
          ).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      completeOccurrence: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'schedule',
          name: 'completeOccurrence',
        },
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_schedules
            SET active_run_id = NULL,
                lease_owner = NULL,
                lease_expires_at = NULL,
                updated_at = CURRENT_TIMESTAMP
            WHERE process_name = ? AND active_run_id = ?
          `).run(effect.processName, effect.syncRunId).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
    },
    syncOccurrence: {
      lock: () => undefined,
      load: ({ syncRunId }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncOccurrence',
          name: 'load',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT id, process_name, scheduled_occurrence_at, trigger_id,
              phase, attempts, lease_owner, lease_expires_at, completed_at,
              error_message
            FROM sync_runs
            WHERE id = ?
          `).get<{
            id: string;
            process_name: string;
            scheduled_occurrence_at: string;
            trigger_id: string;
            phase: string;
            attempts: number;
            lease_owner: string | null;
            lease_expires_at: string | null;
            completed_at: string | null;
            error_message: string | null;
          }>(syncRunId);
          return syncStorageSnapshot(
            row === undefined ? undefined : sqliteOccurrenceStorage(row),
          );
        },
      }),
      loadForOccurrence: ({ processName, scheduledOccurrenceAt }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'syncOccurrence',
            name: 'loadForOccurrence',
          },
          execute: () => {
            const row = persistence.prepare(`
              SELECT id, process_name, scheduled_occurrence_at, trigger_id,
                phase, attempts, lease_owner, lease_expires_at, completed_at,
                error_message
              FROM sync_runs
              WHERE process_name = ? AND scheduled_occurrence_at = ?
            `).get<SqliteOccurrenceStorageRow>(
              processName,
              scheduledOccurrenceAt,
            );
            return syncStorageSnapshot(
              row === undefined ? undefined : sqliteOccurrenceStorage(row),
            );
          },
        }),
      loadFinalization: ({ triggerId }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncOccurrence',
          name: 'loadFinalization',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT sync_runs.id, sync_runs.process_name,
              sync_runs.lease_owner, sync_runs.completed_at,
              EXISTS (
                SELECT 1 FROM sync_logs
                WHERE sync_logs.sync_run_id = sync_runs.id
                  AND sync_logs.reconciliation_state =
                    'PENDING_MANUAL_REVIEW'
              ) AS has_pending_manual_review,
              EXISTS (
                SELECT 1 FROM actions
                WHERE actions.transaction_id = ?
                  AND actions.status != 'SUCCESS'
              ) AS has_incomplete_action
            FROM sync_runs
            WHERE sync_runs.trigger_id = ?
          `).get<{
            id: string;
            process_name: string;
            lease_owner: string | null;
            completed_at: string | null;
            has_pending_manual_review: number;
            has_incomplete_action: number;
          }>(triggerId, triggerId);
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
          dialect: 'sqlite',
          capability: 'syncOccurrence',
          name: 'create',
        },
        execute: () => {
          const existingTrigger = persistence.prepare(`
            SELECT id FROM triggers
            WHERE source_system = ? AND source_id = ?
          `).get<{ id: string }>(effect.sourceSystem, effect.sourceId);
          const triggerId = existingTrigger?.id ?? effect.triggerId;
          if (existingTrigger === undefined) {
            persistence.prepare(`
              INSERT INTO triggers (
                id, source_system, event_type, source_id, raw_payload,
                status, idempotency_key
              ) VALUES (?, ?, ?, ?, ?, 'pending', ?)
            `).run(
              effect.triggerId,
              effect.sourceSystem,
              effect.eventType,
              effect.sourceId,
              JSON.stringify(effect.rawPayload),
              effect.idempotencyKey,
            );
          }
          persistence.prepare(`
            INSERT INTO sync_runs (
              id, process_name, scheduled_occurrence_at, trigger_id, phase,
              attempts, lease_owner, lease_expires_at
            ) VALUES (?, ?, ?, ?, 'PENDING_POLL', ?, ?, ?)
          `).run(
            effect.syncRunId,
            effect.processName,
            effect.scheduledOccurrenceAt,
            triggerId,
            effect.leaseOwner === null ? 0 : 1,
            effect.leaseOwner,
            effect.leaseExpiresAt,
          );
          const created = persistence.prepare(`
            SELECT id, process_name, scheduled_occurrence_at, trigger_id,
              phase, attempts, lease_owner, lease_expires_at, completed_at,
              error_message
            FROM sync_runs
            WHERE id = ?
          `).get<SqliteOccurrenceStorageRow>(effect.syncRunId);
          if (created === undefined) {
            throw new Error(`Sync Run ${effect.syncRunId} was not created`);
          }
          return sqliteOccurrenceStorage(created);
        },
      }),
      claim: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncOccurrence',
          name: 'claim',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_runs
            SET lease_owner = ?,
                lease_expires_at = ?,
                attempts = attempts + 1,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
              AND completed_at IS NULL
              AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
          `).run(
            effect.leaseOwner,
            effect.leaseExpiresAt,
            effect.syncRunId,
            effect.now,
          ).changes,
          expectedRows: 1,
          success: 'CLAIMED',
          zero: 'CONFLICT',
        }),
      }),
      renewLease: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncOccurrence',
          name: 'renewLease',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_runs
            SET lease_expires_at = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
              AND completed_at IS NULL
              AND lease_owner = ?
              AND lease_expires_at > ?
          `).run(
            effect.leaseExpiresAt,
            effect.syncRunId,
            effect.leaseOwner,
            effect.now,
          ).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      release: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncOccurrence',
          name: 'release',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_runs
            SET phase = 'PENDING_POLL',
                error_message = ?,
                lease_owner = NULL,
                lease_expires_at = NULL,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
              AND completed_at IS NULL
              AND lease_owner = ?
              AND (? IS NULL OR lease_expires_at > ?)
          `).run(
            effect.errorMessage,
            effect.syncRunId,
            effect.leaseOwner,
            effect.now ?? null,
            effect.now ?? null,
          ).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      claimPhase: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncOccurrence',
          name: 'claimPhase',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_runs
            SET phase = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND lease_owner = ? AND completed_at IS NULL
              AND (? IS NULL OR lease_expires_at > ?)
          `).run(
            effect.phase,
            effect.syncRunId,
            effect.leaseOwner,
            effect.leaseFenceAt,
            effect.leaseFenceAt,
          ).changes,
          expectedRows: 1,
          success: 'CLAIMED',
          zero: 'CONFLICT',
        }),
      }),
      finalize: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncOccurrence',
          name: 'finalize',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_runs
            SET phase = ?,
                error_message = NULL,
                completed_at = CURRENT_TIMESTAMP,
                lease_owner = NULL,
                lease_expires_at = NULL,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND completed_at IS NULL
              AND lease_owner IS NOT NULL
          `).run(effect.phase, effect.syncRunId).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      fail: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncOccurrence',
          name: 'fail',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_runs
            SET phase = 'FAILED',
                error_message = ?,
                completed_at = CURRENT_TIMESTAMP,
                lease_owner = NULL,
                lease_expires_at = NULL,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
              AND completed_at IS NULL
              AND lease_owner = ?
              AND lease_expires_at > ?
          `).run(
            effect.errorMessage,
            effect.syncRunId,
            effect.leaseOwner,
            effect.now,
          ).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      updateFinalPhase: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncOccurrence',
          name: 'updateFinalPhase',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_runs
            SET phase = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `).run(effect.phase, effect.syncRunId).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
    },
    pollingReconciliation: {
      load: ({ pollingRunId }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'pollingReconciliation',
          name: 'load',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT id, status, completed_at, record_count, error_message,
              sync_run_id, system_id, entity_id
            FROM polling_runs
            WHERE id = ?
          `).get<SqlitePollingStorageRow>(pollingRunId);
          return syncStorageSnapshot(
            row === undefined ? undefined : sqlitePollingStorage(row),
          );
        },
      }),
      loadCompleted: ({ systemId, entityId, syncRunId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'pollingReconciliation',
            name: 'loadCompleted',
          },
          execute: () => syncStorageSnapshot(
            persistence.getCompletedPollingRun(
              systemId,
              entityId,
              syncRunId,
            ),
          ),
        }),
      loadLatestComplete: ({ systemId, entityId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'pollingReconciliation',
            name: 'loadLatestComplete',
          },
          execute: () => {
            const pollingRunId =
              persistence.getLatestCompletePollingRunId(systemId, entityId);
            return syncStorageSnapshot(
              pollingRunId === undefined ? undefined : { pollingRunId },
            );
          },
        }),
      listEvidence: ({ pollingRunId }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'pollingReconciliation',
          name: 'listEvidence',
        },
        execute: () => sqlitePollingEvidence(persistence, pollingRunId),
      }),
      listLatestLogs: ({ systemId, entityId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'pollingReconciliation',
            name: 'listLatestLogs',
          },
          execute: () =>
            persistence.listLatestSyncLogs(systemId, entityId),
        }),
      listLogs: ({ pollingRunId, systemId, entityId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'pollingReconciliation',
            name: 'listLogs',
          },
          execute: () => persistence.listSyncLogsForPollingRun(
            pollingRunId,
            systemId,
            entityId,
          ),
        }),
      ensureEntities: ({ system, entity }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'pollingReconciliation',
            name: 'ensureEntities',
          },
          execute: () => {
            persistence.ensurePollingEntities(system, entity);
          },
        }),
      begin: ({ pollingRunId, systemId, entityId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'pollingReconciliation',
            name: 'begin',
          },
          execute: () => {
            persistence.beginPollingRun(pollingRunId, systemId, entityId);
          },
        }),
      publish: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'pollingReconciliation',
          name: 'publish',
        },
        execute: () => persistence.completePollingRun(
          effect.pollingRunId,
          effect.systemId,
          effect.entityId,
          effect.syncRunId,
          effect.records,
          effect.preserveMappings === undefined
            ? undefined
            : { preserveMappings: effect.preserveMappings },
        ),
      }),
      fail: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'pollingReconciliation',
          name: 'fail',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE polling_runs
            SET attempt_count = attempt_count + 1,
              diagnostics = ?,
              next_attempt_at = NULL,
              status = 'FAILED', error_message = ?,
              completed_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `).run(
            JSON.stringify({
              classification: 'terminal',
              reason: effect.errorMessage,
            }),
            effect.errorMessage,
            effect.pollingRunId,
          ).changes,
          expectedRows: 1,
        }),
      }),
      retry: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'pollingReconciliation',
          name: 'retry',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE polling_runs
            SET attempt_count = attempt_count + 1,
                next_attempt_at = ?,
                diagnostics = ?,
                error_message = ?,
                completed_at = NULL,
                status = 'RUNNING'
            WHERE id = ?
          `).run(
            effect.nextAttemptAt,
            JSON.stringify(effect.diagnostic),
            effect.errorMessage,
            effect.pollingRunId,
          ).changes,
          expectedRows: 1,
        }),
      }),
      loadProgress: ({ pollingRunId }) => {
        const run = persistence.prepare(`
          SELECT checkpoint, diagnostics, next_attempt_at, attempt_count
          FROM polling_runs
          WHERE id = ?
        `).get<{
          checkpoint: string | null;
          diagnostics: string | null;
          next_attempt_at: string | null;
          attempt_count: number;
        }>(pollingRunId);
        const pages = persistence.prepare(`
          SELECT page_index, checkpoint_after, records
          FROM polling_pages
          WHERE polling_run_id = ?
          ORDER BY page_index ASC
        `).all<{
          page_index: number;
          checkpoint_after: string | null;
          records: string;
        }>(pollingRunId);
        const records = pages.flatMap((page) =>
          JSON.parse(page.records) as PollingRecord[]
        );
        const latest = pages.at(-1);
        return {
          checkpoint: run?.checkpoint === null || run?.checkpoint === undefined
            ? undefined
            : JSON.parse(run.checkpoint),
          records,
          nextPageIndex: latest === undefined
            ? 0
            : latest.page_index + 1,
          terminal: latest?.checkpoint_after === null,
          attemptCount: run?.attempt_count ?? 0,
          ...(run?.diagnostics === null || run?.diagnostics === undefined
            ? {}
            : {
                diagnostic: JSON.parse(
                  run.diagnostics,
                ) as NormalizedPollingDiagnostic,
              }),
          ...(run?.next_attempt_at === null ||
            run?.next_attempt_at === undefined
            ? {}
            : { nextAttemptAt: run.next_attempt_at }),
        };
      },
      stagePage: (effect) => {
        const affectedRows = persistence.transaction(() => {
          const staged = persistence.prepare(`
            INSERT OR REPLACE INTO polling_pages (
              polling_run_id,
              page_index,
              checkpoint_before,
              checkpoint_after,
              records
            ) VALUES (?, ?, ?, ?, ?)
          `).run(
            effect.pollingRunId,
            effect.pageIndex,
            effect.checkpointBefore === undefined
              ? null
              : JSON.stringify(effect.checkpointBefore),
            effect.checkpointAfter === undefined
              ? null
              : JSON.stringify(effect.checkpointAfter),
            JSON.stringify(effect.records),
          );
          persistence.prepare(`
            UPDATE polling_runs
            SET checkpoint = ?
            WHERE id = ?
          `).run(
            effect.checkpointAfter === undefined
              ? null
              : JSON.stringify(effect.checkpointAfter),
            effect.pollingRunId,
          );
          return staged.changes;
        })();
        return {
          kind: 'APPLIED' as const,
          affectedRows,
        };
      },
      loadPrerequisite: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'pollingReconciliation',
          name: 'loadPrerequisite',
        },
        execute: () => {
          const row = input.pollingRunId === undefined
            ? persistence.prepare(`
                SELECT id, status, record_count, sync_run_id,
                  system_id, entity_id, completed_at, error_message
                FROM polling_runs
                WHERE system_id = ? AND entity_id = ?
                ORDER BY started_at DESC, rowid DESC
                LIMIT 1
              `).get<SqlitePollingStorageRow>(
                input.systemId,
                input.entityId,
              )
            : persistence.prepare(`
                SELECT id, status, record_count, sync_run_id,
                  system_id, entity_id, completed_at, error_message
                FROM polling_runs
                WHERE id = ?
                  AND sync_run_id = ?
                  AND system_id = ?
                  AND entity_id = ?
              `).get<SqlitePollingStorageRow>(
                input.pollingRunId,
                input.syncRunId,
                input.systemId,
                input.entityId,
              );
          if (row === undefined) return { kind: 'MISSING' } as const;
          const polling = sqlitePollingStorage(row);
          return syncStorageSnapshot({
            polling,
            evidence: sqlitePollingEvidence(persistence, polling.pollingRunId),
          });
        },
      }),
      loadHandoff: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'pollingReconciliation',
          name: 'loadHandoff',
        },
        execute: () => {
          const polling = persistence.prepare(`
            SELECT id, status, record_count, sync_run_id,
              system_id, entity_id, completed_at, error_message
            FROM polling_runs
            WHERE id = ?
              AND sync_run_id = ?
              AND system_id = ?
              AND entity_id = ?
          `).get<SqlitePollingStorageRow>(
            input.pollingRunId,
            input.syncRunId,
            input.systemId,
            input.entityId,
          );
          const current = persistence.prepare(`
            SELECT id
            FROM polling_runs
            WHERE sync_run_id = ? AND system_id = ? AND entity_id = ?
            ORDER BY started_at DESC, rowid DESC
            LIMIT 1
          `).get<{ id: string }>(
            input.syncRunId,
            input.systemId,
            input.entityId,
          );
          return {
            polling: polling === undefined
              ? undefined
              : sqlitePollingStorage(polling),
            currentPollingRunId: current?.id,
            evidence: sqlitePollingEvidence(
              persistence,
              input.pollingRunId,
            ),
          };
        },
      }),
      isCompleteForPhase: ({ pollingRunId, syncRunId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'pollingReconciliation',
            name: 'isCompleteForPhase',
          },
          execute: () => persistence.prepare(`
            SELECT 1
            FROM polling_runs
            WHERE id = ? AND sync_run_id = ? AND status = 'SUCCESS'
          `).get(pollingRunId, syncRunId) !== undefined,
        }),
      isReconciliationCompleteForPhase: (input) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'pollingReconciliation',
            name: 'isReconciliationCompleteForPhase',
          },
          execute: () => persistence.prepare(`
            SELECT reconciliation.id
            FROM reconciliation_runs AS reconciliation
            INNER JOIN polling_runs AS polling
              ON polling.id = ?
             AND polling.sync_run_id = ?
             AND polling.status = 'SUCCESS'
            WHERE reconciliation.id = ?
              AND reconciliation.source_system_id = polling.system_id
              AND reconciliation.entity_id = polling.entity_id
              AND reconciliation.status IN ('SUCCESS', 'PARTIAL')
              AND reconciliation.completed_at >= polling.completed_at
          `).get(
            input.pollingRunId,
            input.syncRunId,
            input.reconciliationRunId,
          ) !== undefined,
        }),
      loadReconciliation: ({ reconciliationRunId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'pollingReconciliation',
            name: 'loadReconciliation',
          },
          execute: () => {
            const row = persistence.prepare(`
              SELECT status, completed_at, matched_count, unmapped_count,
                pending_manual_review_count, policy_satisfied, status_message
              FROM reconciliation_runs
              WHERE id = ?
            `).get<SqliteReconciliationStorageRow>(reconciliationRunId);
            return syncStorageSnapshot(
              row === undefined
                ? undefined
                : sqliteReconciliationStorage(reconciliationRunId, row),
            );
          },
        }),
      beginReconciliation: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'pollingReconciliation',
          name: 'beginReconciliation',
        },
        execute: () => {
          persistence.beginReconciliationRun(
            effect.reconciliationRunId,
            effect.sourceSystemId,
            effect.targetSystemId,
            effect.entityId,
          );
        },
      }),
      completeReconciliation: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'pollingReconciliation',
          name: 'completeReconciliation',
        },
        execute: () => {
          persistence.completeReconciliationRun(
            effect.reconciliationRunId,
            effect.result,
          );
        },
      }),
      failReconciliation: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'pollingReconciliation',
          name: 'failReconciliation',
        },
        execute: () => {
          if (
            effect.sourceSystemId === undefined ||
            effect.targetSystemId === undefined ||
            effect.entityId === undefined
          ) {
            persistence.failReconciliationRun(
              effect.reconciliationRunId,
              effect.message,
            );
            return;
          }
          persistence.prepare(`
            INSERT INTO reconciliation_runs (
              id, source_system_id, target_system_id, entity_id,
              status, completed_at, policy_satisfied, status_message
            ) VALUES (?, ?, ?, ?, 'PARTIAL', CURRENT_TIMESTAMP, 0, ?)
            ON CONFLICT(id) DO UPDATE SET
              status = 'PARTIAL',
              completed_at = CURRENT_TIMESTAMP,
              policy_satisfied = 0,
              status_message = excluded.status_message
          `).run(
            effect.reconciliationRunId,
            effect.sourceSystemId,
            effect.targetSystemId,
            effect.entityId,
            effect.message.startsWith('Reconciliation failed:')
              ? effect.message
              : `Reconciliation failed: ${effect.message}`,
          );
        },
      }),
      markLogsState: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'pollingReconciliation',
          name: 'markLogsState',
        },
        execute: () => {
          persistence.markSyncLogsState(effect.logs, effect.state);
        },
      }),
    },
    bootstrap: createSqliteBootstrapStorageCapabilities(persistence),
    identityDesiredState: {
      countExclusiveMappingViolations: ({ entityId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'identityDesiredState',
            name: 'countExclusiveMappingViolations',
          },
          execute: () => persistence.countExclusiveMappingViolations(entityId),
        }),
      hasOtherMappedExternalRecord: ({ entityId, log, internalId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'identityDesiredState',
            name: 'hasOtherMappedExternalRecord',
          },
          execute: () => persistence.hasOtherMappedExternalRecord(
            entityId,
            log,
            internalId,
          ),
        }),
      hasActiveMapping: ({ entityId, internalId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'identityDesiredState',
            name: 'hasActiveMapping',
          },
          execute: () => persistence.prepare(`
            SELECT 1
            FROM mappings
            WHERE entity_id = ? AND internal_id = ? AND state = 'MAPPED'
            LIMIT 1
          `).get(entityId, internalId) !== undefined,
        }),
      findReconciliationIdentity: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'findReconciliationIdentity',
        },
        execute: () => {
          const internalId =
            persistence.findReconciliationIdentity(
              input.entityId,
              input.log,
              input.state,
            );
          return syncStorageSnapshot(
            internalId === undefined ? undefined : { internalId },
          );
        },
      }),
      resolveCanonicalIdentity: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'resolveCanonicalIdentity',
        },
        execute: () => {
          const internalId =
            getSyncEngineIdentityState(persistence).resolveCanonicalIdentity(
              input,
            );
          return syncStorageSnapshot(
            internalId === undefined ? undefined : { internalId },
          );
        },
      }),
      loadMappedTarget: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'loadMappedTarget',
        },
        execute: () => {
          const state = getSyncEngineIdentityState(
            persistence,
          ).loadMappedTargetState(input);
          return syncStorageSnapshot(state);
        },
      }),
      replaceMapping: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'replaceMapping',
        },
        execute: () => {
          getSyncEngineIdentityState(persistence).replaceMapping(input);
          return { kind: 'APPLIED', affectedRows: 1 } as const;
        },
      }),
      archiveMapping: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'archiveMapping',
        },
        execute: () => {
          getSyncEngineIdentityState(persistence).archiveMapping(input);
          return { kind: 'APPLIED', affectedRows: 1 } as const;
        },
      }),
      archiveMappingByExternalId: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'archiveMappingByExternalId',
        },
        execute: () => {
          getSyncEngineIdentityState(
            persistence,
          ).archiveMappingByExternalId(input);
          return { kind: 'APPLIED', affectedRows: 1 } as const;
        },
      }),
      recordDeliveredProjection: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'recordDeliveredProjection',
        },
        execute: () => {
          getSyncEngineIdentityState(
            persistence,
          ).recordDeliveredProjection(input);
          return { kind: 'APPLIED', affectedRows: 1 } as const;
        },
      }),
      updateDesiredProjection: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'updateDesiredProjection',
        },
        execute: () => {
          getSyncEngineIdentityState(
            persistence,
          ).updateDesiredProjection(input);
          return { kind: 'APPLIED', affectedRows: 1 } as const;
        },
      }),
      upsertDesiredProjection: ({ entityId, desired }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'identityDesiredState',
            name: 'upsertDesiredProjection',
          },
          execute: () => persistence.upsertDesiredProjection(entityId, desired)
            ? { kind: 'APPLIED', affectedRows: 1 } as const
            : { kind: 'NO_CHANGE', affectedRows: 0 } as const,
        }),
      recordDesireObservation: (observation) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'recordDesireObservation',
        },
        execute: () => persistence.recordDesireObservation(observation),
      }),
      finalizeDesiredAbsence: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'finalizeDesiredAbsence',
        },
        execute: () => {
          const desired = persistence.prepare(`
            SELECT 1
            FROM desired_projections
            WHERE entity_id = ?
              AND internal_id = ?
              AND source_system_id = ?
              AND source_external_id = ?
              AND target_system_id = ?
              AND source_present = 0
          `).get(
            effect.entityId,
            effect.internalId,
            effect.sourceSystemId,
            effect.sourceExternalId,
            effect.targetSystemId,
          );
          if (desired === undefined) {
            return { kind: 'MISSING' } as const;
          }
          const archive = persistence.prepare(`
            UPDATE mappings
            SET state = 'ARCHIVED',
                archived_at = COALESCE(archived_at, CURRENT_TIMESTAMP),
                updated_at = CURRENT_TIMESTAMP
            WHERE entity_id = ?
              AND internal_id = ?
              AND system_id = ?
              AND external_id = ?
              AND state = 'MAPPED'
          `);
          archive.run(
            effect.entityId,
            effect.internalId,
            effect.sourceSystemId,
            effect.sourceExternalId,
          );
          archive.run(
            effect.entityId,
            effect.internalId,
            effect.targetSystemId,
            effect.targetExternalId,
          );
          persistence.prepare(`
            UPDATE desired_projections
            SET delivered_projection = NULL,
                delivered_at = CURRENT_TIMESTAMP,
                updated_at = CURRENT_TIMESTAMP
            WHERE entity_id = ?
              AND internal_id = ?
              AND source_system_id = ?
              AND source_external_id = ?
              AND target_system_id = ?
              AND source_present = 0
          `).run(
            effect.entityId,
            effect.internalId,
            effect.sourceSystemId,
            effect.sourceExternalId,
            effect.targetSystemId,
          );
          return syncStorageSnapshot({
            hasActiveMappings: persistence.prepare(`
              SELECT 1
              FROM mappings
              WHERE entity_id = ? AND internal_id = ? AND state = 'MAPPED'
              LIMIT 1
            `).get(effect.entityId, effect.internalId) !== undefined,
          });
        },
      }),
      markDesiredProjectionsAbsent: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'markDesiredProjectionsAbsent',
        },
        execute: () => {
          persistence.markDesiredProjectionsAbsent(
            effect.entityId,
            effect.sourceSystemId,
            effect.targetSystemId,
            effect.pollingRunId,
            effect.presentExternalIds,
          );
          return persistence.prepare(`
            SELECT desired.internal_id, desired.source_external_id,
                   mappings.external_id AS target_external_id
            FROM desired_projections AS desired
            INNER JOIN mappings AS source
              ON source.entity_id = desired.entity_id
             AND source.internal_id = desired.internal_id
             AND source.system_id = desired.source_system_id
             AND source.external_id = desired.source_external_id
             AND source.state = 'MAPPED'
            LEFT JOIN mappings
              ON mappings.entity_id = desired.entity_id
             AND mappings.internal_id = desired.internal_id
             AND mappings.system_id = desired.target_system_id
             AND mappings.state = 'MAPPED'
            WHERE desired.entity_id = ?
              AND desired.source_system_id = ?
              AND desired.target_system_id = ?
              AND desired.source_present = 0
              AND desired.polling_run_id = ?
          `).all(
            effect.entityId,
            effect.sourceSystemId,
            effect.targetSystemId,
            effect.pollingRunId,
          ).map((row) => {
            const absence = row as {
              internal_id: string;
              source_external_id: string;
              target_external_id: string | null;
            };
            return {
              internalId: absence.internal_id,
              sourceExternalId: absence.source_external_id,
              ...(absence.target_external_id === null
                ? {}
                : { targetExternalId: absence.target_external_id }),
            };
          });
        },
      }),
      upsertReconciliationMapping: ({ entityId, mapping }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'identityDesiredState',
            name: 'upsertReconciliationMapping',
          },
          execute: () => {
            const changed =
              persistence.upsertReconciliationMapping(entityId, mapping);
            return changed
              ? { kind: 'APPLIED', affectedRows: 1 } as const
              : { kind: 'NO_CHANGE', affectedRows: 0 } as const;
          },
        }),
      archiveSupersededMappings: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'archiveSupersededMappings',
        },
        execute: () => {
          const affectedRows =
            persistence.archiveSupersededReconciliationMappings(
            effect.entityId,
            effect.logs,
            effect.desiredMappings,
            effect.outcomes,
          );
          return affectedRows === 0
            ? { kind: 'NO_CHANGE', affectedRows: 0 } as const
            : { kind: 'APPLIED', affectedRows } as const;
        },
      }),
      load: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'load',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT entity_id, internal_id, target_system_id,
              delivered_projection, delivered_at
            FROM desired_projections
            WHERE entity_id = ? AND internal_id = ?
              AND source_system_id = ? AND source_external_id = ?
              AND target_system_id = ?
          `).get<{
            entity_id: string;
            internal_id: string;
            target_system_id: string;
            delivered_projection: string | null;
            delivered_at: string | null;
          }>(
            input.entityId,
            input.internalId,
            input.sourceSystemId,
            input.sourceExternalId,
            input.targetSystemId,
          );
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
        operation: {
          dialect: 'sqlite',
          capability: 'identityDesiredState',
          name: 'clearDeliveredProjection',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE desired_projections
            SET delivered_projection = NULL, delivered_at = CURRENT_TIMESTAMP,
              updated_at = CURRENT_TIMESTAMP
            WHERE entity_id = ? AND internal_id = ?
              AND source_system_id = ? AND source_external_id = ?
              AND target_system_id = ? AND source_present = 0
          `).run(
            effect.entityId,
            effect.internalId,
            effect.sourceSystemId,
            effect.sourceExternalId,
            effect.targetSystemId,
          ).changes,
          expectedRows: 1,
        }),
      }),
    },
    syncTarMaterialization: persistence.tarStorage.syncTarMaterialization,
  };
}


interface SqliteOccurrenceStorageRow extends SqliteRow {
  readonly id: string;
  readonly process_name: string;
  readonly scheduled_occurrence_at: string;
  readonly trigger_id: string;
  readonly phase: string;
  readonly attempts: number;
  readonly lease_owner: string | null;
  readonly lease_expires_at: string | null;
  readonly completed_at: string | null;
  readonly error_message: string | null;
}

interface SqlitePollingStorageRow extends SqliteRow {
  readonly id: string;
  readonly status: string;
  readonly record_count: number;
  readonly completed_at: string | null;
  readonly error_message: string | null;
  readonly sync_run_id: string | null;
  readonly system_id: string;
  readonly entity_id: string;
}

interface SqliteReconciliationStorageRow extends SqliteRow {
  readonly status: string;
  readonly completed_at: string | null;
  readonly matched_count: number;
  readonly unmapped_count: number;
  readonly pending_manual_review_count: number;
  readonly policy_satisfied: number | null;
  readonly status_message: string | null;
}

const sqlitePollingStorage: SqliteNormalizer<
  SqlitePollingStorageRow,
  SyncPollingStorageSnapshot
> = (row) => {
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
};

export function sqlitePollingEvidence(
  persistence: Pick<SqliteSyncPersistenceStorage, 'prepare'>,
  pollingRunId: string,
): readonly SyncPollingEvidenceStorageSnapshot[] {
  return persistence.prepare(`
    SELECT
      id, system_id, entity_id, external_id, sync_run_id, polling_run_id
    FROM sync_logs
    WHERE polling_run_id = ?
  `).all(pollingRunId).map((row) => {
    const evidence = row as {
      id: string;
      system_id: string;
      entity_id: string;
      external_id: string;
      sync_run_id: string;
      polling_run_id: string;
    };
    return {
      id: evidence.id,
      systemId: evidence.system_id,
      entityId: evidence.entity_id,
      externalId: evidence.external_id,
      syncRunId: evidence.sync_run_id,
      pollingRunId: evidence.polling_run_id,
    };
  });
}

const sqliteReconciliationStorage: (
  reconciliationRunId: string,
  row: SqliteReconciliationStorageRow,
) => SyncReconciliationStorageSnapshot = (reconciliationRunId, row) => ({
  reconciliationRunId,
  status: row.status,
  completedAt: normalizeSyncStorageTimestamp(row.completed_at),
  matchedCount: normalizeSyncStorageNumber(row.matched_count),
  unmappedCount: normalizeSyncStorageNumber(row.unmapped_count),
  pendingManualReviewCount: normalizeSyncStorageNumber(
    row.pending_manual_review_count,
  ),
  policySatisfied: normalizeSyncStorageBoolean(row.policy_satisfied),
  statusMessage: row.status_message,
});


const sqliteOccurrenceStorage: SqliteNormalizer<
  SqliteOccurrenceStorageRow,
  SyncOccurrenceStorageSnapshot
> = (row) => {
  return {
    syncRunId: row.id,
    processName: row.process_name,
    scheduledOccurrenceAt: requireSqliteSyncTimestamp(
      row.scheduled_occurrence_at,
    ),
    triggerId: row.trigger_id,
    phase: row.phase,
    attempts: normalizeSyncStorageNumber(row.attempts),
    leaseOwner: row.lease_owner,
    leaseExpiresAt: normalizeSyncStorageTimestamp(row.lease_expires_at),
    completedAt: normalizeSyncStorageTimestamp(row.completed_at),
    errorMessage: row.error_message,
  };
};


function requireSqliteSyncTimestamp(value: unknown): string {
  const timestamp = normalizeSyncStorageTimestamp(value);
  if (timestamp === null) throw new Error('Expected a timestamp');
  return timestamp;
}

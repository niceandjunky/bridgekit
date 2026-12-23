// SPDX-License-Identifier: Apache-2.0
import type {
  DesireActionIdentity,
  DesireObservation,
  DesireObservationResult,
} from '../contracts/desire-generation.js';
import type {
  BeginSyncBootstrapInput,
  CompleteSyncProcessInput,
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
  SyncBootstrapOutcome,
  SyncBootstrapReport,
  SyncBootstrapReviewDecision,
} from '../contracts/sync-persistence.js';
import type {
  AppPersistence,
  PersistenceStatement,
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
  normalizeSyncBootstrapInspectionReview,
  normalizeSyncBootstrapProposalOutcome,
  normalizeSyncBootstrapProposalReview,
  normalizeSyncStorageBoolean,
  normalizeSyncStorageNumber,
  normalizeSyncStorageTimestamp,
  parseSyncStorageJsonObject,
  runSyncStorageOperation,
  syncStorageMutationOutcome,
  syncStorageSnapshot,
  type SyncBootstrapActivationEvidenceStorageSnapshot,
  type SyncBootstrapStorageRun,
  type SyncBootstrapInspectionStorageSnapshot,
  type SyncOccurrenceStorageSnapshot,
  type SyncPollingEvidenceStorageSnapshot,
  type SyncPollingStorageSnapshot,
  type SyncReconciliationStorageSnapshot,
  type SyncStorageCapabilities,
} from './sync-storage-capabilities.js';
import type {
  SqliteNormalizer,
  SqliteRow,
} from './sqlite-shared.js';
import { hasSqlitePersistenceOperations } from './sqlite-shared.js';

export interface SqliteSyncPersistenceStorage {
  prepare(sql: string): PersistenceStatement;
  exec(sql: string): unknown;
  readonly tarStorage: SqliteTarStorage;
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
    bootstrap: {
      inspect: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'inspect',
        },
        execute: () => {
          const run = (
            input.bootstrapRunId === undefined
              ? persistence.prepare(`
                  SELECT *
                  FROM sync_bootstrap_runs
                  WHERE process_name = ?
                  ORDER BY started_at DESC, rowid DESC
                  LIMIT 1
                `).get<SqliteBootstrapStorageRow>(input.processName)
              : persistence.prepare(`
                  SELECT *
                  FROM sync_bootstrap_runs
                  WHERE id = ?
                `).get<SqliteBootstrapStorageRow>(input.bootstrapRunId)
          );
          if (run === undefined) {
            return syncStorageSnapshot<SyncBootstrapInspectionStorageSnapshot>(
              undefined,
            );
          }
          const reviewCases = persistence.prepare(`
            SELECT id, bootstrap_run_id, system_id, external_id, reason,
                   outcome, state, candidate_ids, snapshot_status, proposal,
                   updated_at
            FROM sync_bootstrap_review_cases
            WHERE bootstrap_run_id = ?
            ORDER BY id
          `).all<SqliteBootstrapInspectionReviewRow>(run.id).map((reviewCase) =>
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
          ) as SyncBootstrapInspectionStorageSnapshot['reviewCases'];
          const schedule = persistence.prepare(`
            SELECT enabled, next_due_at
            FROM sync_schedules
            WHERE process_name = ?
          `).get(input.processName) as
            | { enabled: number; next_due_at: string }
            | undefined;
          const activation = persistence.prepare(`
            SELECT
              triggers.id,
              COUNT(actions.id) AS action_count,
              COALESCE(SUM(
                CASE WHEN actions.status = 'PENDING' THEN 1 ELSE 0 END
              ), 0) AS pending_count,
              COALESCE(SUM(
                CASE WHEN actions.status = 'PROCESSING' THEN 1 ELSE 0 END
              ), 0) AS processing_count,
              COALESCE(SUM(
                CASE WHEN actions.status = 'SUCCESS' THEN 1 ELSE 0 END
              ), 0) AS success_count,
              COALESCE(SUM(
                CASE WHEN actions.status = 'FAILED' THEN 1 ELSE 0 END
              ), 0) AS failed_count
            FROM triggers
            LEFT JOIN actions ON actions.transaction_id = triggers.id
            WHERE triggers.id = ?
            GROUP BY triggers.id
          `).get(run.id) as
            | {
                id: string;
                action_count: number;
                pending_count: number;
                processing_count: number;
                success_count: number;
                failed_count: number;
              }
            | undefined;
          return syncStorageSnapshot({
            run: {
              bootstrapRunId: run.id,
              processName: run.process_name,
              status: run.status,
              syncRunId: run.sync_run_id,
              startedAt: run.started_at,
              completedAt: run.completed_at,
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
                  nextDueAt: schedule.next_due_at,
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
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'load',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT id, process_name, status, started_at, completed_at,
              error_message
            FROM sync_bootstrap_runs
            WHERE id = ?
          `).get<{
            id: string;
            process_name: string;
            status: string;
            started_at: string;
            completed_at: string | null;
            error_message: string | null;
          }>(bootstrapRunId);
          return syncStorageSnapshot(row === undefined ? undefined : {
            bootstrapRunId: row.id,
            processName: row.process_name,
            status: row.status,
            startedAt: requireSqliteSyncTimestamp(row.started_at),
            completedAt: normalizeSyncStorageTimestamp(row.completed_at),
            errorMessage: row.error_message,
          });
        },
      }),
      loadLatest: ({ processName }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadLatest',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT *
            FROM sync_bootstrap_runs
            WHERE process_name = ?
            ORDER BY started_at DESC, rowid DESC
            LIMIT 1
          `).get(processName) as SqliteBootstrapStorageRow | undefined;
          return syncStorageSnapshot(
            row === undefined ? undefined : sqliteBootstrapStorageRun(row),
          );
        },
      }),
      loadLatestForUpdate: ({ processName }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadLatestForUpdate',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT *
            FROM sync_bootstrap_runs
            WHERE process_name = ?
            ORDER BY started_at DESC, rowid DESC
            LIMIT 1
          `).get(processName) as SqliteBootstrapStorageRow | undefined;
          return syncStorageSnapshot(
            row === undefined ? undefined : sqliteBootstrapStorageRun(row),
          );
        },
      }),
      loadForUpdate: ({ bootstrapRunId }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadForUpdate',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT *
            FROM sync_bootstrap_runs
            WHERE id = ?
          `).get(bootstrapRunId) as SqliteBootstrapStorageRow | undefined;
          return syncStorageSnapshot(
            row === undefined ? undefined : sqliteBootstrapStorageRun(row),
          );
        },
      }),
      loadSnapshots: ({ bootstrapRunId }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadSnapshots',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT source_polling_run_id, target_polling_run_id
            FROM sync_bootstrap_runs
            WHERE id = ?
              AND source_polling_run_id IS NOT NULL
              AND target_polling_run_id IS NOT NULL
          `).get(bootstrapRunId) as
            | {
                source_polling_run_id: string;
                target_polling_run_id: string;
              }
            | undefined;
          return syncStorageSnapshot(row === undefined ? undefined : {
            sourcePollingRunId: row.source_polling_run_id,
            targetPollingRunId: row.target_polling_run_id,
          });
        },
      }),
      loadRequirement: ({ processName }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadRequirement',
        },
        execute: () => {
          const latest = persistence.prepare(`
            SELECT status
            FROM sync_bootstrap_runs
            WHERE process_name = ?
            ORDER BY started_at DESC, rowid DESC
            LIMIT 1
          `).get(processName) as
            | { status: SyncBootstrapStorageRun['status'] }
            | undefined;
          const schedule = persistence.prepare(`
            SELECT bootstrap_policy
            FROM sync_schedules
            WHERE process_name = ?
          `).get(processName) as
            | { bootstrap_policy: 'none' | 'required-once' }
            | undefined;
          const successful = persistence.prepare(`
            SELECT 1
            FROM sync_bootstrap_runs
            WHERE process_name = ? AND status = 'SUCCESS'
            LIMIT 1
          `).get(processName);
          return {
            policy: schedule?.bootstrap_policy,
            latestStatus: latest?.status,
            hasSuccessfulRun: successful !== undefined,
          };
        },
      }),
      beginPolling: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'beginPolling',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            INSERT INTO sync_bootstrap_runs (
              id, process_name, source_system_id, target_system_id,
              entity_id, sync_run_id, status, schedule_was_enabled
            ) VALUES (?, ?, ?, ?, ?, ?, 'BOOTSTRAPPING', ?)
            ON CONFLICT(id) DO UPDATE SET
              process_name = excluded.process_name,
              source_system_id = excluded.source_system_id,
              target_system_id = excluded.target_system_id,
              entity_id = excluded.entity_id,
              sync_run_id = excluded.sync_run_id,
              schedule_was_enabled = COALESCE(
                sync_bootstrap_runs.schedule_was_enabled,
                excluded.schedule_was_enabled
              ),
              status = 'BOOTSTRAPPING',
              report = NULL,
              error_message = NULL,
              completed_at = NULL
          `).run(
            effect.bootstrapRunId,
            effect.processName,
            effect.sourceSystemId,
            effect.targetSystemId,
            effect.entityId,
            effect.syncRunId,
            effect.scheduleWasEnabled === null
              ? null
              : Number(effect.scheduleWasEnabled),
          ).changes,
          expectedRows: 1,
        }),
      }),
      admitForStart: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'admitForStart',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            INSERT INTO sync_bootstrap_runs (
              id, process_name, source_system_id, target_system_id,
              entity_id, sync_run_id, status, schedule_was_enabled
            ) VALUES (?, ?, ?, ?, ?, ?, 'AWAITING_START', ?)
          `).run(
            effect.bootstrapRunId,
            effect.processName,
            effect.sourceSystemId,
            effect.targetSystemId,
            effect.entityId,
            effect.syncRunId,
            effect.scheduleWasEnabled === null
              ? null
              : Number(effect.scheduleWasEnabled),
          ).changes,
          expectedRows: 1,
        }),
      }),
      start: ({ bootstrapRunId }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'start',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_runs
            SET status = 'BOOTSTRAPPING'
            WHERE id = ? AND status = 'AWAITING_START'
          `).run(bootstrapRunId).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      loadProposalEvidence: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadProposalEvidence',
        },
        execute: () => {
          const outcomes = persistence.prepare(`
            SELECT system_id, external_id, outcome, reason, candidate_ids,
                   evidence, proposal
            FROM sync_bootstrap_outcomes
            WHERE bootstrap_run_id = ?
          `).all<SqliteBootstrapProposalOutcomeRow>(
            input.bootstrapRunId,
          ).map((outcome) =>
            normalizeSyncBootstrapProposalOutcome({
              identity: {
                systemId: outcome.system_id,
                externalId: outcome.external_id,
              },
              outcome: outcome.outcome as SyncBootstrapOutcome,
              reason: outcome.reason,
              candidateRecordIds: outcome.candidate_ids,
              evidence: outcome.evidence,
              proposal: outcome.proposal,
            })
          );
          const reviewCases = persistence.prepare(`
            SELECT id, system_id, external_id, outcome, reason,
                   candidate_ids, evidence, proposal, state, decision,
                   decision_reason, reviewer, decided_at,
                   approved_source_polling_run_id,
                   approved_target_polling_run_id, approval_valid
            FROM sync_bootstrap_review_cases
            WHERE bootstrap_run_id = ?
              AND snapshot_status = 'CURRENT'
              ${input.requiredForActivationOnly
                ? "AND required_for_activation = 1"
                : ''}
          `).all<SqliteBootstrapProposalReviewRow>(
            input.bootstrapRunId,
          ).map((reviewCase) =>
            normalizeSyncBootstrapProposalReview({
              reviewCaseId: reviewCase.id,
              identity: {
                systemId: reviewCase.system_id,
                externalId: reviewCase.external_id,
              },
              outcome: reviewCase.outcome as SyncBootstrapOutcome | null,
              reason: reviewCase.reason,
              candidateRecordIds: reviewCase.candidate_ids,
              evidence: reviewCase.evidence,
              proposal: reviewCase.proposal,
              state: reviewCase.state as 'OPEN' | 'RESOLVED',
              decision: reviewCase.decision as
                SyncBootstrapReviewDecision | null,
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
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'persistOutcomeProposal',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_outcomes
            SET proposal = ?
            WHERE bootstrap_run_id = ?
              AND system_id = ?
              AND external_id = ?
          `).run(
            JSON.stringify(effect.proposal),
            effect.bootstrapRunId,
            effect.identity.systemId,
            effect.identity.externalId,
          ).changes,
          expectedRows: 1,
        }),
      }),
      persistReviewDecision: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'persistReviewDecision',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_review_cases
            SET state = ?,
                decision = ?,
                decision_reason = ?,
                reviewer = ?,
                decided_at = ?,
                approved_source_polling_run_id = ?,
                approved_target_polling_run_id = ?,
                approval_valid = ?,
                proposal = ?,
                updated_at = ?
            WHERE id = ?
          `).run(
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
          ).changes,
          expectedRows: 1,
        }),
      }),
      classifyTargetOnly: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'classifyTargetOnly',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_review_cases
            SET state = ?,
                decision = ?,
                decision_reason = ?,
                reviewer = ?,
                decided_at = ?,
                approved_source_polling_run_id = ?,
                approved_target_polling_run_id = ?,
                approval_valid = ?,
                proposal = ?,
                updated_at = ?
            WHERE id = ?
          `).run(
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
          ).changes,
          expectedRows: 1,
        }),
      }),
      insertAcceptedReviewCase: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'insertAcceptedReviewCase',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            INSERT INTO sync_bootstrap_review_cases (
              id, bootstrap_run_id, system_id, external_id, reason,
              candidate_ids, evidence, proposal, outcome, state,
              required_for_activation, snapshot_status, decision,
              decision_reason, reviewer, decided_at,
              approved_source_polling_run_id,
              approved_target_polling_run_id, approval_valid, updated_at
            ) VALUES (
              ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RESOLVED', ?, 'CURRENT',
              ?, ?, ?, ?, ?, ?, 1, ?
            )
          `).run(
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
          ).changes,
          expectedRows: 1,
        }),
      }),
      updateAcceptedReviewCase: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'updateAcceptedReviewCase',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_review_cases
            SET state = 'RESOLVED',
                decision = ?,
                decision_reason = ?,
                reviewer = ?,
                decided_at = ?,
                approved_source_polling_run_id = ?,
                approved_target_polling_run_id = ?,
                approval_valid = 1,
                proposal = ?,
                updated_at = ?
            WHERE id = ?
          `).run(
            effect.decision,
            effect.decisionReason,
            effect.reviewer,
            effect.decidedAt,
            effect.sourcePollingRunId,
            effect.targetPollingRunId,
            JSON.stringify(effect.proposal),
            effect.decidedAt,
            effect.reviewCaseId,
          ).changes,
          expectedRows: 1,
        }),
      }),
      loadRefreshEvidence: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadRefreshEvidence',
        },
        execute: () => {
          const priorReviews = persistence.prepare(`
            SELECT system_id, external_id, evidence, proposal, decision,
                   decision_reason, reviewer, decided_at,
                   approved_source_polling_run_id,
                   approved_target_polling_run_id, approval_valid
            FROM sync_bootstrap_review_cases
            WHERE bootstrap_run_id = ?
          `).all<SqliteBootstrapRetentionReviewRow>(
            input.bootstrapRunId,
          ).map((review) => ({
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
            decision: review.decision as SyncBootstrapReviewDecision | null,
            decisionReason: review.decision_reason,
            reviewer: review.reviewer,
            decidedAt: review.decided_at,
            sourcePollingRunId: review.approved_source_polling_run_id,
            targetPollingRunId: review.approved_target_polling_run_id,
            approvalValid: normalizeSyncStorageBoolean(
              review.approval_valid,
            ),
          }));
          const logs = persistence.prepare(`
            SELECT id, system_id, external_id, identity_projection,
                   transfer_projection, polling_run_id
            FROM sync_logs
            WHERE polling_run_id IN (?, ?)
          `).all<SqliteBootstrapEvidenceLogRow>(
            input.sourcePollingRunId,
            input.targetPollingRunId,
          ).map((log) => ({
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
            dialect: 'sqlite',
            capability: 'bootstrap',
            name: 'loadActivationReviewState',
          },
          execute: () =>
            persistence.prepare(`
              SELECT outcome, state, snapshot_status, decision, approval_valid,
                     approved_source_polling_run_id,
                     approved_target_polling_run_id
              FROM sync_bootstrap_review_cases
              WHERE bootstrap_run_id = ?
                AND required_for_activation = 1
            `).all<SqliteBootstrapActivationReviewRow>(
              bootstrapRunId,
            ).map((reviewCase) => ({
              outcome: reviewCase.outcome as SyncBootstrapOutcome | null,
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
            dialect: 'sqlite',
            capability: 'bootstrap',
            name: 'loadActivationEvidence',
          },
          execute: () => {
            const run = persistence.prepare(`
              SELECT source_system_id, target_system_id, entity_id,
                     source_polling_run_id, target_polling_run_id
              FROM sync_bootstrap_runs
              WHERE id = ?
                AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
            `).get<SqliteBootstrapActivationRunRow>(bootstrapRunId);
            if (run === undefined) {
              return syncStorageSnapshot<
                SyncBootstrapActivationEvidenceStorageSnapshot
              >(undefined);
            }
            const sourcePolling = persistence.prepare(`
              SELECT record_count
              FROM polling_runs
              WHERE id = ? AND status = 'SUCCESS'
            `).get(run.source_polling_run_id) as
              | { record_count: number }
              | undefined;
            const targetPolling = persistence.prepare(`
              SELECT record_count
              FROM polling_runs
              WHERE id = ? AND status = 'SUCCESS'
            `).get(run.target_polling_run_id) as
              | { record_count: number }
              | undefined;
            const sourceRecords = sourcePolling === undefined
              ? []
              : persistence.prepare(`
                  SELECT external_id, payload, transfer_projection
                  FROM sync_logs
                  WHERE polling_run_id = ?
                    AND system_id = ? AND entity_id = ?
                `).all<SqliteBootstrapSourceRecordRow>(
                  run.source_polling_run_id,
                  run.source_system_id,
                  run.entity_id,
                ).map((record) => ({
                  externalId: record.external_id,
                  payload: parseSyncStorageJsonObject(
                    record.payload,
                    `Bootstrap activation source ` +
                      `${record.external_id} payload`,
                  ),
                  transferProjection: parseSyncStorageJsonObject(
                    record.transfer_projection,
                    `Bootstrap activation source ${record.external_id} ` +
                      'desired projection',
                  ),
                }));
            const targetRecords = targetPolling === undefined
              ? []
              : persistence.prepare(`
                  SELECT external_id, transfer_projection
                  FROM sync_logs
                  WHERE polling_run_id = ?
                    AND system_id = ? AND entity_id = ?
                `).all<SqliteBootstrapTargetRecordRow>(
                  run.target_polling_run_id,
                  run.target_system_id,
                  run.entity_id,
                ).map((record) => ({
                  externalId: record.external_id,
                  transferProjection: parseSyncStorageJsonObject(
                    record.transfer_projection,
                    `Bootstrap activation target ${record.external_id} ` +
                      'delivered projection',
                  ),
                }));
            const outcomes = persistence.prepare(`
              SELECT system_id, external_id, outcome, proposal
              FROM sync_bootstrap_outcomes
              WHERE bootstrap_run_id = ?
            `).all<SqliteBootstrapActivationOutcomeRow>(
              bootstrapRunId,
            ).map((outcome) => ({
              identity: {
                systemId: outcome.system_id,
                externalId: outcome.external_id,
              },
              outcome: outcome.outcome as SyncBootstrapOutcome,
              proposal: parseSyncStorageJsonObject(
                outcome.proposal,
                `Bootstrap activation outcome ${outcome.system_id}:` +
                  `${outcome.external_id} proposal`,
              ),
            }));
            return syncStorageSnapshot({
              sourceSystemId: run.source_system_id,
              targetSystemId: run.target_system_id,
              entityId: run.entity_id,
              sourcePollingRunId: run.source_polling_run_id,
              targetPollingRunId: run.target_polling_run_id,
              sourceRecordCount: sourcePolling === undefined
                ? null
                : normalizeSyncStorageNumber(sourcePolling.record_count),
              targetRecordCount: targetPolling === undefined
                ? null
                : normalizeSyncStorageNumber(targetPolling.record_count),
              sourceRecords,
              targetRecords,
              outcomes,
            });
          },
        }),
      completeActivation: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'completeActivation',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_runs
            SET status = 'SUCCESS',
                activated_by = ?,
                activation_reason = ?,
                activated_source_polling_run_id = source_polling_run_id,
                activated_target_polling_run_id = target_polling_run_id,
                maximum_snapshot_age_ms = ?,
                activated_at = ?,
                completed_at = ?
            WHERE id = ?
              AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
          `).run(
            effect.reviewer,
            effect.reason,
            effect.maximumSnapshotAgeMs,
            effect.activatedAt,
            effect.activatedAt,
            effect.bootstrapRunId,
          ).changes,
          expectedRows: 1,
          zero: 'NO_CHANGE',
        }),
      }),
      updateDeliveryStatus: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'updateDeliveryStatus',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (
            effect.clearError
              ? persistence.prepare(`
                  UPDATE sync_bootstrap_runs
                  SET delivery_status = ?, delivery_error = NULL
                  WHERE id = ?
                `).run(effect.status, effect.bootstrapRunId)
              : effect.deliveryError !== undefined
                ? persistence.prepare(`
                    UPDATE sync_bootstrap_runs
                    SET delivery_status = ?, delivery_error = ?
                    WHERE id = ?
                  `).run(
                    effect.status,
                    effect.deliveryError,
                    effect.bootstrapRunId,
                  )
                : persistence.prepare(`
                    UPDATE sync_bootstrap_runs
                    SET delivery_status = ?
                    WHERE id = ?
                  `).run(effect.status, effect.bootstrapRunId)
          ).changes,
          expectedRows: 1,
        }),
      }),
      persistRefresh: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'persistRefresh',
        },
        execute: (operation) => {
          const updated = persistence.prepare(`
            UPDATE sync_bootstrap_runs
            SET source_polling_run_id = ?,
                target_polling_run_id = ?,
                status = ?,
                report = ?,
                completed_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `).run(
            effect.sourcePollingRunId,
            effect.targetPollingRunId,
            effect.status,
            JSON.stringify(effect.report),
            effect.bootstrapRunId,
          );
          syncStorageMutationOutcome({
            operation,
            affectedRows: updated.changes,
            expectedRows: 1,
          });
          persistence.prepare(`
            DELETE FROM sync_bootstrap_outcomes
            WHERE bootstrap_run_id = ?
          `).run(effect.bootstrapRunId);
          persistence.prepare(`
            UPDATE sync_bootstrap_review_cases
            SET required_for_activation = 0,
                snapshot_status = 'STALE',
                updated_at = CURRENT_TIMESTAMP
            WHERE bootstrap_run_id = ?
          `).run(effect.bootstrapRunId);
          const insertOutcome = persistence.prepare(`
            INSERT INTO sync_bootstrap_outcomes (
              bootstrap_run_id, system_id, external_id, outcome,
              reason, candidate_ids, evidence, proposal
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const outcome of effect.outcomes) {
            insertOutcome.run(
              effect.bootstrapRunId,
              outcome.identity.systemId,
              outcome.identity.externalId,
              outcome.outcome,
              outcome.reason,
              JSON.stringify(outcome.candidateRecordIds),
              JSON.stringify(outcome.evidence),
              JSON.stringify(outcome.proposal),
            );
          }
          const insertReviewCase = persistence.prepare(`
            INSERT INTO sync_bootstrap_review_cases (
              id, bootstrap_run_id, system_id, external_id,
              reason, candidate_ids, evidence, proposal, outcome,
              required_for_activation, snapshot_status, state, decision,
              decision_reason, reviewer, decided_at,
              approved_source_polling_run_id,
              approved_target_polling_run_id, approval_valid, updated_at
            ) VALUES (
              ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CURRENT', ?, ?, ?, ?, ?, ?, ?,
              ?, CURRENT_TIMESTAMP
            )
            ON CONFLICT(bootstrap_run_id, system_id, external_id) DO UPDATE SET
              reason = excluded.reason,
              candidate_ids = excluded.candidate_ids,
              evidence = excluded.evidence,
              proposal = excluded.proposal,
              outcome = excluded.outcome,
              required_for_activation = excluded.required_for_activation,
              snapshot_status = 'CURRENT',
              state = excluded.state,
              decision = excluded.decision,
              decision_reason = excluded.decision_reason,
              reviewer = excluded.reviewer,
              decided_at = excluded.decided_at,
              approved_source_polling_run_id =
                excluded.approved_source_polling_run_id,
              approved_target_polling_run_id =
                excluded.approved_target_polling_run_id,
              approval_valid = excluded.approval_valid,
              updated_at = CURRENT_TIMESTAMP
          `);
          for (const reviewCase of effect.reviewCases) {
            insertReviewCase.run(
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
            );
          }
          return { kind: 'APPLIED' as const, affectedRows: 1 };
        },
      }),
      setPhase: ({ bootstrapRunId, phase }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'setPhase',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_runs
            SET status = ?
            WHERE id = ?
              AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
          `).run(phase, bootstrapRunId).changes,
          expectedRows: 1,
        }),
      }),
      fail: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'fail',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_runs
            SET status = 'FAILED', error_message = ?,
              completed_at = CURRENT_TIMESTAMP
            WHERE id = ? AND status IN (
              'BOOTSTRAPPING', 'AWAITING_REVIEW', 'AWAITING_ACTIVATION'
            )
          `).run(effect.errorMessage, effect.bootstrapRunId).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
    },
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

interface SqliteBootstrapInspectionReviewRow extends SqliteRow {
  readonly id: string;
  readonly bootstrap_run_id: string;
  readonly system_id: string;
  readonly external_id: string;
  readonly reason: string;
  readonly outcome: string | null;
  readonly state: 'OPEN' | 'RESOLVED';
  readonly candidate_ids: unknown;
  readonly snapshot_status: 'CURRENT' | 'STALE';
  readonly proposal: unknown;
  readonly updated_at: unknown;
}

interface SqliteBootstrapProposalOutcomeRow extends SqliteRow {
  readonly system_id: string;
  readonly external_id: string;
  readonly outcome: SyncBootstrapOutcome;
  readonly reason: string;
  readonly candidate_ids: unknown;
  readonly evidence: unknown;
  readonly proposal: unknown;
}

interface SqliteBootstrapProposalReviewRow extends SqliteRow {
  readonly id: string;
  readonly system_id: string;
  readonly external_id: string;
  readonly outcome: SyncBootstrapOutcome | null;
  readonly reason: string;
  readonly candidate_ids: unknown;
  readonly evidence: unknown;
  readonly proposal: unknown;
  readonly state: 'OPEN' | 'RESOLVED';
  readonly decision: SyncBootstrapReviewDecision | null;
  readonly decision_reason: string | null;
  readonly reviewer: string | null;
  readonly decided_at: string | null;
  readonly approved_source_polling_run_id: string | null;
  readonly approved_target_polling_run_id: string | null;
  readonly approval_valid: unknown;
}

interface SqliteBootstrapRetentionReviewRow extends SqliteRow {
  readonly system_id: string;
  readonly external_id: string;
  readonly evidence: unknown;
  readonly proposal: unknown;
  readonly decision: SyncBootstrapReviewDecision | null;
  readonly decision_reason: string | null;
  readonly reviewer: string | null;
  readonly decided_at: string | null;
  readonly approved_source_polling_run_id: string | null;
  readonly approved_target_polling_run_id: string | null;
  readonly approval_valid: unknown;
}

interface SqliteBootstrapEvidenceLogRow extends SqliteRow {
  readonly id: string;
  readonly system_id: string;
  readonly external_id: string;
  readonly identity_projection: unknown;
  readonly transfer_projection: unknown;
  readonly polling_run_id: string;
}

interface SqliteBootstrapActivationReviewRow extends SqliteRow {
  readonly outcome: SyncBootstrapOutcome | null;
  readonly state: 'OPEN' | 'RESOLVED';
  readonly snapshot_status: 'CURRENT' | 'STALE';
  readonly decision: SyncBootstrapReviewDecision | null;
  readonly approval_valid: unknown;
  readonly approved_source_polling_run_id: string | null;
  readonly approved_target_polling_run_id: string | null;
}

interface SqliteBootstrapActivationRunRow extends SqliteRow {
  readonly source_system_id: string;
  readonly target_system_id: string;
  readonly entity_id: string;
  readonly source_polling_run_id: string;
  readonly target_polling_run_id: string;
}

interface SqliteBootstrapSourceRecordRow extends SqliteRow {
  readonly external_id: string;
  readonly payload: unknown;
  readonly transfer_projection: unknown;
}

interface SqliteBootstrapTargetRecordRow extends SqliteRow {
  readonly external_id: string;
  readonly transfer_projection: unknown;
}

interface SqliteBootstrapActivationOutcomeRow extends SqliteRow {
  readonly system_id: string;
  readonly external_id: string;
  readonly outcome: SyncBootstrapOutcome;
  readonly proposal: unknown;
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

interface SqliteBootstrapStorageRow {
  readonly id: string;
  readonly process_name: string;
  readonly status: SyncBootstrapStorageRun['status'];
  readonly sync_run_id: string;
  readonly started_at: string;
  readonly completed_at: string | null;
  readonly error_message: string | null;
  readonly source_system_id: string;
  readonly target_system_id: string | null;
  readonly entity_id: string | null;
  readonly source_polling_run_id: string | null;
  readonly target_polling_run_id: string | null;
  readonly schedule_was_enabled: number | null;
  readonly delivery_status: 'PENDING' | 'SUCCESS' | 'FAILED' | null;
  readonly report: string | null;
}

function sqliteBootstrapStorageRun(
  row: SqliteBootstrapStorageRow,
): SyncBootstrapStorageRun {
  return {
    bootstrapRunId: row.id,
    processName: row.process_name,
    status: row.status,
    syncRunId: row.sync_run_id,
    startedAt: row.started_at,
    completedAt: row.completed_at,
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

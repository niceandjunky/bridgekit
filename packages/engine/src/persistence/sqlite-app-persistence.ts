// SPDX-License-Identifier: Apache-2.0
/**
 * Database initialization and migrations for the authoritative APP Database.
 * 
 * This module manages SQLite schema creation and upgrades,
 * following ADR-0002 requirements:
 * - triggers table: stores authoritative Trigger objects
 * - dedup_cache table: stores recently seen event IDs for deduplication
 * 
 * All migrations are idempotent; they can be run multiple times
 * without data loss or errors.
 */

import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { z } from 'zod';
import { migrateActionsStatus } from './migrations/006_add_actions_status.js';
import { migrateActionsUpdatedAt } from './migrations/007_add_actions_updated_at.js';
import { migratePluggableArchitectureTables } from './migrations/008_add_pluggable_architecture_tables.js';
import { enforceMappedIdentityUniqueness } from './migrations/009_enforce_mapped_identity_uniqueness.js';
import { migrateCanonicalTarTables } from './migrations/010_canonical_tar_action_results.js';
import { addTriggerProcessingClaim } from './migrations/011_trigger_processing_claim.js';
import { removeShippingMetadata } from './migrations/012_remove_shipping_metadata.js';
import { separateProcessingAndDelivery } from './migrations/013_separate_processing_and_delivery.js';
import { migratePollAndSync } from './migrations/014_poll_and_sync.js';
import { migrateSyncSchedules } from './migrations/015_sync_schedules.js';
import { migrateSyncBootstrap } from './migrations/016_sync_bootstrap.js';
import { migrateSyncBootstrapReview } from './migrations/017_sync_bootstrap_review.js';
import { migrateSyncBootstrapDelivery } from './migrations/019_sync_bootstrap_delivery.js';
import { addActionDependencies } from './migrations/020_action_dependencies.js';
import { migrateSyncGenerations } from './migrations/021_sync_generations.js';
import {
  migrateSyncScheduleBootstrapPolicy,
} from './migrations/022_sync_schedule_bootstrap_policy.js';
import {
  migrateSyncScheduleRevision,
} from './migrations/023_sync_schedule_revision.js';
import {
  migrateSyncBootstrapAwaitingStart,
} from './migrations/024_sync_bootstrap_awaiting_start.js';
import {
  migrateTriggerTtlDeduplication,
} from './migrations/025_ttl_trigger_deduplication.js';
import {
  addActionRetryDeadlines,
} from './migrations/026_action_retry_deadlines.js';
import {
  completeRetryMetadataPersistence,
} from './migrations/027_retry_metadata_and_poll_pages.js';
import {
  compareSourceVersions,
  parseObservationMetadata,
  sourceVersionFromObservation,
  type DesireActionIdentity,
  type DesireObservation,
  type DesireObservationResult,
} from '../contracts/desire-generation.js';
import {
  bootstrapProposalRecordKey,
} from '../domain/sync-transitions.js';
import type {
  DatabaseConnectionPort,
} from '../domain/database-connection-port.js';
import type {
  BeginSyncBootstrapCommand,
  BeginSyncBootstrapInput,
  FailSyncBootstrapCommand,
  SyncBootstrapReport,
  PollingEntityRegistration,
  NormalizedPollingDiagnostic,
  PollingRecord,
  PollingSystemRegistration,
  PersistedSyncLog,
  ReconciliationDesiredProjection,
  ReconciliationMappingUpdate,
  PersistedSyncBootstrapRun,
  PersistedSyncBootstrapSnapshots,
  CompleteSyncProcessInput,
  CompleteSyncBootstrapCommand,
  RecordSyncProcessInput,
  SyncBootstrapOutcome,
  SyncBootstrapReviewDecision,
  InspectSyncBootstrapInput,
  SyncPersistenceBootstrapInspection,
  SyncPersistenceBootstrapRefreshInspection,
  SyncBootstrapOperatorPersistenceResult,
  ResolvedSyncBootstrapOperatorCommand,
  SyncPersistenceCommand,
  SyncPersistenceContributionRegistration,
  SyncPersistenceContributionContext,
  SyncPersistenceContributionOutcome,
  SyncPersistenceContributionEffect,
  SyncPersistenceContributions,
  SyncPersistenceModule,
  SyncRunInspection,
  RefreshSyncBootstrapCommand,
  SyncPersistenceLifecycleCommand,
  SyncPersistenceOccurrenceResult,
  SyncPersistenceDesireObservationResult,
  SyncPersistencePollingResult,
  SyncPersistenceAbsentProjectionsResult,
  SyncPersistenceFinalizedAbsenceResult,
  SyncPersistenceContributionCommandResult,
  MarkDesiredProjectionsAbsentCommand,
  FinalizeDesiredAbsenceCommand,
  RecordDesireObservationCommand,
  ImmediateSyncBootstrapCommand,
  AcquirePollingInput,
  ApplySyncContributionCommand,
  SyncPersistenceContributionKind,
  ReconciliationContributionEvidence,
  SyncProcessContributionEvidence,
  CompleteSyncTriggerProcessingInput,
  CompleteSyncRunInput,
  RequestManualSyncRunInput,
  ManualSyncRunRequest,
  InspectSyncScheduleInput,
  SyncScheduleInspection,
  EnableSyncScheduleInput,
  FailSyncRunInput,
  DisableSyncScheduleInput,
  ClaimSyncScheduleInput,
  LockSyncRunInput,
  RegisterSyncScheduleInput,
  RenewSyncRunLeaseInput,
  RetrySyncRunInput,
  UpdateSyncScheduleRecurrenceInput,
} from '../contracts/sync-persistence.js';
import {
  isSyncPersistenceContributionRegistration,
  SyncPersistenceCommandError,
  SyncPersistenceOperationError,
  SyncBootstrapInspectionError,
  updateSyncScheduleRecurrenceInputSchema,
} from '../contracts/sync-persistence.js';
import type { ContractRegistry } from '../contracts/host-contribution.js';
import {
  emptyAsyncEntityPersistenceContribution,
  EntityPersistenceRegistry,
  runAsyncEntityPersistenceMigrations,
  type AsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import type {
  AsyncEntityPersistenceDatabase,
  AsyncEntityPersistenceSession,
} from './contracts/entity-persistence.js';
import { SqliteTarRepository } from './sqlite-tar-repository.js';
import type {
  SyncRunClaim,
  SyncScheduleDefinition,
  SyncScheduleRegistration,
} from '../contracts/sync-schedule.js';
import {
  syncScheduleDefinitionSchema,
} from '../contracts/sync-schedule.js';
import {
  claimSyncSchedule,
  nextOccurrence,
  type SyncScheduleClaimAdapter,
} from '../domain/sync-transitions.js';
import type {
  AppPersistence,
  AppPersistenceOptions,
  AsyncAppPersistence,
  AsyncAppPersistenceSession,
  AsyncAppPersistenceTransaction,
  AsyncPersistenceModule,
  CompleteSyncClaimCommand,
  OpenedSyncPersistence,
  PersistenceStatement,
  SetSyncProcessPhaseCommand,
  SyncObservability,
  SyncPersistenceContributionsProvider,
  TarPersistence,
} from './app-persistence-contract.js';
import {
  completeProcessedTrigger,
  createEngineTarPersistenceEffects,
  materializeSyncBootstrapActivationTar,
  registerAsyncEngineTar,
  registerSyncEngineTar,
} from './engine-tar.js';
import type {
  AsyncEngineTar,
  EngineTarStorage,
} from './engine-tar.js';
import {
  getAsyncEngineIdentityState,
  getSyncEngineIdentityState,
  registerAsyncEngineIdentityState,
  registerSyncEngineIdentityState,
  selectEngineSupersededMappingIds,
} from './engine-identity-state.js';
import type {
  AsyncEngineIdentityPersistenceEffects,
  AsyncEngineMappingPersistenceEffects,
  EngineCanonicalIdentityCandidate,
  EngineDesiredProjectionState,
  EngineMappingState,
  EngineMappedTargetCandidate,
  EngineTargetMappingCandidate,
  LoadMappedTargetStateInput,
  PersistDeliveredProjectionInput,
  PersistDesiredProjectionInput,
  ResolveCanonicalIdentityInput,
  ResolveTargetMappingInput,
  SyncEngineMappingPersistenceEffects,
} from './engine-identity-state.js';
import {
  assertEngineReconciliationContributionEvidence,
  assertEngineSyncOccurrenceTransition,
  assertEngineSyncRunLease,
  assertEngineSyncProcessContributionEvidence,
  planEngineSyncOccurrenceFinalization,
} from './engine-sync-occurrence-transition.js';
import {
  createAsyncEngineSyncLifecyclePersistenceEffects,
  createSyncEngineSyncLifecyclePersistenceEffects,
  registerAsyncEngineSyncLifecycle,
  registerSyncEngineSyncLifecycle,
} from './engine-sync-lifecycle.js';
import {
  acquireEnginePolling,
  assertEnginePersistedPollingEvidence,
  type EnginePollingEvidenceRecord,
} from './engine-sync-polling-transition.js';
import {
  getSelectedSyncStorageCapabilities,
  registerSelectedSyncStorageCapabilities,
  normalizeSyncStorageBoolean,
  normalizeSyncStorageNumber,
  normalizeSyncStorageTimestamp,
  normalizeSyncBootstrapInspectionReview,
  normalizeSyncBootstrapProposalOutcome,
  normalizeSyncBootstrapProposalReview,
  parseSyncStorageJsonObject,
  runSyncStorageOperation,
  SyncStorageOperationError,
  syncStorageMutationOutcome,
  syncStorageSnapshot,
  type SyncStorageCapabilities,
  type SyncStorageMaybePromise,
  type SyncStorageSnapshot,
  type SyncBootstrapStorageRun,
  type SyncOccurrenceStorageSnapshot,
  type SyncScheduleStorageSnapshot,
  type SyncBootstrapInspectionStorageSnapshot,
  type SyncBootstrapEvidenceLogStorageSnapshot,
  type PersistSyncBootstrapRefreshOutcomeEffect,
  type PersistSyncBootstrapRefreshReviewCaseEffect,
  type SyncPollingEvidenceStorageSnapshot,
  type SyncPollingStorageSnapshot,
  type SyncReconciliationStorageSnapshot,
  type SyncTarMaterializationStorageSnapshot,
} from './sync-storage-capabilities.js';
import {
  engineSyncReconciliationPollingEvidenceRevision,
  executeEngineSyncReconciliationTransition,
  type EngineSyncReconciliationHandoffSnapshot,
} from './engine-sync-reconciliation-transition.js';
import {
  executeEngineSyncBootstrapActivationCommand,
  executeEngineSyncBootstrapActivationTransition,
  planEngineSyncBootstrapActivationEvidence,
} from './engine-sync-bootstrap-activation-transition.js';
import {
  assertEngineSyncBootstrapPhase,
  assertEngineSyncBootstrapReport,
  assertEngineSyncBootstrapRevision,
  bootstrapRefreshInspection,
  executeEngineSyncBootstrapPairingReviewTransition,
  executeEngineSyncBootstrapProposalAcceptanceTransition,
  executeEngineSyncBootstrapRefreshTransition,
  executeEngineSyncBootstrapStartTransition,
  executeEngineSyncBootstrapTargetClassificationTransition,
  planEngineSyncBootstrapReviewHandoff,
  resolveEngineSyncBootstrapReviewPhase,
  resolveEngineSyncBootstrapOperatorCommand,
} from './engine-sync-bootstrap-review-transition.js';
import {
  engineSyncScheduleRegistrationFromStorage,
  engineSyncBootstrapRequired,
  executeSyncEngineSyncManualRunAdmissionTransition,
  executeSyncEngineSyncScheduleBootstrapTransition,
  executeSyncEngineSyncScheduleIntentTransition,
  planEngineSyncOccurrenceIdentity,
  resolveEngineSyncBootstrapScheduleRestoration,
  type EngineSyncOccurrenceIdentity,
} from './engine-sync-schedule-transition.js';
import {
  getAsyncEngineRetention,
  getSyncEngineRetention,
  registerAsyncEngineRetention,
  registerSyncEngineRetention,
  type AsyncEngineRetentionPersistenceEffects,
  type SyncEngineRetentionPersistenceEffects,
} from './engine-retention.js';
import {
  normalizeTarRetentionCandidate,
  normalizeSyncRunRetentionCandidate,
  normalizeSyncSnapshotRetentionCandidate,
} from './sync-retention-candidates.js';

export type {
  ActionDefinition,
  AppPersistence,
  AppPersistenceOptions,
  AsyncAppPersistence,
  AsyncAppPersistenceSession,
  AsyncAppPersistenceSessionFactory,
  AsyncAppPersistenceTransaction,
  AsyncPersistenceModule,
  CompleteSyncClaimCommand,
  DeliveryAttemptRecord,
  OpenedSyncPersistence,
  OpenSyncPersistenceOptions,
  PendingAction,
  PendingTrigger,
  PersistenceRunResult,
  PersistenceStatement,
  SetSyncProcessPhaseCommand,
  StoredResult,
  SyncObservability,
  SyncPersistenceContributionsProvider,
  TarPersistence,
} from './app-persistence-contract.js';
export { TriggerLogError } from './app-persistence-contract.js';

export type SqliteDatabase = Database.Database;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function buildBootstrapEvidence(
  record: {
    systemId: string;
    externalId: string;
    candidateIds: string[];
  },
  logsByRecord: ReadonlyMap<string, SyncBootstrapEvidenceLogStorageSnapshot>,
): Record<string, unknown> {
  const ownLog = logsByRecord.get(
    `${record.systemId}:${record.externalId}`,
  );
  if (ownLog === undefined) {
    throw new Error(
      `Bootstrap Sync Log ${record.systemId}:${record.externalId} was not found`,
    );
  }
  const candidates = [...logsByRecord.values()]
    .filter((candidate) =>
      candidate.systemId !== record.systemId &&
      record.candidateIds.includes(candidate.externalId),
    )
    .map((candidate) => ({
      systemId: candidate.systemId,
      systemRecordId: candidate.externalId,
      syncLogId: candidate.id,
      pollingRunId: candidate.pollingRunId,
      normalized: candidate.identityProjection,
    }))
    .sort((left, right) =>
      left.systemRecordId.localeCompare(right.systemRecordId),
    );
  return {
    systemId: ownLog.systemId,
    systemRecordId: ownLog.externalId,
    syncLogId: ownLog.id,
    pollingRunId: ownLog.pollingRunId,
    normalized: ownLog.identityProjection,
    candidates,
  };
}

function buildBootstrapProposal(
  record: SyncBootstrapReport['records'][number],
  evidence: Record<string, unknown>,
  snapshotLogs: readonly SyncBootstrapEvidenceLogStorageSnapshot[],
  sourceSystemId: string,
  targetSystemId: string,
): Record<string, unknown> {
  if (record.outcome === 'UNMANAGED') {
    return {
      kind: 'CLASSIFY_TARGET',
      classification: 'UNMANAGED',
      systemRecordId: record.externalId,
      stale: true,
      staleLabel: 'LAST_OBSERVED_CANDIDATE_EVIDENCE',
    };
  }
  if (record.outcome === 'PLANNED_CREATE') {
    const sourceLog = snapshotLogs.find(
      ({ systemId, externalId }) =>
        systemId === sourceSystemId &&
        externalId === record.externalId,
    );
    return {
      kind: 'CREATE',
      sourceSystemRecordId: record.externalId,
      payload: sourceLog === undefined
        ? {}
        : sourceLog.transferProjection,
    };
  }
  const candidates = evidence.candidates as Array<{
    systemId: string;
    systemRecordId: string;
  }>;
  const targetCandidates = candidates
    .filter(({ systemId }) => systemId === targetSystemId)
    .map(({ systemRecordId }) => systemRecordId);
  const sourceCandidates = candidates
    .filter(({ systemId }) => systemId === sourceSystemId)
    .map(({ systemRecordId }) => systemRecordId);
  const isSourceRecord = record.systemId === sourceSystemId;
  const sourceSystemRecordId = isSourceRecord
    ? record.externalId
    : sourceCandidates[0];
  const candidateSystemRecordIds = isSourceRecord
    ? targetCandidates
    : sourceCandidates;
  const sourceLog = snapshotLogs.find(
    ({ systemId, externalId }) =>
      systemId === sourceSystemId &&
      externalId === sourceSystemRecordId,
  );
  return {
    kind: record.outcome === 'AUTO_MATCH'
      ? 'APPROVE_MAPPING'
      : 'REVIEW_MAPPING',
    sourceSystemRecordId,
    targetSystemRecordId: isSourceRecord
      ? targetCandidates[0]
      : record.externalId,
    candidateSystemRecordIds,
    mappingKey: 'System Record ID',
    payload: sourceLog === undefined
      ? {}
      : sourceLog.transferProjection,
  };
}

export interface DatabaseConnection
  extends AppPersistence, DatabaseConnectionPort {
  readonly syncContext: SyncPersistenceContributionContext;
  prepare(sql: string): PersistenceStatement;
  transaction<T>(operation: () => T): () => T;
  exec(sql: string): this;
  pragma(statement: string, options?: { simple?: boolean }): unknown;
}

type InternalSyncPersistenceLifecycleCommand =
  | SyncPersistenceLifecycleCommand
  | SetSyncProcessPhaseCommand
  | CompleteSyncClaimCommand;

type InternalSyncPersistenceCommand =
  | SyncPersistenceCommand
  | InternalSyncPersistenceLifecycleCommand;

export type ActionStatus = 'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED';

export interface ActionRecord {
  id: string;
  transaction_id: string;
  action_index: number;
  target_system: string | null;
  transformed_payload: unknown;
  status: ActionStatus;
  created_at: string;
  updated_at: string;
}

export interface PersistedSystemRecord {
  id: string;
  name: string;
  type: string;
  enabled: number;
  created_at: string;
}

export interface PersistedEntityRecord {
  id: string;
  name: string;
  zod_schema: unknown;
  created_at: string;
}

export type MappingState = EngineMappingState;

export interface MappingRecord {
  id: string;
  entity_id: string;
  system_id: string;
  internal_id: string;
  external_id: string;
  identifier: string | null;
  state: MappingState;
  created_at: string;
  updated_at: string;
}

export type ReconciliationState =
  | 'UNMAPPED'
  | 'PENDING_MANUAL_REVIEW'
  | 'MAPPED';

export interface SyncLogRecord {
  id: string;
  system_id: string;
  entity_id: string;
  external_id: string;
  identifier: string | null;
  payload: unknown;
  sync_run_id: string;
  reconciliation_state: ReconciliationState;
  reconciled_at: string | null;
  created_at: string;
}

export type PollingRunStatus = 'RUNNING' | 'SUCCESS' | 'PARTIAL' | 'FAILED';

export interface PollingRunRecord {
  id: string;
  system_id: string;
  entity_id: string | null;
  started_at: string;
  completed_at: string | null;
  record_count: number;
  error_message: string | null;
  status: PollingRunStatus;
}

export type ReconciliationRunStatus = 'RUNNING' | 'SUCCESS' | 'PARTIAL';

export interface ReconciliationRunRecord {
  id: string;
  source_system_id: string;
  target_system_id: string;
  entity_id: string;
  started_at: string;
  completed_at: string | null;
  matched_count: number;
  unmapped_count: number;
  pending_manual_review_count: number;
  status: ReconciliationRunStatus;
  policy_satisfied: number | null;
  status_message: string | null;
}

/**
 * Initialize the database with migrations.
 * 
 * @param dbPath - Path to the SQLite database file (defaults to .data/app.db)
 * @returns An open Database connection ready for queries
 */
export function initializeDatabase(
  dbPath?: string,
  contractRegistry?: ContractRegistry,
  entityPersistence: AsyncEntityPersistenceContribution =
    emptyAsyncEntityPersistenceContribution,
  syncContributions: SyncPersistenceContributionsProvider = {},
): DatabaseConnection {
  const finalPath = dbPath || path.join(__dirname, '../../../.data/app.db');
  
  // Create parent directory if it doesn't exist
  const dir = path.dirname(finalPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(finalPath);
  
  // Enable foreign keys and strict mode
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  
  try {
    runMigrations(
      db,
    );
  } catch (error) {
    db.close();
    throw error;
  }
  
  return new SqliteAppPersistence(
    db,
    entityPersistence,
    syncContributions,
  );
}

export function createSqliteRuntime(
  dbPath?: string,
  contractRegistry?: ContractRegistry,
  entityPersistence: AsyncEntityPersistenceContribution =
    emptyAsyncEntityPersistenceContribution,
  syncContributions: SyncPersistenceContributionsProvider = {},
): DatabaseConnectionPort {
  return initializeDatabase(
    dbPath,
    contractRegistry,
    entityPersistence,
    syncContributions,
  );
}

export function createAsyncAppPersistence(
  session: AsyncAppPersistenceSession,
  persistence: AppPersistence,
): AsyncAppPersistence {
  if (session.dialect !== persistence.driver) {
    throw new Error(
      `APP Database session dialect ${session.dialect} does not match ` +
        `persistence driver ${persistence.driver}`,
    );
  }
  return new SessionAppPersistence(session, persistence);
}

export function createSqliteAsyncAppPersistence(
  persistence: DatabaseConnection,
): AsyncAppPersistence {
  const asynchronous = createAsyncAppPersistence(
    new SqliteAsyncAppPersistenceSession(persistence),
    persistence,
  );
  return Object.assign(asynchronous, {
    prepare: persistence.prepare.bind(persistence),
    pragma: persistence.pragma.bind(persistence),
  });
}


export async function openSqliteAsyncAppPersistence(
  options: AppPersistenceOptions,
  contractRegistry?: ContractRegistry,
): Promise<AsyncAppPersistence & {
  readonly connection: DatabaseConnection;
}> {
  const entityPersistence =
    options.entityPersistence ?? emptyAsyncEntityPersistenceContribution;
  const runtime = createSqliteRuntime(
    options.connection,
    contractRegistry,
    entityPersistence,
    options.syncContributions,
  );
  if (!isDatabaseConnection(runtime)) {
    throw new Error(
      'SQLite runtime does not provide synchronous SQLite persistence',
    );
  }
  const persistence = runtime;
  const asynchronous = createSqliteAsyncAppPersistence(persistence);
  try {
    await asynchronous.migrate(entityPersistence, contractRegistry);
    return Object.assign(asynchronous, { connection: persistence });
  } catch (error) {
    await asynchronous.close();
    throw error;
  }
}
function inspectionErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function syncStorageFailureMessage(error: unknown): string {
  if (error instanceof SyncStorageOperationError) {
    return error.cause instanceof Error
      ? error.cause.message
      : String(error.cause ?? error);
  }
  return inspectionErrorMessage(error);
}

export function openReadOnlySqliteSyncPersistence(
  connection: string,
): OpenedSyncPersistence {
  let database: Database.Database;
  try {
    database = new Database(connection, {
      readonly: true,
      fileMustExist: true,
    });
  } catch (error) {
    throw new SyncBootstrapInspectionError(
      `Unable to open the APP Database at ${connection}: ` +
        inspectionErrorMessage(error),
    );
  }
  const persistence = new SqliteAppPersistence(database);
  return Object.assign(persistence.sync, {
    close: async () => persistence.close(),
  });
}

interface SyncPersistenceStorage {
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

function isSyncPersistenceContributionEffect(
  value: unknown,
): value is SyncPersistenceContributionEffect {
  if (typeof value !== 'object' || value === null) return false;
  switch ((value as { effect?: unknown }).effect) {
    case 'observeDesire':
    case 'markDesiredProjectionsAbsent':
    case 'upsertDesiredProjection':
    case 'upsertReconciliationMapping':
    case 'replaceReconciliationMapping':
    case 'archiveSupersededReconciliationMappings':
    case 'markSyncLogsState':
    case 'replaceMapping':
      return true;
    default:
      return false;
  }
}

function commandForSyncPersistenceContributionEffect(
  effect: SyncPersistenceContributionEffect,
): SyncPersistenceLifecycleCommand {
  switch (effect.effect) {
    case 'observeDesire':
      return { kind: 'RECORD_DESIRE_OBSERVATION', ...effect };
    case 'markDesiredProjectionsAbsent':
      return { kind: 'MARK_DESIRED_PROJECTIONS_ABSENT', ...effect };
    case 'upsertDesiredProjection':
      return { kind: 'UPSERT_DESIRED_PROJECTION', ...effect };
    case 'upsertReconciliationMapping':
      return { kind: 'UPSERT_RECONCILIATION_MAPPING', ...effect };
    case 'replaceReconciliationMapping':
      return { kind: 'REPLACE_RECONCILIATION_MAPPING', ...effect };
    case 'archiveSupersededReconciliationMappings':
      return {
        kind: 'ARCHIVE_SUPERSEDED_RECONCILIATION_MAPPINGS',
        ...effect,
      };
    case 'markSyncLogsState':
      return { kind: 'MARK_SYNC_LOGS_STATE', ...effect };
    case 'replaceMapping':
      return { kind: 'REPLACE_MAPPING', ...effect };
  }
}

function sqliteSyncStorageResult<Result>(
  value: Result | Promise<Result>,
): Result {
  if (value instanceof Promise) {
    throw new Error('Synchronous schedule storage returned a Promise');
  }
  return value;
}

class SqliteSyncPersistenceModule implements SyncPersistenceModule {
  readonly #database: Database.Database;
  readonly #persistence: DatabaseConnection & SyncPersistenceStorage;
  private readonly contributions: SyncPersistenceContributions;
  private readonly entitySession: SqliteAsyncAppPersistenceSession;
  private readonly domainContributions = new Map<
    string,
    SyncPersistenceContributionRegistration
  >();

  public constructor(
    database: Database.Database,
    persistence: DatabaseConnection & SyncPersistenceStorage,
    entityPersistence: AsyncEntityPersistenceContribution,
    contributionsProvider: SyncPersistenceContributionsProvider,
  ) {
    this.#database = database;
    this.#persistence = persistence;
    this.entitySession = new SqliteAsyncAppPersistenceSession(persistence);
    Object.assign(this.entitySession, {
      sync: asAsyncPersistenceModule(this),
    });
    const contributions = typeof contributionsProvider === 'function'
      ? contributionsProvider({
          sync: this,
          entities: new EntityPersistenceRegistry(entityPersistence).bind(
            this.entitySession,
          ),
        })
      : contributionsProvider;
    this.contributions = contributions;
    for (const contribution of contributions.contributions ?? []) {
      this.#registerContribution(contribution);
    }
  }

  public requestManualSyncRun(
    input: RequestManualSyncRunInput,
  ): ManualSyncRunRequest {
    return this.requestManualScheduleRun(
      input.processName,
      input.requestedAt,
    );
  }

  public registerSyncSchedule(
    input: RegisterSyncScheduleInput,
  ): SyncScheduleRegistration {
    return runSyncPersistenceOperation(
      'REGISTER_SYNC_SCHEDULE',
      () => {
        const { now, ...definition } = input;
        return this.registerSchedule(
          definition,
          now,
        );
      },
    );
  }

  public inspectSyncRun(syncRunId: string): SyncRunInspection | undefined {
    return runSyncPersistenceOperation('INSPECT_SYNC_RUN', () => {
      const loaded = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).syncOccurrence.load({ syncRunId });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      return loaded.kind === 'MISSING'
        ? undefined
        : sqliteSyncRunInspection(loaded.value);
    });
  }

  public lockSyncRun(input: LockSyncRunInput): SyncRunClaim {
    return runSyncPersistenceOperation('LOCK_SYNC_RUN', () =>
      this.#database.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const loaded = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (loaded.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'NOT_FOUND',
          `Sync Run ${input.syncRunId} was not found`,
        );
      }
      const claimed = storage.syncOccurrence.claim({
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: input.leaseExpiresAt,
        now: (input.now ?? new Date()).toISOString(),
      });
      if (claimed instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (claimed.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} has no claimable lease`,
        );
      }
      const attached = storage.schedule.claimLease({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: input.leaseExpiresAt,
      });
      if (attached instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      if (attached.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} rejected its lease`,
        );
      }
      const refreshed = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (refreshed instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (refreshed.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Run ${input.syncRunId} disappeared after claim`,
        );
      }
      return sqliteSyncRunClaim(refreshed.value);
      })());
  }

  public renewSyncRunLease(input: RenewSyncRunLeaseInput): SyncRunClaim {
    return runSyncPersistenceOperation('RENEW_SYNC_RUN_LEASE', () =>
      this.#database.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const loaded = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (loaded.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'NOT_FOUND',
          `Sync Run ${input.syncRunId} was not found`,
        );
      }
      const now = (input.now ?? new Date()).toISOString();
      const renewed = storage.syncOccurrence.renewLease({
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: input.leaseExpiresAt,
        now,
      });
      if (renewed instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (renewed.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} lease is no longer active`,
        );
      }
      const scheduleRenewal = storage.schedule.renewLease({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: input.leaseExpiresAt,
      });
      if (scheduleRenewal instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      if (scheduleRenewal.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} did not renew its lease`,
        );
      }
      const refreshed = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (refreshed instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (refreshed.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Run ${input.syncRunId} disappeared after lease renewal`,
        );
      }
      return sqliteSyncRunClaim(refreshed.value);
      })());
  }

  public retrySyncRun(
    input: RetrySyncRunInput,
  ): SyncPersistenceOccurrenceResult {
    return runSyncPersistenceOperation('RETRY_SYNC_RUN', () =>
      this.#database.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const loaded = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (loaded.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'NOT_FOUND',
          `Sync Run ${input.syncRunId} was not found`,
        );
      }
      const released = storage.syncOccurrence.release({
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        errorMessage: input.errorMessage,
        ...(input.now === undefined ? {} : { now: input.now.toISOString() }),
      });
      if (released instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (released.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} lease is no longer active`,
        );
      }
      const scheduleRelease = storage.schedule.releaseLease({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
      });
      if (scheduleRelease instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      if (scheduleRelease.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} did not release its lease`,
        );
      }
      return this.syncRunResult('RETRY_SYNC_RUN', input.syncRunId);
      })());
  }

  public completeSyncRun(
    input: CompleteSyncRunInput,
  ): SyncPersistenceOccurrenceResult {
    return runSyncPersistenceOperation('COMPLETE_SYNC_RUN', () =>
      this.#database.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const loaded = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (loaded.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'NOT_FOUND',
          `Sync Run ${input.syncRunId} was not found`,
        );
      }
      assertEngineSyncRunLease({
        syncRunId: input.syncRunId,
        phase: loaded.value.phase,
        leaseOwner: loaded.value.leaseOwner,
        leaseExpiresAt: loaded.value.leaseExpiresAt,
        completedAt: loaded.value.completedAt,
        expectedLeaseOwner: input.leaseOwner,
        ...(input.now === undefined
          ? {}
          : { leaseFenceAt: input.now.toISOString() }),
      });
      const finalization = storage.syncOccurrence.loadFinalization({
        triggerId: loaded.value.triggerId,
      });
      if (finalization instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (finalization.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Run ${input.syncRunId} finalization evidence was not found`,
        );
      }
      const finalized = storage.syncOccurrence.finalize({
        syncRunId: input.syncRunId,
        phase: planEngineSyncOccurrenceFinalization({
          hasPendingManualReview:
            finalization.value.hasPendingManualReview,
          hasIncompleteAction: finalization.value.hasIncompleteAction,
        }),
      });
      if (finalized instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (finalized.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} could not be completed`,
        );
      }
      const released = storage.schedule.completeOccurrence({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
      });
      if (released instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      if (released.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} did not release its run`,
        );
      }
      return this.syncRunResult('COMPLETE_SYNC_RUN', input.syncRunId);
      })());
  }

  public failSyncRun(
    input: FailSyncRunInput,
  ): SyncPersistenceOccurrenceResult {
    return runSyncPersistenceOperation('FAIL_SYNC_RUN', () =>
      this.#database.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const loaded = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (loaded.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'NOT_FOUND',
          `Sync Run ${input.syncRunId} was not found`,
        );
      }
      const now = (input.now ?? new Date()).toISOString();
      assertEngineSyncRunLease({
        syncRunId: input.syncRunId,
        phase: loaded.value.phase,
        leaseOwner: loaded.value.leaseOwner,
        leaseExpiresAt: loaded.value.leaseExpiresAt,
        completedAt: loaded.value.completedAt,
        expectedLeaseOwner: input.leaseOwner,
        leaseFenceAt: now,
      });
      const failed = storage.syncOccurrence.fail({
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        errorMessage: input.errorMessage,
        now,
      });
      if (failed instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (failed.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} could not be failed`,
        );
      }
      const released = storage.schedule.completeOccurrence({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
      });
      if (released instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      if (released.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} did not release its run`,
        );
      }
      return this.syncRunResult('FAIL_SYNC_RUN', input.syncRunId);
      })());
  }

  public inspectSyncSchedule(
    input: InspectSyncScheduleInput,
  ): SyncScheduleInspection {
    return this.inspectSchedule(
      input.processName,
      input.now,
    );
  }

  public enableSyncSchedule(
    input: EnableSyncScheduleInput,
  ): SyncScheduleRegistration {
    return this.enableSchedule(
      input.processName,
      input.now,
    );
  }

  public disableSyncSchedule(
    input: DisableSyncScheduleInput,
  ): SyncScheduleRegistration {
    return this.disableSchedule(
      input.processName,
    );
  }

  public updateSyncScheduleRecurrence(
    input: UpdateSyncScheduleRecurrenceInput,
  ): SyncScheduleInspection {
    return this.updateScheduleRecurrence(input);
  }

  public async applyReconciliationContribution<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    contribution: string,
    occurrenceId: string,
    input: Input,
  ): Promise<SyncPersistenceContributionCommandResult<Invariant>> {
    return this.#applyContribution(
      'APPLY_SYNC_RECONCILIATION_CONTRIBUTION',
      contribution,
      occurrenceId,
      input,
    );
  }

  public async applyProcessContribution<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    contribution: string,
    occurrenceId: string,
    input: Input,
  ): Promise<SyncPersistenceContributionCommandResult<Invariant>> {
    return this.#applyContribution(
      'APPLY_SYNC_PROCESS_CONTRIBUTION',
      contribution,
      occurrenceId,
      input,
    );
  }

  public async applyFinalizationContribution<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    contribution: string,
    occurrenceId: string,
    input: Input,
  ): Promise<SyncPersistenceContributionCommandResult<Invariant>> {
    return this.#applyContribution(
      'APPLY_SYNC_FINALIZATION_CONTRIBUTION',
      contribution,
      occurrenceId,
      input,
    );
  }

  async #applyContribution<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    kind: SyncPersistenceContributionKind,
    contribution: string,
    occurrenceId: string,
    input: Input,
  ): Promise<SyncPersistenceContributionCommandResult<Invariant>> {
    const registration = this.domainContributions.get(
      `${kind}:${contribution}`,
    );
    if (registration === undefined) {
      throw new SyncPersistenceCommandError(
        'MISSING_CONTRIBUTION',
        `No ${kind} contribution is registered as ${contribution}`,
      );
    }

    const plan = registration.plan(input);
    const reconciliation = plan.beginReconciliation;
    if (
      kind === 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION' &&
      reconciliation === undefined
    ) {
      throw new SyncPersistenceCommandError(
        'CONTRIBUTION_FAILED',
        `Sync contribution ${contribution} did not declare ` +
          'a reconciliation lifecycle plan',
      );
    }
    if (
      kind === 'APPLY_SYNC_FINALIZATION_CONTRIBUTION' &&
      plan.finalizeDesiredAbsence === undefined
    ) {
      throw new SyncPersistenceCommandError(
        'CONTRIBUTION_FAILED',
        `Sync contribution ${contribution} did not declare ` +
          'a finalization lifecycle plan',
      );
    }
    if (reconciliation !== undefined) {
      this.#execute({
        kind: 'BEGIN_RECONCILIATION',
        ...reconciliation,
      });
    }
    try {
      return await this.entitySession.transaction(async () => {
        if (plan.finalizeDesiredAbsence !== undefined) {
          this.#execute({
            kind: 'FINALIZE_DESIRED_ABSENCE',
            ...plan.finalizeDesiredAbsence,
          });
        }
        const result = await this.#execute({
          kind,
          contribution,
          occurrenceId,
          input,
        }) as SyncPersistenceContributionCommandResult<Invariant>;
        return result;
      });
    } catch (error) {
      if (reconciliation !== undefined) {
        this.#execute({
          kind: 'FAIL_RECONCILIATION',
          reconciliationRunId: reconciliation.reconciliationRunId,
          message: syncStorageFailureMessage(error),
        });
      }
      throw error;
    }
  }

  public observeDesire(
    observation: DesireObservation,
  ): SyncPersistenceDesireObservationResult {
    return this.#execute({
      kind: 'RECORD_DESIRE_OBSERVATION',
      observation,
    });
  }

  public completeTriggerProcessing(
    input: CompleteSyncTriggerProcessingInput,
  ): void {
    this.#database.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const completion = completeProcessedTrigger({
        logAction: (
          transactionId,
          actionIndex,
          targetSystem,
          transformedPayload,
          operation,
          targetId,
          mappingIntent,
          dependencyActionIndexes,
        ) => {
          const materialized =
            storage.syncTarMaterialization.materializeAction({
              transactionId,
              actionIndex,
              action: {
                targetSystem,
                transformedPayload,
                ...(operation === undefined ? {} : { operation }),
                ...(targetId === undefined ? {} : { targetId }),
                ...(mappingIntent === undefined ? {} : { mappingIntent }),
                ...(dependencyActionIndexes === undefined
                  ? {}
                  : { dependencyActionIndexes }),
              },
            });
          if (materialized instanceof Promise) {
            throw new Error(
              'Synchronous SQLite Action materialization returned a Promise',
            );
          }
          return materialized;
        },
        replaceTriggerMapping: (mapping) => {
          const replaced =
            storage.identityDesiredState.replaceMapping(mapping);
          if (replaced instanceof Promise) {
            throw new Error(
              'Synchronous SQLite Mapping replacement returned a Promise',
            );
          }
        },
        linkActionToDesire: (identity) => {
          const linked =
            storage.syncTarMaterialization.linkActionToDesire(identity);
          if (linked instanceof Promise) {
            throw new Error(
              'Synchronous SQLite Action linkage returned a Promise',
            );
          }
        },
        linkActionToCurrentDesire: (link) => {
          const linked =
            storage.syncTarMaterialization.linkActionToCurrentDesire(link);
          if (linked instanceof Promise) {
            throw new Error(
              'Synchronous SQLite Action linkage returned a Promise',
            );
          }
        },
        completeTriggerLifecycle: (transactionId) =>
          this.completeTriggerLifecycle(transactionId),
        updateTriggerStatus: (transactionId) => {
          const completed =
            storage.syncTarMaterialization.complete({ transactionId });
          if (completed instanceof Promise) {
            throw new Error(
              'Synchronous SQLite Trigger completion returned a Promise',
            );
          }
        },
      }, input);
      if (completion !== undefined) {
        throw new Error(
          'Synchronous SQLite Trigger completion returned a Promise',
        );
      }
    })();
  }

  private completeTriggerLifecycle(transactionId: string): void {
    this.#execute({
      kind: 'COMPLETE_SYNC_PROCESS',
      transactionId,
    });
  }

  #registerContribution(
    contribution: SyncPersistenceContributionRegistration,
  ): void {
    if (!isSyncPersistenceContributionRegistration(contribution)) {
      throw new SyncPersistenceCommandError(
        'MISSING_CONTRIBUTION',
        'Sync contribution was not created by the contribution factory',
      );
    }
    const key = `${contribution.kind}:${contribution.name}`;
    if (this.domainContributions.has(key)) {
      throw new SyncPersistenceCommandError(
        'MISSING_CONTRIBUTION',
        `Sync contribution ${contribution.name} is already registered for ` +
          contribution.kind,
      );
    }
    this.domainContributions.set(key, contribution);
  }

  public getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): {
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined {
    const stored = getSelectedSyncStorageCapabilities(
      this.#persistence,
    ).identityDesiredState.loadMappedTarget({
      entityId,
      internalId,
      targetSystemId,
    });
    if (stored instanceof Promise) {
      throw new Error(
        'Synchronous SQLite Mapping storage returned a Promise',
      );
    }
    return stored.kind === 'FOUND'
      ? {
          externalId: stored.value.externalId,
          deliveredProjection: stored.value.deliveredProjection,
        }
      : undefined;
  }

  public resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): string | undefined {
    const stored = getSelectedSyncStorageCapabilities(
      this.#persistence,
    ).identityDesiredState.resolveCanonicalIdentity({
      entityId,
      systemId,
      externalId,
    });
    if (stored instanceof Promise) {
      throw new Error(
        'Synchronous SQLite Identity storage returned a Promise',
      );
    }
    return stored.kind === 'FOUND' ? stored.value.internalId : undefined;
  }

  public hasActiveSyncMapping(
    entityId: string,
    internalId: string,
  ): boolean {
    const stored = getSelectedSyncStorageCapabilities(this.#persistence)
      .identityDesiredState.hasActiveMapping({ entityId, internalId });
    if (stored instanceof Promise) {
      throw new Error('Synchronous SQLite Mapping storage returned a Promise');
    }
    return stored;
  }

  private ensurePollingEntities(
    system: PollingSystemRegistration,
    entity: PollingEntityRegistration,
  ): void {
    this.#persistence.ensurePollingEntities(system, entity);
  }

  public getSyncProcessContributionEvidence(
    transactionId: string,
  ): SyncProcessContributionEvidence {
    let stored: SyncStorageMaybePromise<
      SyncStorageSnapshot<SyncTarMaterializationStorageSnapshot>
    >;
    try {
      stored = getSelectedSyncStorageCapabilities(this.#persistence)
        .syncTarMaterialization.load({ transactionId });
    } catch (error) {
      if (
        error instanceof SyncStorageOperationError &&
        error.cause instanceof SyntaxError
      ) {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Process occurrence ${transactionId} has invalid payload`,
          { cause: error.cause },
        );
      }
      throw error;
    }
    if (stored instanceof Promise) {
      throw new Error('Synchronous SQLite TAR storage returned a Promise');
    }
    if (stored.kind === 'MISSING') {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Process occurrence ${transactionId} was not found`,
      );
    }
    const parsed = z.object({
      processName: z.string(),
      syncRunId: z.string(),
      status: z.enum(['COMPLETE', 'PARTIAL']),
      recordCount: z.number().int().nonnegative(),
      reviewCount: z.number().int().nonnegative(),
    }).passthrough().safeParse(stored.value.rawPayload);
    if (!parsed.success) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Process occurrence ${transactionId} lacks contribution ` +
          'evidence',
        { cause: parsed.error },
      );
    }
    return {
      transactionId,
      processName: parsed.data.processName,
      syncRunId: parsed.data.syncRunId,
      state: parsed.data.status,
      recordCount: parsed.data.recordCount,
      reviewCount: parsed.data.reviewCount,
    };
  }

  public getReconciliationContributionEvidence(
    reconciliationRunId: string,
  ): ReconciliationContributionEvidence {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.loadReconciliation({ reconciliationRunId });
    if (loaded instanceof Promise) {
      throw new Error(
        'Synchronous SQLite Reconciliation storage returned a Promise',
      );
    }
    if (
      loaded.kind === 'MISSING' ||
      (loaded.value.status !== 'SUCCESS' &&
        loaded.value.status !== 'PARTIAL')
    ) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Reconciliation occurrence ${reconciliationRunId} was not complete`,
      );
    }
    return {
      reconciliationRunId,
      state: loaded.value.status,
      matchedCount: loaded.value.matchedCount,
      unmappedCount: loaded.value.unmappedCount,
      pendingManualReviewCount: loaded.value.pendingManualReviewCount,
      policySatisfied: loaded.value.policySatisfied,
    };
  }

  public async acquirePolling(
    input: AcquirePollingInput,
  ): Promise<SyncPersistencePollingResult> {
    const storage = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation;
    return acquireEnginePolling(input, {
      getCompletedPollingRun: (systemId, entityId, syncRunId) => {
        const completed = storage.loadCompleted({
          systemId,
          entityId,
          syncRunId,
        });
        if (completed instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
        return completed.kind === 'FOUND' ? completed.value : undefined;
      },
      listPollingEvidence: (pollingRunId) => {
        const evidence = storage.listEvidence({ pollingRunId });
        if (evidence instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
        return evidence;
      },
      ensurePollingEntities: (system, entity) => {
        const ensured = storage.ensureEntities({ system, entity });
        if (ensured instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
      },
      beginPollingRun: (pollingRunId, systemId, entityId) => {
        const begun = storage.begin({ pollingRunId, systemId, entityId });
        if (begun instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
      },
      getPollingProgress: (pollingRunId) => {
        const run = this.#database.prepare(`
          SELECT checkpoint, diagnostics, next_attempt_at, attempt_count
          FROM polling_runs
          WHERE id = ?
        `).get(pollingRunId) as {
          checkpoint: string | null;
          diagnostics: string | null;
          next_attempt_at: string | null;
          attempt_count: number;
        } | undefined;
        const pages = this.#database.prepare(`
          SELECT page_index, checkpoint_after, records
          FROM polling_pages
          WHERE polling_run_id = ?
          ORDER BY page_index ASC
        `).all(pollingRunId) as Array<{
          page_index: number;
          checkpoint_after: string | null;
          records: string;
        }>;
        const records: PollingRecord[] = [];
        for (const page of pages) {
          const parsed = JSON.parse(page.records) as PollingRecord[];
          records.push(...parsed);
        }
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
      stagePollingPage: (
        pollingRunId,
        pageIndex,
        checkpointBefore,
        checkpointAfter,
        records,
      ) => {
        this.#database.transaction(() => {
          this.#database.prepare(`
            INSERT OR REPLACE INTO polling_pages (
              polling_run_id,
              page_index,
              checkpoint_before,
              checkpoint_after,
              records
            ) VALUES (?, ?, ?, ?, ?)
          `).run(
            pollingRunId,
            pageIndex,
            checkpointBefore === undefined
              ? null
              : JSON.stringify(checkpointBefore),
            checkpointAfter === undefined
              ? null
              : JSON.stringify(checkpointAfter),
            JSON.stringify(records),
          );
          this.#database.prepare(`
            UPDATE polling_runs
            SET checkpoint = ?
            WHERE id = ?
          `).run(
            checkpointAfter === undefined
              ? null
              : JSON.stringify(checkpointAfter),
            pollingRunId,
          );
        })();
      },
      completePollingRun: (
        pollingRunId,
        systemId,
        entityId,
        syncRunId,
        records,
        options,
        verifyPublication,
      ) => {
        return this.#database.transaction(() => {
          const published = storage.publish({
            pollingRunId,
            systemId,
            entityId,
            syncRunId,
            records,
            ...(options === undefined ? {} : options),
          });
          if (published instanceof Promise) {
            throw new Error('Synchronous Polling storage returned a Promise');
          }
          verifyPublication?.(published);
          return published;
        })();
      },
      failPollingRun: (pollingRunId, message) => {
        const failed = storage.fail({
          pollingRunId,
          errorMessage: message,
        });
        if (failed instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
      },
      retryPollingRun: (
        pollingRunId,
        diagnostic,
        message,
        nextAttemptAt,
      ) => {
        const retried = storage.retry({
          pollingRunId,
          diagnostic,
          errorMessage: message,
          nextAttemptAt,
        });
        if (retried instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
      },
      pollingResult: (kind, pollingRunId) =>
        this.pollingResult(kind, pollingRunId),
    });
  }

  public getLatestBootstrapRun(
    processName: string,
  ): PersistedSyncBootstrapRun | undefined {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .bootstrap.loadLatest({ processName });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    return loaded.kind === 'MISSING'
      ? undefined
      : {
          id: loaded.value.bootstrapRunId,
          syncRunId: loaded.value.syncRunId,
          status: loaded.value.status,
        };
  }

  public getBootstrapSnapshots(
    bootstrapRunId: string,
  ): PersistedSyncBootstrapSnapshots | undefined {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .bootstrap.loadSnapshots({ bootstrapRunId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    return loaded.kind === 'MISSING' ? undefined : { ...loaded.value };
  }

  public isBootstrapRequired(processName: string): boolean {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .bootstrap.loadRequirement({ processName });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    return engineSyncBootstrapRequired({
      policy: loaded.policy,
      latestStatus: loaded.latestStatus,
      hasActiveRun: loaded.latestStatus !== undefined &&
        ['BOOTSTRAPPING', 'AWAITING_REVIEW', 'AWAITING_ACTIVATION']
          .includes(loaded.latestStatus),
      hasSuccessfulRun: loaded.hasSuccessfulRun,
    });
  }

  public getCompletedPollingRun(
    systemId: string,
    entityId: string,
    syncRunId: string,
  ): { pollingRunId: string; recordCount: number } | undefined {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.loadCompleted({ systemId, entityId, syncRunId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Polling storage returned a Promise');
    }
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  public getLatestCompletePollingRunId(
    systemId: string,
    entityId: string,
  ): string | undefined {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.loadLatestComplete({ systemId, entityId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Polling storage returned a Promise');
    }
    return loaded.kind === 'FOUND' ? loaded.value.pollingRunId : undefined;
  }

  public listLatestSyncLogs(
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[] {
    const logs = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.listLatestLogs({ systemId, entityId });
    if (logs instanceof Promise) {
      throw new Error('Synchronous Polling storage returned a Promise');
    }
    return [...logs];
  }

  public listSyncLogsForPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[] {
    const logs = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.listLogs({
        pollingRunId,
        systemId,
        entityId,
      });
    if (logs instanceof Promise) {
      throw new Error('Synchronous Polling storage returned a Promise');
    }
    return [...logs];
  }

  public findReconciliationIdentity(
    entityId: string,
    log: PersistedSyncLog,
    state: ReconciliationState | 'ACTIVE' | 'ARCHIVED',
  ): string | undefined {
    const stored = getSelectedSyncStorageCapabilities(
      this.#persistence,
    ).identityDesiredState.findReconciliationIdentity({
      entityId,
      log,
      state,
    });
    if (stored instanceof Promise) {
      throw new Error(
        'Synchronous SQLite Reconciliation Identity storage returned a Promise',
      );
    }
    return stored.kind === 'FOUND' ? stored.value.internalId : undefined;
  }

  public countExclusiveMappingViolations(entityId: string): number {
    const stored = getSelectedSyncStorageCapabilities(this.#persistence)
      .identityDesiredState.countExclusiveMappingViolations({ entityId });
    if (stored instanceof Promise) {
      throw new Error('Synchronous SQLite Mapping storage returned a Promise');
    }
    return stored;
  }

  public hasOtherMappedExternalRecord(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): boolean {
    const stored = getSelectedSyncStorageCapabilities(this.#persistence)
      .identityDesiredState.hasOtherMappedExternalRecord({
        entityId,
        log,
        internalId,
      });
    if (stored instanceof Promise) {
      throw new Error('Synchronous SQLite Mapping storage returned a Promise');
    }
    return stored;
  }

  public isActionEligibleForDelivery(actionId: string): boolean {
    const stored = getSelectedSyncStorageCapabilities(this.#persistence)
      .syncTarMaterialization.isActionEligibleForDelivery({ actionId });
    if (stored instanceof Promise) {
      throw new Error('Synchronous SQLite TAR storage returned a Promise');
    }
    return stored;
  }

  public updateDeliveryStatus(transactionId: string): void {
    this.#persistence.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const delivery = storage.syncTarMaterialization.loadDelivery({
        transactionId,
      });
      if (delivery instanceof Promise) {
        throw new Error('Synchronous SQLite TAR storage returned a Promise');
      }
      const status = delivery.failedCount > 0
        ? 'FAILED'
        : delivery.pendingCount > 0
          ? 'PENDING'
          : 'SUCCESS';
      const update = storage.bootstrap.updateDeliveryStatus({
        bootstrapRunId: transactionId,
        status,
        deliveryError: delivery.deliveryError,
      });
      if (update instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Bootstrap storage returned a Promise',
        );
      }
      const occurrence = storage.syncOccurrence.loadFinalization({
        triggerId: transactionId,
      });
      if (occurrence instanceof Promise) {
        throw new Error(
          'Synchronous SQLite occurrence storage returned a Promise',
        );
      }
      if (occurrence.kind === 'FOUND') {
        const update = storage.syncOccurrence.updateFinalPhase({
          syncRunId: occurrence.value.syncRunId,
          phase: planEngineSyncOccurrenceFinalization({
            hasPendingManualReview:
              occurrence.value.hasPendingManualReview,
            hasIncompleteAction: occurrence.value.hasIncompleteAction,
          }),
        });
        if (update instanceof Promise) {
          throw new Error(
            'Synchronous SQLite occurrence storage returned a Promise',
          );
        }
      }
    })();
  }

  public inspectBootstrap(
    input: InspectSyncBootstrapInput,
  ): SyncPersistenceBootstrapInspection {
    const stored = getSelectedSyncStorageCapabilities(this.#persistence)
      .bootstrap.inspect(input);
    if (stored instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    if (stored.kind === 'MISSING') {
      throw new Error(
        input.bootstrapRunId === undefined
          ? `No ${input.processName} Sync Bootstrap run exists`
          : `Sync Bootstrap run ${input.bootstrapRunId} was not found`,
      );
    }
    const { run, reviewCases, schedule, activation } = stored.value;
    if (run.processName !== input.processName) {
      throw new Error(
        `Sync Bootstrap run ${run.bootstrapRunId} belongs to ` +
          `${run.processName}, ` +
          `not ${input.processName}`,
      );
    }

    const cases = reviewCases.flatMap((review) => {
      if (review.snapshotStatus !== 'CURRENT') return [];
      if (
        typeof review.proposal.kind !== 'string'
      ) {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Bootstrap review case ${review.id} has malformed proposal data`,
        );
      }
      return [{
        caseId: review.id,
        bootstrapRunId: review.bootstrapRunId,
        systemId: review.systemId,
        externalId: review.externalId,
        reason: review.reason,
        outcome: review.outcome ?? undefined,
        state: review.state,
        candidateRecordIds: [...review.candidateRecordIds],
        snapshotStatus: 'CURRENT' as const,
        proposalKind: review.proposal.kind,
      }];
    });
    const revision = createHash('sha256')
      .update(JSON.stringify({ run, reviewCases, schedule, activation }))
      .digest('hex');

    return {
      revision,
      bootstrapRunId: run.bootstrapRunId,
      processName: run.processName,
      phase: run.status,
      syncRunId: run.syncRunId,
      startedAt: run.startedAt,
      completedAt: run.completedAt ?? undefined,
      errorMessage: run.errorMessage ?? undefined,
      sourceSystemId: run.sourceSystemId,
      targetSystemId: run.targetSystemId ?? undefined,
      sourceSnapshotId: run.sourcePollingRunId ?? undefined,
      targetSnapshotId: run.targetPollingRunId ?? undefined,
      ...(run.deliveryStatus === null || activation === undefined
        ? {}
        : { deliveryStatus: run.deliveryStatus }),
      ...(activation === undefined
        ? {}
        : {
            triggerId: activation.triggerId,
            actionCount: activation.actionCount,
            actionCounts: {
              pending: activation.pendingCount,
              processing: activation.processingCount,
              success: activation.successCount,
              failed: activation.failedCount,
            },
          }),
      reviewCounts: {
        current: cases.length,
        open: cases.filter(({ state }) => state === 'OPEN').length,
        resolved: cases.filter(({ state }) => state === 'RESOLVED').length,
      },
      cases,
      schedule: {
        registered: schedule !== undefined,
        enabled: schedule?.enabled,
        nextDueAt: schedule?.nextDueAt,
        wasEnabledBeforeBootstrap:
          run.scheduleWasEnabled === null
            ? undefined
            : run.scheduleWasEnabled,
      },
    };
  }

  public beginBootstrap(
    input: Omit<BeginSyncBootstrapCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection {
    return this.#execute({ kind: 'BEGIN_BOOTSTRAP', ...input });
  }

  public executeBootstrapOperatorCommand(
    command: ResolvedSyncBootstrapOperatorCommand,
  ):
    | SyncBootstrapOperatorPersistenceResult
    | Promise<SyncBootstrapOperatorPersistenceResult> {
    const persistenceCommand =
      resolveEngineSyncBootstrapOperatorCommand(command);
    if (persistenceCommand.kind === 'REFRESH_BOOTSTRAP') {
      return this.#execute(persistenceCommand).then((inspection) =>
        ({ kind: command.kind, inspection }) as
          SyncBootstrapOperatorPersistenceResult
      );
    }
    if (persistenceCommand.kind === 'ACTIVATE_BOOTSTRAP') {
      return this.entitySession.transaction(async () => {
        const checkpoint = await this.#persistence
          .checkpointSyncBootstrapActivation(
            async () => await this.#execute(persistenceCommand),
          );
        return executeEngineSyncBootstrapActivationCommand(checkpoint, {
          recordFailure: async (failureMessage) => {
            this.#failBootstrapIn(
              command.processName,
              command.bootstrapRunId,
              failureMessage,
              ['AWAITING_REVIEW', 'AWAITING_ACTIVATION'],
            );
          },
        });
      }).then((outcome) => {
        if (outcome.kind === 'FAILED') throw outcome.error;
        return {
          kind: command.kind,
          inspection: outcome.value,
        } as SyncBootstrapOperatorPersistenceResult;
      });
    }
    return {
      kind: command.kind,
      inspection: this.#execute(persistenceCommand),
    } as SyncBootstrapOperatorPersistenceResult;
  }

  public completeBootstrap(
    input: Omit<CompleteSyncBootstrapCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection {
    return this.#execute({ kind: 'COMPLETE_BOOTSTRAP', ...input });
  }

  #failBootstrapIn(
    processName: string,
    bootstrapRunId: string,
    message: string,
    allowedStatuses: readonly PersistedSyncBootstrapRun['status'][],
  ): void {
    const storage = getSelectedSyncStorageCapabilities(this.#persistence);
    const loaded = storage.bootstrap.loadForUpdate({ bootstrapRunId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    const run = loaded.kind === 'FOUND' ? loaded.value : undefined;
    if (
      run === undefined ||
      run.processName !== processName ||
      !allowedStatuses.includes(run.status)
    ) return;
    const failed = storage.bootstrap.fail({
      bootstrapRunId,
      errorMessage: message,
    });
    if (failed instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    if (failed.kind === 'CONFLICT') return;
    this.#restoreBootstrapSchedule(
      run.processName,
      run.scheduleWasEnabled,
    );
  }

  #restoreBootstrapSchedule(
    processName: string,
    scheduleWasEnabled: boolean | null,
  ): void {
    const storage = getSelectedSyncStorageCapabilities(this.#persistence);
    const schedule = storage.schedule.load({ processName });
    if (schedule instanceof Promise) {
      throw new Error('Synchronous schedule storage returned a Promise');
    }
    if (schedule.kind === 'MISSING') return;
    const restoredEnabled = resolveEngineSyncBootstrapScheduleRestoration({
      storedBootstrapIntent: schedule.value.bootstrapWasEnabled,
      scheduleWasEnabledBeforeBootstrap: scheduleWasEnabled ?? undefined,
      currentEnabled: schedule.value.enabled,
    });
    const restored = storage.schedule.applyIntent({
      processName,
      bootstrapWasEnabled: null,
      enabled: restoredEnabled,
      revisionIncrement: 0,
    });
    if (restored instanceof Promise) {
      throw new Error('Synchronous schedule storage returned a Promise');
    }
  }

  public failBootstrap(
    input: Omit<FailSyncBootstrapCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection {
    return this.#execute({ kind: 'FAIL_BOOTSTRAP', ...input });
  }

  public loadSyncSchedule(
    processName: string,
  ): SyncScheduleRegistration | undefined {
    return runSyncPersistenceOperation(
      'LOAD_SYNC_SCHEDULE',
      () => this.loadSchedule(processName),
    );
  }

  public claimSyncSchedule(
    input: ClaimSyncScheduleInput,
  ): SyncRunClaim | undefined {
    return runSyncPersistenceOperation(
      'CLAIM_SYNC_SCHEDULE',
      () => this.claimSchedule(input.processName, {
        owner: input.leaseOwner,
        ...(input.now === undefined ? {} : { now: input.now }),
        ...(input.leaseDurationMs === undefined
          ? {}
          : { leaseDurationMs: input.leaseDurationMs }),
      }),
    );
  }

  private registerSchedule(
    input: SyncScheduleDefinition,
    now = new Date(),
  ): SyncScheduleRegistration {
    const definition = syncScheduleDefinitionSchema.parse(input);
    this.assertScheduleTimeZone(definition.timeZone);
    const nextDueAt = nextOccurrence(
      definition.recurrence,
      definition.timeZone,
      now,
    );
    const schedule = this.#database.transaction(() => {
      sqliteSyncStorageResult(this.syncStorage().schedule.register({
        processName: definition.processName,
        sourceSystem: definition.sourceSystem,
        eventType: definition.eventType,
        bootstrapPolicy: definition.bootstrapPolicy,
        recurrence: definition.recurrence,
        timeZone: definition.timeZone,
        enabled: definition.enabled,
        nextDueAt: nextDueAt.toISOString(),
      }));
      return executeSyncEngineSyncScheduleBootstrapTransition({
        policy: definition.bootstrapPolicy,
      }, {
        latestBootstrapRunId: () =>
          this.getLatestBootstrapRun(definition.processName)?.id,
        createAwaitingBootstrap: () => {
          const registered = this.loadScheduleOrThrow(
            definition.processName,
          );
          this.#database.prepare(`
            INSERT INTO sync_bootstrap_runs (
              id, process_name, source_system_id, sync_run_id, status,
              schedule_was_enabled
            ) VALUES (?, ?, ?, ?, 'AWAITING_START', ?)
          `).run(
            randomUUID(),
            definition.processName,
            definition.sourceSystem,
            randomUUID(),
            Number(registered.enabled),
          );
        },
        bootstrapRequired: () =>
          this.isBootstrapRequired(definition.processName),
        applyBootstrapGate: (bootstrapRequired) => {
          sqliteSyncStorageResult(
            this.syncStorage().schedule.applyBootstrapGate({
              processName: definition.processName,
              required: bootstrapRequired,
            }),
          );
          return this.loadSchedule(definition.processName);
        },
      });
    })();
    if (schedule === undefined) {
      throw new Error(
        `Failed to persist schedule ${definition.processName}`,
      );
    }
    return schedule;
  }

  private inspectSchedule(
    processName: string,
    now = new Date(),
  ): SyncScheduleInspection {
    const schedule = this.loadScheduleOrThrow(processName);
    return {
      processName: schedule.processName,
      revision: schedule.revision,
      enabled: schedule.enabled,
      recurrence: schedule.recurrence,
      timeZone: schedule.timeZone,
      nextDueAt: schedule.nextDueAt,
      due: schedule.nextDueAt <= now.toISOString(),
      ...(schedule.lastOccurrenceAt === undefined
        ? {}
        : { lastOccurrenceAt: schedule.lastOccurrenceAt }),
      ...(schedule.activeRunId === undefined
        ? {}
        : { activeRunId: schedule.activeRunId }),
      bootstrapGate: {
        policy: schedule.bootstrapPolicy,
        required: this.isBootstrapRequired(processName),
      },
    };
  }

  private enableSchedule(
    processName: string,
    now = new Date(),
  ): SyncScheduleRegistration {
    const enabled = this.setScheduleEnabled(processName, true);
    if (enabled.activeRunId === undefined) {
      const nextDueAt = nextOccurrence(
        enabled.recurrence,
        enabled.timeZone,
        now,
      ).toISOString();
      sqliteSyncStorageResult(this.syncStorage().schedule.applyIntent({
        processName,
        bootstrapWasEnabled:
          this.loadScheduleStorage(processName)?.bootstrapWasEnabled ?? null,
        enabled: enabled.enabled,
        revisionIncrement: 0,
        nextDueAt,
      }));
    }
    return this.loadScheduleOrThrow(processName);
  }

  private disableSchedule(
    processName: string,
  ): SyncScheduleRegistration {
    return this.setScheduleEnabled(processName, false);
  }

  private updateScheduleRecurrence(
    input: UpdateSyncScheduleRecurrenceInput,
  ): SyncScheduleInspection {
    const command = updateSyncScheduleRecurrenceInputSchema.parse(input);
    this.assertScheduleTimeZone(command.timeZone);
    const now = command.now ?? new Date();
    this.#database.transaction(() => {
      const schedule = this.loadScheduleOrThrow(command.processName);
      if (schedule.revision !== command.expectedRevision) {
        throw new SyncPersistenceCommandError(
          'STALE_REVISION',
          `Sync Schedule ${command.processName} has a stale revision`,
        );
      }
      const recurrenceChanged =
        JSON.stringify(schedule.recurrence) !==
        JSON.stringify(command.recurrence);
      const timeZoneChanged = schedule.timeZone !== command.timeZone;
      if (!recurrenceChanged && !timeZoneChanged) {
        return;
      }
      const updated = sqliteSyncStorageResult(
        this.syncStorage().schedule.updateRecurrence({
          processName: command.processName,
          recurrence: command.recurrence,
          timeZone: command.timeZone,
          nextDueAt: nextOccurrence(
            command.recurrence,
            command.timeZone,
            now,
          ).toISOString(),
          expectedRevision: Number(command.expectedRevision),
        }),
      );
      if (updated.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'STALE_REVISION',
          `Sync Schedule ${command.processName} has a stale revision`,
        );
      }
    })();
    return this.inspectSchedule(command.processName, now);
  }

  private requestManualScheduleRun(
    processName: string,
    now = new Date(),
  ): ManualSyncRunRequest {
    return this.#database.transaction(() => {
      const schedule = this.loadSchedule(processName);
      const occurrenceAt = now.toISOString();
      const existingRun = schedule === undefined
        ? undefined
        : this.loadScheduleRunForOccurrence(
            processName,
            occurrenceAt,
          );
      return executeSyncEngineSyncManualRunAdmissionTransition({
        processName,
        requestedAt: now,
        schedule: schedule === undefined ? undefined : {
          enabled: schedule.enabled,
          ...(schedule.activeRunId === undefined
            ? {}
            : { activeRunId: schedule.activeRunId }),
          sourceSystem: schedule.sourceSystem,
          eventType: schedule.eventType,
        },
        bootstrapRequired: schedule !== undefined &&
          this.isBootstrapRequired(processName),
        existingRunId: existingRun?.syncRunId,
      }, {
        create: (occurrence) => {
          if (schedule === undefined) {
            throw new Error(
              'Manual Sync Schedule state was unexpectedly missing',
            );
          }
          const run = this.persistScheduleOccurrence(schedule, {
            occurrenceAt: occurrence.scheduledOccurrenceAt,
            sourceKind: 'manual',
            identity: occurrence.identity,
          });
          return {
            runId: run.syncRunId,
            triggerId: run.triggerId,
          };
        },
      });
    })();
  }

  private claimSchedule(
    processName: string,
    options: {
      owner: string;
      now?: Date;
      leaseDurationMs?: number;
    },
  ): SyncRunClaim | undefined {
    const now = options.now ?? new Date();
    const leaseDurationMs = options.leaseDurationMs ?? 5 * 60_000;
    return this.#database.transaction(() =>
      sqliteSyncStorageResult(claimSyncSchedule(
        this.createScheduleClaimAdapter(),
        {
          processName,
          owner: options.owner,
          now,
          leaseDurationMs,
        },
      )))();
  }

  private createScheduleClaimAdapter(): SyncScheduleClaimAdapter {
    return {
      loadSchedule: (processName) => this.loadSchedule(processName),
      isBootstrapRequired: (processName) =>
        this.isBootstrapRequired(processName),
      loadRun: (runId, processName) => {
        const run = this.loadScheduleRun(runId);
        if (run === undefined) {
          throw new Error(
            `Schedule ${processName} references missing run ${runId}`,
          );
        }
        return {
          phase: run.phase as SyncRunClaim['phase'],
          leaseOwner: run.leaseOwner,
          leaseExpiresAt: run.leaseExpiresAt,
        };
      },
      loadClaim: (runId) => this.toScheduleClaim(
        this.loadScheduleRunOrThrow(runId),
      ),
      claimExpiredRun: (runId, owner, now, leaseExpiresAt) => {
        try {
          this.lockSyncRun({
            syncRunId: runId,
            leaseOwner: owner,
            leaseExpiresAt,
            now,
          });
          return true;
        } catch (error) {
          if (
            error instanceof SyncPersistenceCommandError &&
            error.code === 'LEASE_LOST'
          ) {
            return false;
          }
          throw error;
        }
      },
      loadRunForOccurrence: (processName, scheduledOccurrenceAt) => {
        const run = this.loadScheduleRunForOccurrence(
          processName,
          scheduledOccurrenceAt,
        );
        return run === undefined
          ? undefined
          : { id: run.syncRunId, completedAt: run.completedAt };
      },
      createClaimedOccurrence: (schedule, occurrence) =>
        this.toScheduleClaim(this.persistScheduleOccurrence(schedule, {
          occurrenceAt: occurrence.occurrenceAt,
          sourceKind: 'schedule',
          owner: occurrence.owner,
          leaseExpiresAt: occurrence.leaseExpiresAt,
          nextDueAt: occurrence.nextDueAt,
        })),
      preserveOccurrence: (processName, nextDueAt) => {
        sqliteSyncStorageResult(
          this.syncStorage().schedule.preserveOccurrence({
            processName,
            nextDueAt,
          }),
        );
      },
      attachOccurrence: (processName, runId) => {
        const run = this.loadScheduleRunOrThrow(runId);
        sqliteSyncStorageResult(
          this.syncStorage().schedule.attachOccurrence({
            processName,
            scheduledOccurrenceAt: run.scheduledOccurrenceAt,
            syncRunId: runId,
            leaseOwner: run.leaseOwner,
            leaseExpiresAt: run.leaseExpiresAt,
          }),
        );
      },
    };
  }

  private setScheduleEnabled(
    processName: string,
    enabled: boolean,
  ): SyncScheduleRegistration {
    const schedule = this.loadScheduleStorage(processName);
    if (schedule === undefined) {
      throw new Error(`Sync Schedule ${processName} is not registered`);
    }
    return executeSyncEngineSyncScheduleIntentTransition({
      bootstrapRequired: this.isBootstrapRequired(processName),
      currentEnabled: schedule.enabled,
      storedBootstrapIntent: schedule.bootstrapWasEnabled,
      requestedEnabled: enabled,
    }, {
      apply: (intent) => {
        sqliteSyncStorageResult(
          this.syncStorage().schedule.applyIntent({
            processName,
            bootstrapWasEnabled: intent.bootstrapWasEnabled,
            enabled: intent.enabled,
            revisionIncrement: intent.revisionIncrement,
          }),
        );
        return this.loadScheduleOrThrow(processName);
      },
    });
  }

  private loadSchedule(
    processName: string,
  ): SyncScheduleRegistration | undefined {
    const row = this.loadScheduleStorage(processName);
    return row === undefined
      ? undefined
      : engineSyncScheduleRegistrationFromStorage(row);
  }

  private loadScheduleOrThrow(
    processName: string,
  ): SyncScheduleRegistration {
    const schedule = this.loadSchedule(processName);
    if (schedule === undefined) {
      throw new Error(`Sync Schedule ${processName} is not registered`);
    }
    return schedule;
  }

  private loadScheduleStorage(
    processName: string,
  ): SyncScheduleStorageSnapshot | undefined {
    const loaded = this.syncStorage().schedule.load({ processName });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous schedule storage returned a Promise');
    }
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private loadScheduleRun(
    runId: string,
  ): SyncOccurrenceStorageSnapshot | undefined {
    const loaded = this.syncStorage().syncOccurrence.load({
      syncRunId: runId,
    });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private loadScheduleRunOrThrow(
    runId: string,
  ): SyncOccurrenceStorageSnapshot {
    const run = this.loadScheduleRun(runId);
    if (run === undefined) {
      throw new Error(`Sync Run ${runId} does not exist`);
    }
    return run;
  }

  private loadScheduleRunForOccurrence(
    processName: string,
    scheduledOccurrenceAt: string,
  ): SyncOccurrenceStorageSnapshot | undefined {
    const loaded = this.syncStorage().syncOccurrence.loadForOccurrence({
      processName,
      scheduledOccurrenceAt,
    });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private persistScheduleOccurrence(
    schedule: SyncScheduleRegistration,
    occurrence: {
      occurrenceAt: string;
      sourceKind: 'schedule' | 'manual';
      identity?: EngineSyncOccurrenceIdentity;
      owner?: string;
      leaseExpiresAt?: string;
      nextDueAt?: string;
    },
  ): SyncOccurrenceStorageSnapshot {
    const identity = occurrence.identity ??
      planEngineSyncOccurrenceIdentity({
        processName: schedule.processName,
        scheduledOccurrenceAt: occurrence.occurrenceAt,
        sourceKind: occurrence.sourceKind,
      });
    const existingRun = this.loadScheduleRunForOccurrence(
      schedule.processName,
      occurrence.occurrenceAt,
    );
    if (existingRun !== undefined) {
      return existingRun;
    }
    const runId = randomUUID();
    const run = sqliteSyncStorageResult(
      this.syncStorage().syncOccurrence.create({
        syncRunId: runId,
        triggerId: randomUUID(),
        processName: schedule.processName,
        scheduledOccurrenceAt: occurrence.occurrenceAt,
        sourceSystem: schedule.sourceSystem,
        eventType: schedule.eventType,
        sourceId: identity.sourceId,
        rawPayload: identity.rawPayload,
        idempotencyKey: `${runId}#trigger`,
        leaseOwner: occurrence.owner ?? null,
        leaseExpiresAt: occurrence.leaseExpiresAt ?? null,
      }),
    );
    sqliteSyncStorageResult(
      this.syncStorage().schedule.attachOccurrence({
        processName: schedule.processName,
        scheduledOccurrenceAt: occurrence.occurrenceAt,
        syncRunId: runId,
        leaseOwner: occurrence.owner ?? null,
        leaseExpiresAt: occurrence.leaseExpiresAt ?? null,
        ...(occurrence.nextDueAt === undefined
          ? {}
          : { nextDueAt: occurrence.nextDueAt }),
      }),
    );
    return run;
  }

  private toScheduleClaim(
    row: SyncOccurrenceStorageSnapshot,
  ): SyncRunClaim {
    if (row.leaseOwner === null || row.leaseExpiresAt === null) {
      throw new Error(`Sync Run ${row.syncRunId} has no active lease`);
    }
    return {
      id: row.syncRunId,
      processName: row.processName,
      scheduledOccurrenceAt: row.scheduledOccurrenceAt,
      triggerId: row.triggerId,
      phase: row.phase as SyncRunClaim['phase'],
      attempts: row.attempts,
      leaseOwner: row.leaseOwner,
      leaseExpiresAt: row.leaseExpiresAt,
    };
  }

  private assertScheduleTimeZone(timeZone: string): void {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
    } catch (error) {
      throw new Error(`Invalid IANA time zone "${timeZone}"`, {
        cause: error,
      });
    }
  }

  private syncStorage(): SyncStorageCapabilities {
    return getSelectedSyncStorageCapabilities(this.#persistence);
  }

  public advanceSyncProcess(
    input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult {
    return runSyncPersistenceOperation('ADVANCE_SYNC_PROCESS', () => {
      try {
        return this.#execute({ kind: 'SET_SYNC_PROCESS_PHASE', ...input });
      } catch (error) {
        throw this.translateLeaseContention(error, input);
      }
    });
  }

  public completeSyncClaim(
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult {
    return runSyncPersistenceOperation('COMPLETE_SYNC_CLAIM', () => {
      try {
        return executeEngineSyncReconciliationTransition(input, {
        runInTransaction: (apply) => this.#database.transaction(() =>
          apply(this.reconciliationHandoffSnapshot(input), {
          advanceSyncProcess: (advance) =>
            this.#execute({ kind: 'SET_SYNC_PROCESS_PHASE', ...advance }),
          beginReconciliation: (begin) => {
            const begun = getSelectedSyncStorageCapabilities(this.#persistence)
              .pollingReconciliation.beginReconciliation(begin);
            if (begun instanceof Promise) {
              throw new Error(
                'Synchronous Reconciliation storage returned a Promise',
              );
            }
          },
          completeReconciliation: (complete) => {
            const completed =
              getSelectedSyncStorageCapabilities(this.#persistence)
                .pollingReconciliation.completeReconciliation(complete);
            if (completed instanceof Promise) {
              throw new Error(
                'Synchronous Reconciliation storage returned a Promise',
              );
            }
          },
          reconciliationEvidence: (reconciliationRunId) =>
            this.getReconciliationContributionEvidence(reconciliationRunId),
          pollingEvidenceRevision: () =>
            engineSyncReconciliationPollingEvidenceRevision(
              this.reconciliationHandoffSnapshot(input),
            ),
          }))(),
        recordFailure: (failure) => {
          this.#database.transaction(() => {
            const storage = getSelectedSyncStorageCapabilities(this.#persistence)
              .pollingReconciliation;
            if (failure.pollingRunId !== undefined) {
              const failed = storage.fail({
                pollingRunId: failure.pollingRunId,
                errorMessage: failure.message,
              });
              if (failed instanceof Promise) {
                throw new Error(
                  'Synchronous Polling storage returned a Promise',
                );
              }
            }
            const failed = storage.failReconciliation({
              reconciliationRunId: input.reconciliationRunId,
              sourceSystemId: input.sourceSystemId,
              targetSystemId: input.targetSystemId,
              entityId: input.entityId,
              message: failure.message,
            });
            if (failed instanceof Promise) {
              throw new Error(
                'Synchronous Reconciliation storage returned a Promise',
              );
            }
          })();
        },
        });
      } catch (error) {
        throw this.translateLeaseContention(error, input);
      }
    });
  }

  private reconciliationHandoffSnapshot(
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): EngineSyncReconciliationHandoffSnapshot {
    const capabilities = getSelectedSyncStorageCapabilities(this.#persistence);
    const loaded = capabilities.syncOccurrence.load({
      syncRunId: input.syncRunId,
    });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    const run = loaded.kind === 'FOUND' ? loaded.value : undefined;
    const handoff = capabilities.pollingReconciliation.loadHandoff({
      pollingRunId: input.pollingRunId,
      syncRunId: input.syncRunId,
      systemId: input.sourceSystemId,
      entityId: input.entityId,
    });
    if (handoff instanceof Promise) {
      throw new Error('Synchronous Reconciliation storage returned a Promise');
    }
    return {
      run: run === undefined
        ? undefined
        : {
            phase: run.phase,
            leaseOwner: run.leaseOwner,
            leaseExpiresAt: run.leaseExpiresAt,
            completedAt: run.completedAt,
          },
      currentPollingRunId: handoff.currentPollingRunId,
      polling: handoff.polling,
      pollingEvidence: handoff.evidence,
    };
  }

  private translateLeaseContention(
    error: unknown,
    input: {
      syncRunId: string;
      leaseOwner: string;
      leaseFenceAt?: string;
    },
  ): unknown {
    const code = (
      typeof error === 'object' && error !== null
        ? (error as { code?: unknown }).code
        : undefined
    );
    if (
      input.leaseFenceAt === undefined
      || (code !== 'SQLITE_BUSY' && code !== 'SQLITE_BUSY_SNAPSHOT')
    ) {
      return error;
    }
    const run = this.#database.prepare(`
      SELECT lease_owner, lease_expires_at, completed_at
      FROM sync_runs
      WHERE id = ?
    `).get(input.syncRunId) as
      | {
          lease_owner: string | null;
          lease_expires_at: string | null;
          completed_at: string | null;
        }
      | undefined;
    if (
      run !== undefined
      && run.completed_at === null
      && run.lease_owner === input.leaseOwner
      && run.lease_expires_at !== null
      && run.lease_expires_at > input.leaseFenceAt
    ) {
      return error;
    }
    return new SyncPersistenceCommandError(
      'LEASE_LOST',
      `Sync Run ${input.syncRunId} lease is no longer active`,
      { cause: error },
    );
  }

  #execute(
    command: ImmediateSyncBootstrapCommand,
  ): SyncPersistenceBootstrapInspection;
  #execute(
    command: MarkDesiredProjectionsAbsentCommand,
  ): SyncPersistenceAbsentProjectionsResult;
  #execute(
    command: FinalizeDesiredAbsenceCommand,
  ): SyncPersistenceFinalizedAbsenceResult;
  #execute(
    command: RecordDesireObservationCommand,
  ): SyncPersistenceDesireObservationResult;
  #execute<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    command: ApplySyncContributionCommand<Input>,
  ): SyncPersistenceContributionCommandResult<Invariant>;
  #execute(
    command: Exclude<
      InternalSyncPersistenceLifecycleCommand,
      | MarkDesiredProjectionsAbsentCommand
      | FinalizeDesiredAbsenceCommand
      | RecordDesireObservationCommand
    >,
  ): SyncPersistenceOccurrenceResult;
  #execute(
    command: RefreshSyncBootstrapCommand,
  ): Promise<SyncPersistenceBootstrapRefreshInspection>;
  #execute(
    command: InternalSyncPersistenceCommand,
  ):
    | SyncPersistenceBootstrapInspection
    | SyncPersistenceOccurrenceResult
    | SyncPersistencePollingResult
    | SyncPersistenceAbsentProjectionsResult
    | SyncPersistenceFinalizedAbsenceResult
    | SyncPersistenceDesireObservationResult
    | Promise<SyncPersistenceBootstrapInspection> {
    if (command.kind === 'BEGIN_BOOTSTRAP') {
      return this.#database.transaction(() => {
        const storage = getSelectedSyncStorageCapabilities(this.#persistence);
        const loaded = storage.bootstrap.loadLatestForUpdate({
          processName: command.processName,
        });
        if (loaded instanceof Promise) {
          throw new Error('Synchronous Bootstrap storage returned a Promise');
        }
        const latest = loaded.kind === 'FOUND' ? loaded.value : undefined;
        if (
          latest !== undefined &&
          latest.bootstrapRunId === command.bootstrapRunId &&
          (
            latest.status === 'AWAITING_START' ||
            latest.status === 'AWAITING_REVIEW' ||
            latest.status === 'AWAITING_ACTIVATION' ||
            latest.status === 'SUCCESS'
          )
        ) {
          return this.inspectBootstrap({
            processName: command.processName,
            bootstrapRunId: command.bootstrapRunId,
          });
        }
        if (
          latest !== undefined &&
          latest.bootstrapRunId !== command.bootstrapRunId
        ) {
          if (latest.status !== 'FAILED') {
            throw new SyncPersistenceCommandError(
              'INVALID_PHASE',
              `Sync Bootstrap run ${latest.bootstrapRunId} has phase ` +
                `${latest.status} and cannot be replaced`,
            );
          }
          const schedule = storage.schedule.load({
            processName: command.processName,
          });
          if (schedule instanceof Promise) {
            throw new Error(
              'Synchronous schedule storage returned a Promise',
            );
          }
          const admitted = storage.bootstrap.admitForStart({
            bootstrapRunId: command.bootstrapRunId,
            processName: command.processName,
            sourceSystemId: command.sourceSystemId,
            targetSystemId: command.targetSystemId,
            entityId: command.entityId,
            syncRunId: command.syncRunId,
            scheduleWasEnabled: schedule.kind === 'MISSING'
              ? null
              : schedule.value.bootstrapWasEnabled ?? schedule.value.enabled,
          });
          if (admitted instanceof Promise) {
            throw new Error(
              'Synchronous Bootstrap storage returned a Promise',
            );
          }
          return this.inspectBootstrap({
            processName: command.processName,
            bootstrapRunId: command.bootstrapRunId,
          });
        }
        const schedule = storage.schedule.load({
          processName: command.processName,
        });
        if (schedule instanceof Promise) {
          throw new Error('Synchronous schedule storage returned a Promise');
        }
        const begun = storage.bootstrap.beginPolling({
          bootstrapRunId: command.bootstrapRunId,
          processName: command.processName,
          sourceSystemId: command.sourceSystemId,
          targetSystemId: command.targetSystemId,
          entityId: command.entityId,
          syncRunId: command.syncRunId,
          scheduleWasEnabled: schedule.kind === 'MISSING'
            ? null
            : schedule.value.bootstrapWasEnabled ?? schedule.value.enabled,
        });
        if (begun instanceof Promise) {
          throw new Error('Synchronous Bootstrap storage returned a Promise');
        }
        const gated = storage.schedule.applyBootstrapGate({
          processName: command.processName,
          required: true,
        });
        if (gated instanceof Promise) {
          throw new Error('Synchronous schedule storage returned a Promise');
        }
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
      })();
    }
    if (command.kind === 'START_BOOTSTRAP') {
      return this.#database.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        const storage = getSelectedSyncStorageCapabilities(this.#persistence)
          .bootstrap;
        const latest = storage.loadLatestForUpdate({
          processName: command.processName,
        });
        if (latest instanceof Promise) {
          throw new Error('Synchronous Bootstrap storage returned a Promise');
        }
        return executeEngineSyncBootstrapStartTransition({
          command,
          inspection,
          latestBootstrapRunId: latest.kind === 'FOUND'
            ? latest.value.bootstrapRunId
            : undefined,
        }, {
          start: () => {
            const started = storage.start({
              bootstrapRunId: command.bootstrapRunId,
            });
            if (started instanceof Promise) {
              throw new Error(
                'Synchronous Bootstrap storage returned a Promise',
              );
            }
            if (started.kind === 'CONFLICT') {
              throw new SyncPersistenceCommandError(
                'INVALID_PHASE',
                `Sync Bootstrap run ${command.bootstrapRunId} could not start`,
              );
            }
          },
          result: () => this.inspectBootstrap({
            processName: command.processName,
            bootstrapRunId: command.bootstrapRunId,
          }),
        });
      })();
    }
    if (command.kind === 'COMPLETE_BOOTSTRAP') {
      return this.#database.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        assertEngineSyncBootstrapRevision(
          inspection,
          command.expectedRevision,
        );
        assertEngineSyncBootstrapPhase(
          inspection,
          ['BOOTSTRAPPING'],
          'complete',
        );
        assertEngineSyncBootstrapReport(
          command.report,
          command,
          inspection,
        );
        this.#persistence.completeSyncBootstrap(command.report);
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
      })();
    }
    if (command.kind === 'FAIL_BOOTSTRAP') {
      return this.#database.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        assertEngineSyncBootstrapRevision(
          inspection,
          command.expectedRevision,
        );
        assertEngineSyncBootstrapPhase(
          inspection,
          ['BOOTSTRAPPING'],
          'fail',
        );
        this.#failBootstrapIn(
          command.processName,
          command.bootstrapRunId,
          command.message,
          ['BOOTSTRAPPING'],
        );
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
      })();
    }
    if (
      command.kind === 'APPROVE_BOOTSTRAP_PAIRING' ||
      command.kind === 'REJECT_BOOTSTRAP_PAIRING'
    ) {
      return this.#database.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        const latest = this.#persistence.getLatestSyncBootstrapRun(
          command.processName,
        );
        const storage = getSelectedSyncStorageCapabilities(this.#persistence)
          .bootstrap;
        const evidence = storage.loadProposalEvidence({
          bootstrapRunId: command.bootstrapRunId,
          requiredForActivationOnly: true,
        });
        if (evidence instanceof Promise) {
          throw new Error('Synchronous Bootstrap storage returned a Promise');
        }
        const proposals = evidence.outcomes.map((outcome) => ({
          ...outcome,
          candidateRecordIds: [...outcome.candidateRecordIds],
        }));
        const reviewRows = evidence.reviewCases.map((reviewCase) => ({
          ...reviewCase,
          candidateRecordIds: [...reviewCase.candidateRecordIds],
        }));
        executeEngineSyncBootstrapPairingReviewTransition({
          command,
          inspection,
          latestBootstrapRunId: latest?.id,
          proposals,
          reviewCases: reviewRows,
        }, {
          apply: (plan) => {
            const caseIds = new Map(reviewRows.map((reviewRow) => [
              bootstrapProposalRecordKey({
                systemId: reviewRow.identity.systemId,
                externalId: reviewRow.identity.externalId,
              }),
              reviewRow.reviewCaseId,
            ]));
            for (const effect of plan.reviewCases) {
              const caseId = caseIds.get(
                bootstrapProposalRecordKey(effect.identity),
              );
              if (caseId === undefined) {
                throw new SyncPersistenceCommandError(
                  'CORRUPT_STATE',
                  'Bootstrap review plan is missing its persisted review case',
                );
              }
              const persisted = storage.persistReviewDecision({
                reviewCaseId: caseId,
                state: effect.state,
                decision: effect.decision,
                reason: effect.reason,
                reviewer: effect.reviewer,
                reviewedAt: effect.reviewedAt,
                sourcePollingRunId: effect.sourcePollingRunId,
                targetPollingRunId: effect.targetPollingRunId,
                approvalValid: effect.approvalValid,
                proposal: effect.proposal,
              });
              if (persisted instanceof Promise) {
                throw new Error(
                  'Synchronous Bootstrap storage returned a Promise',
                );
              }
            }
            for (const effect of plan.outcomes) {
              const persisted = storage.persistOutcomeProposal({
                bootstrapRunId: command.bootstrapRunId,
                identity: effect.identity,
                proposal: effect.proposal,
              });
              if (persisted instanceof Promise) {
                throw new Error(
                  'Synchronous Bootstrap storage returned a Promise',
                );
              }
            }
            this.#persistence.advanceSyncBootstrapIfReady(
              command.bootstrapRunId,
            );
          },
        });
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
      })();
    }
    if (command.kind === 'CLASSIFY_BOOTSTRAP_TARGET_ONLY') {
      return this.#database.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        const latest = this.#persistence.getLatestSyncBootstrapRun(
          command.processName,
        );
        const storage = getSelectedSyncStorageCapabilities(this.#persistence)
          .bootstrap;
        const evidence = storage.loadProposalEvidence({
          bootstrapRunId: command.bootstrapRunId,
          requiredForActivationOnly: true,
        });
        if (evidence instanceof Promise) {
          throw new Error('Synchronous Bootstrap storage returned a Promise');
        }
        const proposals = evidence.outcomes.map((outcome) => ({
          ...outcome,
          candidateRecordIds: [...outcome.candidateRecordIds],
        }));
        const reviewRows = evidence.reviewCases.map((reviewCase) => ({
          ...reviewCase,
          candidateRecordIds: [...reviewCase.candidateRecordIds],
        }));
        executeEngineSyncBootstrapTargetClassificationTransition({
          command,
          inspection,
          latestBootstrapRunId: latest?.id,
          proposals,
          reviewCases: reviewRows,
        }, {
          apply: (plan) => {
            if (plan.reviewCase === undefined || plan.outcome === undefined) {
              return;
            }
            const reviewId = reviewRows.find((reviewRow) =>
              reviewRow.identity.systemId ===
                plan.reviewCase?.identity.systemId &&
              reviewRow.identity.externalId ===
                plan.reviewCase?.identity.externalId
            )?.reviewCaseId;
            if (reviewId === undefined) {
              throw new SyncPersistenceCommandError(
                'CORRUPT_STATE',
                'Bootstrap classification plan is missing its review case',
              );
            }
            const classified = storage.classifyTargetOnly({
              reviewCaseId: reviewId,
              state: plan.reviewCase.state,
              decision: plan.reviewCase.decision,
              reason: plan.reviewCase.reason,
              reviewer: plan.reviewCase.reviewer,
              reviewedAt: plan.reviewCase.reviewedAt,
              sourcePollingRunId: plan.reviewCase.sourcePollingRunId,
              targetPollingRunId: plan.reviewCase.targetPollingRunId,
              approvalValid: plan.reviewCase.approvalValid,
              proposal: plan.reviewCase.proposal,
            });
            if (classified instanceof Promise) {
              throw new Error(
                'Synchronous Bootstrap storage returned a Promise',
              );
            }
            const persisted = storage.persistOutcomeProposal({
              bootstrapRunId: command.bootstrapRunId,
              identity: plan.outcome.identity,
              proposal: plan.outcome.proposal,
            });
            if (persisted instanceof Promise) {
              throw new Error(
                'Synchronous Bootstrap storage returned a Promise',
              );
            }
            this.#persistence.advanceSyncBootstrapIfReady(
              command.bootstrapRunId,
            );
          },
        });
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
      })();
    }
    if (command.kind === 'ACCEPT_BOOTSTRAP_PROPOSALS') {
      return this.#database.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        const latest = this.#persistence.getLatestSyncBootstrapRun(
          command.processName,
        );
        const storage = getSelectedSyncStorageCapabilities(this.#persistence)
          .bootstrap;
        const evidence = storage.loadProposalEvidence({
          bootstrapRunId: command.bootstrapRunId,
          requiredForActivationOnly: false,
        });
        if (evidence instanceof Promise) {
          throw new Error('Synchronous Bootstrap storage returned a Promise');
        }
        const proposals = evidence.outcomes.map((outcome) => ({
          ...outcome,
          candidateRecordIds: [...outcome.candidateRecordIds],
        }));
        const reviewCases = evidence.reviewCases.map((reviewCase) => ({
          ...reviewCase,
          candidateRecordIds: [...reviewCase.candidateRecordIds],
        }));
        return executeEngineSyncBootstrapProposalAcceptanceTransition({
          command,
          inspection,
          latestBootstrapRunId: latest?.id,
          proposals,
          reviewCases,
        }, {
          apply: ({ plan, reviewer, reason, acceptedAt }) => {
            const casesByRecord = new Map(
              reviewCases.map((reviewCase) => [
                bootstrapProposalRecordKey({
                  systemId: reviewCase.identity.systemId,
                  externalId: reviewCase.identity.externalId,
                }),
                reviewCase,
              ]),
            );
            for (const group of plan.acceptedGroups) {
              for (const effect of group.effects) {
                const existingCase = casesByRecord.get(
                  bootstrapProposalRecordKey(effect.record.identity),
                );
                if (effect.reviewCaseAction === 'CREATE') {
                  if (existingCase !== undefined) {
                    throw new SyncPersistenceCommandError(
                      'CORRUPT_STATE',
                      'Bootstrap proposal plan requested a duplicate ' +
                        'review case',
                    );
                  }
                  const persisted = storage.insertAcceptedReviewCase({
                    reviewCaseId: randomUUID(),
                    bootstrapRunId: command.bootstrapRunId,
                    identity: effect.record.identity,
                    reason: effect.record.reason,
                    candidateRecordIds: effect.record.candidateRecordIds,
                    evidence: effect.record.evidence,
                    proposal: effect.reviewCaseProposal,
                    outcome: effect.record.outcome,
                    requiredForActivation: effect.requiredForActivation,
                    decision: effect.decision,
                    decisionReason: reason,
                    reviewer,
                    decidedAt: acceptedAt,
                    sourcePollingRunId:
                      command.expectedSourcePollingRunId,
                    targetPollingRunId:
                      command.expectedTargetPollingRunId,
                  });
                  if (persisted instanceof Promise) {
                    throw new Error(
                      'Synchronous Bootstrap storage returned a Promise',
                    );
                  }
                } else {
                  if (existingCase === undefined) {
                    throw new SyncPersistenceCommandError(
                      'CORRUPT_STATE',
                      'Bootstrap proposal plan is missing its review case',
                    );
                  }
                  const persisted = storage.updateAcceptedReviewCase({
                    reviewCaseId: existingCase.reviewCaseId,
                    bootstrapRunId: command.bootstrapRunId,
                    identity: effect.record.identity,
                    reason: effect.record.reason,
                    candidateRecordIds: effect.record.candidateRecordIds,
                    evidence: effect.record.evidence,
                    proposal: effect.reviewCaseProposal,
                    outcome: effect.record.outcome,
                    requiredForActivation: effect.requiredForActivation,
                    decision: effect.decision,
                    decisionReason: reason,
                    reviewer,
                    decidedAt: acceptedAt,
                    sourcePollingRunId:
                      command.expectedSourcePollingRunId,
                    targetPollingRunId:
                      command.expectedTargetPollingRunId,
                  });
                  if (persisted instanceof Promise) {
                    throw new Error(
                      'Synchronous Bootstrap storage returned a Promise',
                    );
                  }
                }
                const persisted = storage.persistOutcomeProposal({
                  bootstrapRunId: command.bootstrapRunId,
                  identity: effect.record.identity,
                  proposal: effect.outcomeProposal,
                });
                if (persisted instanceof Promise) {
                  throw new Error(
                    'Synchronous Bootstrap storage returned a Promise',
                  );
                }
              }
            }
            this.#persistence.advanceSyncBootstrapIfReady(
              command.bootstrapRunId,
            );
            return {
              ...this.inspectBootstrap({
                processName: command.processName,
                bootstrapRunId: command.bootstrapRunId,
              }),
              reviewer,
              reason,
              acceptedAt,
              acceptedProposalGroupCount: plan.acceptedGroups.length,
              acceptedCounts: plan.acceptedCounts,
              userDecidedSkipCount: plan.userDecidedSkipCount,
              ambiguousSkipCount: plan.ambiguousSkipCount,
            };
          }
        });
      })();
    }
    if (command.kind === 'ACTIVATE_BOOTSTRAP') {
      return (async () => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        return executeEngineSyncBootstrapActivationTransition({
          command,
          inspection,
          contribution: this.contributions.bootstrapActivation,
        }, {
          activationReviewCases: () => {
            const reviewCases = getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).bootstrap.loadActivationReviewState({
              bootstrapRunId: command.bootstrapRunId,
            });
            if (reviewCases instanceof Promise) {
              throw new Error(
                'Synchronous Bootstrap storage returned a Promise',
              );
            }
            return reviewCases;
          },
          latestBootstrapRunId: () =>
            this.#persistence.getLatestSyncBootstrapRun(command.processName)
              ?.id,
          pollingCompletedAt: () => [
            command.expectedSourcePollingRunId,
            command.expectedTargetPollingRunId,
          ].map((pollingRunId) => {
            const loaded = getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).pollingReconciliation.load({ pollingRunId });
            if (loaded instanceof Promise) {
              throw new Error(
                'Synchronous Polling storage returned a Promise',
              );
            }
            return loaded.kind === 'MISSING' ||
                loaded.value.status !== 'SUCCESS' ||
                loaded.value.completedAt === null
              ? null
              : new Date(loaded.value.completedAt);
          }),
          activationPlan: () => {
            const evidence = getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).bootstrap.loadActivationEvidence({
              bootstrapRunId: command.bootstrapRunId,
            });
            if (evidence instanceof Promise) {
              throw new Error(
                'Synchronous Bootstrap storage returned a Promise',
              );
            }
            if (evidence.kind === 'MISSING') {
              throw new SyncPersistenceCommandError(
                'CORRUPT_STATE',
                `Sync Bootstrap run ${command.bootstrapRunId} ` +
                  'lacks activation evidence',
              );
            }
            return planEngineSyncBootstrapActivationEvidence(evidence.value);
          },
          applyMapping: (mapping) => {
            const applied = getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).identityDesiredState.replaceMapping(mapping);
            if (applied instanceof Promise) {
              throw new Error(
                'Synchronous identity storage returned a Promise',
              );
            }
          },
          applyDesiredProjection: (desired) => {
            const applied = getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).identityDesiredState.upsertDesiredProjection({
              entityId: desired.entityId,
              desired: desired.desired,
            });
            if (applied instanceof Promise) {
              throw new Error(
                'Synchronous desired-state storage returned a Promise',
              );
            }
          },
          recordActivation: async (record) => {
            const storage = getSelectedSyncStorageCapabilities(
              this.#persistence,
            );
            const materialized = materializeSyncBootstrapActivationTar(
              storage.syncTarMaterialization,
              record,
            );
            if (materialized instanceof Promise) {
              await materialized;
            }
          },
          completeLifecycle: (completion) => {
            const completed = getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).bootstrap.completeActivation({
              ...completion,
              activatedAt: completion.activatedAt.toISOString(),
            });
            if (completed instanceof Promise) {
              throw new Error(
                'Synchronous Bootstrap storage returned a Promise',
              );
            }
            if (completed.kind === 'NO_CHANGE') {
              throw new Error('Sync Bootstrap run is not awaiting activation');
            }
          },
          restoreSchedule: () => {
            this.#restoreBootstrapSchedule(
              command.processName,
              inspection.schedule.wasEnabledBeforeBootstrap ?? null,
            );
          },
          result: () => this.inspectBootstrap({
            processName: command.processName,
            bootstrapRunId: command.bootstrapRunId,
          }),
        });
      })();
    }
    if (command.kind === 'REFRESH_BOOTSTRAP') {
      return this.#refreshBootstrapCommand(command);
    }
    if (
      command.kind === 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION' ||
      command.kind === 'APPLY_SYNC_PROCESS_CONTRIBUTION' ||
      command.kind === 'APPLY_SYNC_FINALIZATION_CONTRIBUTION'
    ) {
      const contribution = this.domainContributions.get(
        `${command.kind}:${command.contribution}`,
      );
      if (contribution === undefined) {
        throw new SyncPersistenceCommandError(
          'MISSING_CONTRIBUTION',
          `No ${command.kind} contribution is registered as ` +
            command.contribution,
        );
      }
      if (!isSyncPersistenceContributionRegistration(contribution)) {
        throw new SyncPersistenceCommandError(
            'MISSING_CONTRIBUTION',
            'Sync contribution was not created by the contribution factory',
        );
      }
      if (
        contribution.kind !== command.kind ||
        contribution.name !== command.contribution
      ) {
        throw new SyncPersistenceCommandError(
          'MISSING_CONTRIBUTION',
          `Contribution ${contribution.name} cannot apply command ` +
            command.kind,
        );
      }
      return (async () => {
        let outcome;
        try {
          const execution = contribution.apply(command.input);
          if (
            typeof (execution as Partial<Generator>).next === 'function'
          ) {
            const iterator = execution as
              | Generator<
              SyncPersistenceContributionEffect,
              | SyncPersistenceContributionOutcome
              | Promise<SyncPersistenceContributionOutcome>,
              SyncPersistenceOccurrenceResult
              | SyncPersistenceDesireObservationResult
              | SyncPersistenceAbsentProjectionsResult
            >
              | AsyncGenerator<
              SyncPersistenceContributionEffect,
              SyncPersistenceContributionOutcome,
              SyncPersistenceOccurrenceResult
              | SyncPersistenceDesireObservationResult
              | SyncPersistenceAbsentProjectionsResult
            >;
            let step = await iterator.next();
            while (!step.done) {
              if (!isSyncPersistenceContributionEffect(step.value)) {
                throw new SyncPersistenceCommandError(
                  'CONTRIBUTION_FAILED',
                  `Sync contribution ${command.contribution} returned an ` +
                    'inapplicable effect',
                );
              }
              step = await iterator.next(this.#execute(
                commandForSyncPersistenceContributionEffect(step.value),
              ) as
                | SyncPersistenceOccurrenceResult
                | SyncPersistenceDesireObservationResult
                | SyncPersistenceAbsentProjectionsResult);
            }
            outcome = await step.value;
          } else {
            outcome = await execution;
          }
        } catch (error) {
          const message = syncStorageFailureMessage(error);
          throw new SyncPersistenceCommandError(
            'CONTRIBUTION_FAILED',
            message,
            { cause: error },
          );
        }
        if (
          typeof outcome.state !== 'string' ||
          outcome.state.trim().length === 0 ||
          typeof outcome.invariant !== 'object' ||
          outcome.invariant === null ||
          Array.isArray(outcome.invariant)
        ) {
          throw new SyncPersistenceCommandError(
            'CONTRIBUTION_FAILED',
            `Sync contribution ${command.contribution} returned an invalid ` +
              'durable outcome',
          );
        }
        if (outcome.effects?.recordSyncProcess !== undefined) {
          if (command.kind !== 'APPLY_SYNC_PROCESS_CONTRIBUTION') {
            throw new SyncPersistenceCommandError(
              'CONTRIBUTION_FAILED',
              `Sync contribution ${command.contribution} returned an ` +
                'inapplicable process effect',
            );
          }
          this.#execute({
            kind: 'RECORD_SYNC_PROCESS',
            ...outcome.effects.recordSyncProcess,
          });
          const evidence =
            this.getSyncProcessContributionEvidence(
              outcome.effects.recordSyncProcess.transactionId,
            );
          const processPayloadValue =
            outcome.effects.recordSyncProcess.payload;
          if (
            typeof processPayloadValue !== 'object' ||
            processPayloadValue === null ||
            Array.isArray(processPayloadValue)
          ) {
            throw new SyncPersistenceCommandError(
              'CONTRIBUTION_FAILED',
              `Sync contribution ${command.contribution} returned an ` +
                'invalid process effect payload',
            );
          }
          const processPayload =
            processPayloadValue as {
              syncRunId?: unknown;
              recordCount?: unknown;
              reviewCount?: unknown;
              processName?: unknown;
            };
          assertEngineSyncProcessContributionEvidence({
            outcome,
            effect: outcome.effects.recordSyncProcess,
            evidence,
            payload: processPayload,
          });
        }

        if (outcome.effects?.completeReconciliation !== undefined) {
          if (command.kind !== 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION') {
            throw new SyncPersistenceCommandError(
              'CONTRIBUTION_FAILED',
              `Sync contribution ${command.contribution} returned an ` +
                'inapplicable reconciliation effect',
            );
          }
          const effect = outcome.effects.completeReconciliation;
          this.#execute({
            kind: 'COMPLETE_RECONCILIATION',
            ...effect,
          });
          const evidence = this.getReconciliationContributionEvidence(
            effect.reconciliationRunId,
          );
          assertEngineReconciliationContributionEvidence({
            outcome,
            effect,
            evidence,
          });
        }
        return {
          ...this.genericResult(
            command.kind,
            'SYNC_CONTRIBUTION',
            command.occurrenceId,
            outcome.state,
            outcome.invariant,
          ),
          invariant: outcome.invariant,
        } satisfies SyncPersistenceContributionCommandResult;
      })();
    }
    if (command.kind === 'BEGIN_RECONCILIATION') {
      const storage = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).pollingReconciliation;
      const prerequisite = storage.loadPrerequisite({
        ...(command.pollingRunId === undefined
          ? {}
          : { pollingRunId: command.pollingRunId }),
        ...(command.syncRunId === undefined
          ? {}
          : { syncRunId: command.syncRunId }),
        systemId: command.sourceSystemId,
        entityId: command.entityId,
      });
      if (prerequisite instanceof Promise) {
        throw new Error(
          'Synchronous Reconciliation storage returned a Promise',
        );
      }
      const polling = prerequisite.kind === 'FOUND'
        ? prerequisite.value.polling
        : undefined;
      let pollingComplete = polling?.status === 'SUCCESS';
      if (pollingComplete && prerequisite.kind === 'FOUND') {
        try {
          assertEnginePersistedPollingEvidence({
            pollingRunId: polling!.pollingRunId,
            systemId: command.sourceSystemId,
            entityId: command.entityId,
            syncRunId: polling!.syncRunId ?? '',
            recordCount: polling!.recordCount,
            persisted: prerequisite.value.evidence,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const failed = storage.fail({
            pollingRunId: polling!.pollingRunId,
            errorMessage: message,
          });
          if (failed instanceof Promise) {
            throw new Error(
              'Synchronous Polling storage returned a Promise',
              { cause: error },
            );
          }
          pollingComplete = false;
        }
      }
      if (!pollingComplete) {
        const message = 'Reconciliation requires a complete source snapshot';
        this.#database.transaction(() => {
          const failed = storage.failReconciliation({
            reconciliationRunId: command.reconciliationRunId,
            sourceSystemId: command.sourceSystemId,
            targetSystemId: command.targetSystemId,
            entityId: command.entityId,
            message,
          });
          if (failed instanceof Promise) {
            throw new Error(
              'Synchronous Reconciliation storage returned a Promise',
            );
          }
        })();
        throw new SyncPersistenceCommandError(
          'INVALID_PHASE',
          `${message} for run ${command.reconciliationRunId}`,
        );
      }
      const begun = storage.beginReconciliation({
        reconciliationRunId: command.reconciliationRunId,
        sourceSystemId: command.sourceSystemId,
        targetSystemId: command.targetSystemId,
        entityId: command.entityId,
      });
      if (begun instanceof Promise) {
        throw new Error(
          'Synchronous Reconciliation storage returned a Promise',
        );
      }
      return this.reconciliationResult(
        command.kind,
        command.reconciliationRunId,
      );
    }
    if (command.kind === 'COMPLETE_RECONCILIATION') {
      const completed = getSelectedSyncStorageCapabilities(this.#persistence)
        .pollingReconciliation.completeReconciliation({
          reconciliationRunId: command.reconciliationRunId,
          result: command.result,
        });
      if (completed instanceof Promise) {
        throw new Error(
          'Synchronous Reconciliation storage returned a Promise',
        );
      }
      return this.reconciliationResult(
        command.kind,
        command.reconciliationRunId,
      );
    }
    if (command.kind === 'FAIL_RECONCILIATION') {
      const failed = getSelectedSyncStorageCapabilities(this.#persistence)
        .pollingReconciliation.failReconciliation({
          reconciliationRunId: command.reconciliationRunId,
          message: command.message,
        });
      if (failed instanceof Promise) {
        throw new Error(
          'Synchronous Reconciliation storage returned a Promise',
        );
      }
      return this.reconciliationResult(
        command.kind,
        command.reconciliationRunId,
      );
    }
    if (command.kind === 'SET_SYNC_PROCESS_PHASE') {
      const storage =
        getSelectedSyncStorageCapabilities(this.#persistence).syncOccurrence;
      const loaded = storage.load({ syncRunId: command.syncRunId });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      const activeRun = loaded.kind === 'FOUND' ? loaded.value : undefined;
      assertEngineSyncRunLease({
        syncRunId: command.syncRunId,
        phase: activeRun?.phase,
        leaseOwner: activeRun?.leaseOwner,
        leaseExpiresAt: activeRun?.leaseExpiresAt,
        completedAt: activeRun?.completedAt,
        expectedLeaseOwner: command.leaseOwner,
        ...(command.leaseFenceAt === undefined
          ? {}
          : { leaseFenceAt: command.leaseFenceAt }),
      });
      const completedPolling = command.phase === 'RECONCILING' &&
        command.pollingRunId !== undefined
        ? getSelectedSyncStorageCapabilities(
            this.#persistence,
          ).pollingReconciliation.isCompleteForPhase({
            pollingRunId: command.pollingRunId,
            syncRunId: command.syncRunId,
          })
        : false;
      if (completedPolling instanceof Promise) {
        throw new Error('Synchronous Polling storage returned a Promise');
      }
      const completedReconciliation =
        command.phase === 'ACTIONS_READY' &&
        command.pollingRunId !== undefined &&
        command.reconciliationRunId !== undefined
          ? getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).pollingReconciliation.isReconciliationCompleteForPhase({
              pollingRunId: command.pollingRunId,
              syncRunId: command.syncRunId,
              reconciliationRunId: command.reconciliationRunId,
            })
          : false;
      if (completedReconciliation instanceof Promise) {
        throw new Error(
          'Synchronous Reconciliation storage returned a Promise',
        );
      }
      assertEngineSyncOccurrenceTransition({
        syncRunId: command.syncRunId,
        currentPhase: activeRun.phase,
        requestedPhase: command.phase,
        pollingComplete: completedPolling,
        reconciliationComplete: completedReconciliation,
      });
      const claimed = storage.claimPhase({
        syncRunId: command.syncRunId,
        leaseOwner: command.leaseOwner,
        leaseFenceAt: command.leaseFenceAt ?? null,
        phase: command.phase,
      });
      if (claimed instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (claimed.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          command.leaseFenceAt === undefined ? 'INVALID_PHASE' : 'LEASE_LOST',
          `Sync Run ${command.syncRunId} lease is no longer active`,
        );
      }
      return this.syncRunResult(command.kind, command.syncRunId);
    }
    if (command.kind === 'COMPLETE_SYNC_CLAIM') {
      return this.completeSyncClaim(command);
    }
    if (command.kind === 'RECORD_SYNC_PROCESS') {
      const tar = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).syncTarMaterialization;
      const stored = command.createTrigger
        ? tar.materializeTrigger({
            transactionId: command.transactionId,
            sourceSystem: command.sourceSystem,
            eventType: command.eventType,
            sourceId: command.sourceId,
            rawPayload: command.payload,
            status: 'pending',
          })
        : tar.updateTriggerPayload({
            transactionId: command.transactionId,
            rawPayload: command.payload,
          });
      if (stored instanceof Promise) {
        throw new Error(
          'Synchronous SQLite TAR materialization returned a Promise',
        );
      }
      if (stored.kind === 'CONFLICT') {
        throw new Error(`Sync Process Trigger ${command.transactionId} is not pending`);
      }
      return this.genericResult(
        command.kind,
        'SYNC_PROCESS',
        command.transactionId,
        command.createTrigger ? 'RECORDED' : 'UPDATED',
      );
    }
    if (command.kind === 'COMPLETE_SYNC_PROCESS') {
      this.#persistence.completeSyncProcess({
        transactionId: command.transactionId,
      });
      return this.genericResult(
        command.kind,
        'SYNC_PROCESS',
        command.transactionId,
        'COMPLETED',
      );
    }
    if (command.kind === 'UPSERT_DESIRED_PROJECTION') {
      const upserted = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.upsertDesiredProjection({
        entityId: command.entityId,
        desired: command.desired,
      });
      if (upserted instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Desired Projection storage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'DESIRED_PROJECTION',
        `${command.entityId}:${command.desired.internalId}:` +
          command.desired.targetSystemId,
        upserted.kind === 'APPLIED' ? 'UPDATED' : 'UNCHANGED',
      );
    }
    if (command.kind === 'MARK_DESIRED_PROJECTIONS_ABSENT') {
      const stored = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.markDesiredProjectionsAbsent(command);
      if (stored instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Desired Absence storage returned a Promise',
        );
      }
      const authoritativeAbsences = [...stored];
      return {
        ...this.genericResult(
          command.kind,
          'DESIRED_PROJECTION',
          `${command.entityId}:${command.pollingRunId}`,
          'ABSENCES_RECORDED',
          authoritativeAbsences,
        ),
        kind: command.kind,
        absences: authoritativeAbsences,
      };
    }
    if (command.kind === 'FINALIZE_DESIRED_ABSENCE') {
      const finalized = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.finalizeDesiredAbsence(command);
      if (finalized instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Desired Absence storage returned a Promise',
        );
      }
      if (finalized.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Entity ${command.internalId} is not in a delivered-absence state`,
        );
      }
      const { hasActiveMappings } = finalized.value;
      return {
        ...this.genericResult(
          command.kind,
          'DESIRED_PROJECTION',
          `${command.entityId}:${command.internalId}:` +
            command.targetSystemId,
          'ABSENCE_FINALIZED',
          { hasActiveMappings },
        ),
        kind: command.kind,
        hasActiveMappings,
      };
    }
    if (command.kind === 'RECORD_DESIRE_OBSERVATION') {
      const result = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.recordDesireObservation(command.observation);
      if (result instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Desire Observation storage returned a Promise',
        );
      }
      return {
        ...this.genericResult(
          command.kind,
          'DESIRE_OBSERVATION',
          `${command.observation.entityId}:` +
            `${command.observation.internalId ?? ''}:` +
            `${command.observation.targetSystemId}`,
          result.accepted
            ? `GENERATION_${result.generation}`
            : `REJECTED_${result.generation}`,
          result,
        ),
        kind: command.kind,
        desireObservation: result,
      };
    }
    if (command.kind === 'LINK_ACTION_TO_DESIRE') {
      const linked = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).syncTarMaterialization.linkActionToDesire(command.identity);
      if (linked instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Action linkage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'ACTION_DESIRE',
        `${command.identity.transactionId}:${command.identity.actionIndex}`,
        `GENERATION_${command.identity.generation}`,
      );
    }
    if (command.kind === 'LINK_ACTION_TO_CURRENT_DESIRE') {
      const linked = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).syncTarMaterialization.linkActionToCurrentDesire(command);
      if (linked instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Action linkage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'ACTION_DESIRE',
        `${command.transactionId}:${command.actionIndex}`,
        'CURRENT_GENERATION',
      );
    }
    if (command.kind === 'UPSERT_RECONCILIATION_MAPPING') {
      const upserted = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.upsertReconciliationMapping(command);
      if (upserted instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Mapping storage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'RECONCILIATION_MAPPING',
        `${command.entityId}:${command.mapping.log.id}`,
        command.mapping.state,
      );
    }
    if (command.kind === 'REPLACE_RECONCILIATION_MAPPING') {
      const replaced = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.replaceMapping({
        entityId: command.entityId,
        internalId: command.internalId,
        systemId: command.log.system_id,
        externalId: command.log.external_id,
      });
      if (replaced instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Mapping storage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'RECONCILIATION_MAPPING',
        `${command.entityId}:${command.log.id}`,
        'MAPPED',
      );
    }
    if (
      command.kind === 'ARCHIVE_SUPERSEDED_RECONCILIATION_MAPPINGS'
    ) {
      const archived = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.archiveSupersededMappings(command);
      if (archived instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Mapping storage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'RECONCILIATION_MAPPING',
        `${command.entityId}:${command.logs.length}`,
        'ARCHIVED',
      );
    }
    if (command.kind === 'MARK_SYNC_LOGS_STATE') {
      const marked = getSelectedSyncStorageCapabilities(this.#persistence)
        .pollingReconciliation.markLogsState({
          logs: command.logs,
          state: command.state,
        });
      if (marked instanceof Promise) {
        throw new Error('Synchronous Reconciliation storage returned a Promise');
      }
      return this.genericResult(
        command.kind,
        'SYNC_LOG',
        command.logs.map(({ id }) => id).join(','),
        command.state,
      );
    }
    if (command.kind === 'REPLACE_MAPPING') {
      const replaced = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.replaceMapping(command);
      if (replaced instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Mapping storage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'MAPPING',
        `${command.entityId}:${command.systemId}:${command.externalId}`,
        'MAPPED',
      );
    }
    throw new Error(`Unsupported Sync persistence command ${command.kind}`);
  }

  async #refreshBootstrapCommand(
    command: RefreshSyncBootstrapCommand,
  ): Promise<SyncPersistenceBootstrapInspection> {
    const before = this.inspectBootstrap({
      processName: command.processName,
      bootstrapRunId: command.bootstrapRunId,
    });
    const latest = this.#persistence.getLatestSyncBootstrapRun(
      command.processName,
    );
    return executeEngineSyncBootstrapRefreshTransition({
      command,
      inspection: before,
      latestBootstrapRunId: latest?.id,
      contribution: this.contributions.bootstrapRefresh,
    }, {
      handoff: (report, complete) =>
        this.#database.transaction(() =>
          complete({
            inspection: () => this.inspectBootstrap({
              processName: command.processName,
              bootstrapRunId: command.bootstrapRunId,
            }),
            latestBootstrapRunId: () =>
              this.#persistence.getLatestSyncBootstrapRun(
                command.processName,
              )?.id,
            complete: (refreshed) => {
              this.#persistence.completeSyncBootstrap(refreshed);
            },
            result: (refreshed) => bootstrapRefreshInspection(
              this.inspectBootstrap({
                processName: command.processName,
                bootstrapRunId: command.bootstrapRunId,
              }),
              command,
              refreshed,
            ),
          })
        )(),
    });
  }

  private pollingResult(
    kind: InternalSyncPersistenceLifecycleCommand['kind'],
    pollingRunId: string,
  ): SyncPersistencePollingResult {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.load({ pollingRunId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Polling storage returned a Promise');
    }
    if (loaded.kind === 'MISSING') {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Polling run ${pollingRunId} was not found after command ${kind}`,
      );
    }
    return {
      kind,
      occurrenceType: 'POLLING_RUN',
      occurrenceId: loaded.value.pollingRunId,
      state: loaded.value.status,
      recordCount: loaded.value.recordCount,
      revision: createHash('sha256')
        .update(JSON.stringify(loaded.value))
        .digest('hex'),
    };
  }

  private reconciliationResult(
    kind: InternalSyncPersistenceLifecycleCommand['kind'],
    reconciliationRunId: string,
  ): SyncPersistenceOccurrenceResult {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.loadReconciliation({ reconciliationRunId });
    if (loaded instanceof Promise) {
      throw new Error(
        'Synchronous Reconciliation storage returned a Promise',
      );
    }
    if (loaded.kind === 'MISSING') {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Reconciliation run ${reconciliationRunId} was not found after ` +
          `command ${kind}`,
      );
    }
    return {
      kind,
      occurrenceType: 'RECONCILIATION_RUN',
      occurrenceId: loaded.value.reconciliationRunId,
      state: loaded.value.status,
      revision: createHash('sha256')
        .update(JSON.stringify(loaded.value))
        .digest('hex'),
    };
  }

  private syncRunResult(
    kind: SyncPersistenceOccurrenceResult['kind'],
    syncRunId: string,
  ): SyncPersistenceOccurrenceResult {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .syncOccurrence.load({ syncRunId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    if (loaded.kind === 'MISSING') {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Run ${syncRunId} was not found after command ${kind}`,
      );
    }
    return {
      kind,
      occurrenceType: 'SYNC_RUN',
      occurrenceId: syncRunId,
      state: loaded.value.phase,
      revision: createHash('sha256')
        .update(JSON.stringify(loaded.value))
        .digest('hex'),
    };
  }

  private genericResult(
    kind: InternalSyncPersistenceLifecycleCommand['kind'],
    occurrenceType: SyncPersistenceOccurrenceResult['occurrenceType'],
    occurrenceId: string,
    state: string,
    durableState: unknown = {},
  ): SyncPersistenceOccurrenceResult {
    return {
      kind,
      occurrenceType,
      occurrenceId,
      state,
      revision: createHash('sha256')
        .update(JSON.stringify({
          kind,
          occurrenceType,
          occurrenceId,
          state,
          durableState,
        }))
        .digest('hex'),
    };
  }
}

class SessionAppPersistenceOperations
implements AsyncAppPersistenceTransaction {
  private readonly engineTar: AsyncEngineTar;
  public readonly tar: AsyncPersistenceModule<TarPersistence>;
  public readonly sync: AsyncPersistenceModule<SyncPersistenceModule>;

  public constructor(
    private readonly persistence: AppPersistence,
    private readonly transactionDatabase?: AsyncEntityPersistenceDatabase,
  ) {
    this.tar = asAsyncPersistenceModule(persistence.tar);
    this.sync = asAsyncPersistenceModule(persistence.sync);
    registerAsyncEngineIdentityState(this, {
      effects: this.engineIdentityPersistenceEffects(),
    });
    registerAsyncEngineSyncLifecycle(this, {
      effects:
        createAsyncEngineSyncLifecyclePersistenceEffects(this.sync),
    });
    registerAsyncEngineRetention(this, {
      effects: () =>
        createAsyncSqliteEngineRetentionPersistenceEffects(
          this.persistence.engineRetentionPersistenceEffects(),
        ),
    });
    registerSelectedSyncStorageCapabilities(
      this,
      createSqliteSyncStorageCapabilities(this.persistence),
    );
    this.engineTar = registerAsyncEngineTar(this, {
      transaction: (operation) => this.runEngineTarTransaction((storage) =>
        operation(storage)),
    });
  }

  private engineIdentityPersistenceEffects(
  ): AsyncEngineIdentityPersistenceEffects {
    if (
      this.transactionDatabase === undefined &&
      !isDatabaseConnection(this.persistence)
    ) {
      throw new Error(
        'SQLite Engine identity state requires a database connection',
      );
    }
    return {
      loadCanonicalIdentityCandidates: (input) =>
        this.loadCanonicalIdentityCandidates(input),
      loadTargetMappingCandidates: (input) =>
        this.loadTargetMappingCandidates(input),
      loadMappedTargetCandidates: (input) =>
        this.loadMappedTargetCandidates(input),
      mappingPersistence: this.transactionDatabase === undefined
        ? sqliteSyncMappingPersistenceEffects(
            this.persistence as DatabaseConnection,
          )
        : sqliteAsyncMappingPersistenceEffects(this.transactionDatabase),
      persistDeliveredProjection: (input) =>
        this.persistDeliveredProjection(input),
      loadDesiredProjectionState: (input) =>
        this.loadDesiredProjectionState(
          input.entityId,
          input.internalId,
          input.targetSystemId,
        ),
      persistDesiredProjection: (input) =>
        this.persistDesiredProjection(input),
    };
  }

  protected runEngineTarTransaction<Result>(
    operation: (storage: EngineTarStorage) => Promise<Result>,
  ): Promise<Result> {
    return asyncPersistenceOperation(() => operation(this.engineTarStorage()));
  }

  protected engineTarStorage(): EngineTarStorage {
    return createEngineTarPersistenceEffects(this.tar, {
      isActionEligibleForDelivery: (actionId) =>
        this.sync.isActionEligibleForDelivery(actionId),
      updateDeliveryStatus: (transactionId) =>
        this.sync.updateDeliveryStatus(transactionId),
      completeTriggerProcessing: (input) =>
        this.sync.completeTriggerProcessing(input),
      claimWebhookDeduplication: (
        sourceSystem,
        sourceId,
        expiresBefore,
      ) => asyncPersistenceOperation(() =>
        claimSqliteWebhookDeduplication(
          this.persistence,
          sourceSystem,
          sourceId,
          expiresBefore,
        )),
    });
  }

  public transaction<Result>(
    operation: (
      transaction: AsyncAppPersistenceTransaction,
    ) => Promise<Result>,
  ): Promise<Result> {
    if (this.transactionDatabase === undefined) {
      throw new Error(
        'Async transaction adapter is not configured',
      );
    }
    return operation(this);
  }

  public execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    if (this.transactionDatabase === undefined) {
      throw new Error('Async transaction execute adapter is not configured');
    }
    return this.transactionDatabase.execute<Row>(sql, parameters);
  }

  public resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): Promise<string | undefined> {
    return getAsyncEngineIdentityState(this).resolveCanonicalIdentity({
      entityId,
      systemId,
      externalId,
    });
  }

  public resolveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<string | undefined> {
    return getAsyncEngineIdentityState(this).resolveTargetMapping({
      entityId,
      internalId,
      targetSystemId: targetSystem,
    });
  }

  public getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<{
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined> {
    return getAsyncEngineIdentityState(this).loadMappedTargetState({
      entityId,
      internalId,
      targetSystemId: targetSystem,
    });
  }

  public loadCanonicalIdentityCandidates(
    input: ResolveCanonicalIdentityInput,
  ): Promise<readonly EngineCanonicalIdentityCandidate[]> {
    return asyncPersistenceOperation(() =>
      this.persistence.loadCanonicalIdentityCandidates(input));
  }

  public loadTargetMappingCandidates(
    input: ResolveTargetMappingInput,
  ): Promise<readonly EngineTargetMappingCandidate[]> {
    return asyncPersistenceOperation(() =>
      this.persistence.loadTargetMappingCandidates(input));
  }

  public loadMappedTargetCandidates(
    input: LoadMappedTargetStateInput,
  ): Promise<readonly EngineMappedTargetCandidate[]> {
    return asyncPersistenceOperation(() =>
      this.persistence.loadMappedTargetCandidates(input));
  }

  public replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void> {
    return getAsyncEngineIdentityState(this).replaceMapping({
      entityId,
      internalId,
      systemId: targetSystem,
      externalId,
    });
  }

  public updateDeliveredProjection(
    entityId: string,
    internalId: string,
    targetSystem: string,
    projection: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    return getAsyncEngineIdentityState(this).recordDeliveredProjection({
      entityId,
      internalId,
      targetSystemId: targetSystem,
      projection,
    });
  }

  public persistDeliveredProjection(
    input: PersistDeliveredProjectionInput,
  ): Promise<void> {
    return asyncPersistenceOperation(() =>
      this.persistence.persistDeliveredProjection(input));
  }

  public archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<void> {
    return getAsyncEngineIdentityState(this).archiveMapping({
      entityId,
      internalId,
      systemId: targetSystem,
    });
  }

  public archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void> {
    return getAsyncEngineIdentityState(this).archiveMappingByExternalId({
      entityId,
      systemId: targetSystem,
      externalId,
    });
  }

  public loadDesiredProjectionState(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ) {
    return asyncPersistenceOperation(() =>
      this.persistence.loadDesiredProjectionState(
        entityId,
        internalId,
        targetSystem,
      ));
  }

  public persistDesiredProjection(
    input: Parameters<SqliteAppPersistence['persistDesiredProjection']>[0],
  ): Promise<void> {
    return asyncPersistenceOperation(() =>
      this.persistence.persistDesiredProjection(input));
  }

  public deleteExpiredRecords(retentionDays: number): Promise<number> {
    return getAsyncEngineRetention(this).cleanupTar({
      tarRetentionDays: retentionDays,
      syncRetentionDays: retentionDays,
    });
  }

  public deleteExpiredSyncRecords(retentionDays: number): Promise<number> {
    return getAsyncEngineRetention(this).cleanupSync({
      tarRetentionDays: retentionDays,
      syncRetentionDays: retentionDays,
    });
  }

  public getSyncObservability(): Promise<SyncObservability> {
    return asyncPersistenceOperation(() =>
      this.persistence.getSyncObservability());
  }
}

class SessionAppPersistence
  extends SessionAppPersistenceOperations
  implements AsyncAppPersistence {
  public readonly driver: AsyncAppPersistenceSession['dialect'];
  #closed = false;
  private readonly transactionSession: AsyncAppPersistenceSession;

  public constructor(
    private readonly session: AsyncAppPersistenceSession,
    persistence: AppPersistence,
  ) {
    super(persistence);
    this.driver = session.dialect;
    this.transactionSession = session instanceof
        SqliteAsyncAppPersistenceSession
      ? session
      : isDatabaseConnection(persistence)
        ? new SqliteAsyncAppPersistenceSession(persistence)
        : session;
  }

  public get open(): boolean {
    return !this.#closed && this.sessionPersistence.open;
  }

  protected runEngineTarTransaction<Result>(
    operation: (storage: EngineTarStorage) => Promise<Result>,
  ): Promise<Result> {
    return this.transactionSession.transaction((transaction) => {
      const operations = new SessionAppPersistenceOperations(
        this.sessionPersistence,
        transaction,
      );
      return operation(operations.engineTarStorage());
    });
  }

  public transaction<Result>(
    operation: (
      transaction: AsyncAppPersistenceTransaction,
    ) => Promise<Result>,
  ): Promise<Result> {
    return this.transactionSession.transaction((transaction) => {
      const operations = new SessionAppPersistenceOperations(
        this.sessionPersistence,
        transaction,
      );
      return operation(operations);
    });
  }

  public execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    return this.session.execute<Row>(sql, parameters);
  }

  public migrate(
    contribution: AsyncEntityPersistenceContribution,
    registry?: unknown,
  ): Promise<void> {
    return runAsyncEntityPersistenceMigrations(
      this.session,
      contribution,
      registry,
    );
  }

  public async checkHealth(): Promise<{
    dialect: AsyncAppPersistenceSession['dialect'];
    healthy: true;
  }> {
    return this.session.health();
  }

  public async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    try {
      await this.transactionSession.close();
      if (this.transactionSession !== this.session) {
        await this.session.close();
      }
    } finally {
      if (this.sessionPersistence.open) {
        this.sessionPersistence.close();
      }
    }
  }

  private get sessionPersistence(): AppPersistence {
    return this.persistence;
  }
}

function isDatabaseConnection(
  persistence: DatabaseConnectionPort,
): persistence is DatabaseConnection {
  return (
    'prepare' in persistence &&
    typeof persistence.prepare === 'function' &&
    'exec' in persistence &&
    typeof persistence.exec === 'function'
  );
}

function sqliteSyncMappingPersistenceEffects(
  database: DatabaseConnection,
): SyncEngineMappingPersistenceEffects {
  return {
    mode: 'sync',
    transaction: (operation) => database.transaction(() => {
      operation({
        loadActiveMappings: (input) => {
          return database.prepare(`
            SELECT id, internal_id AS internalId, external_id AS externalId
            FROM mappings
            WHERE entity_id = ?
              AND system_id = ?
              AND (internal_id = ? OR external_id = ?)
              AND state = 'MAPPED'
          `).all(
            input.entityId,
            input.systemId,
            input.internalId,
            input.externalId,
          ) as Array<{
            id: string;
            internalId: string;
            externalId: string;
          }>;
        },
        loadActiveMappingsForArchival: (input) => {
          const byCanonicalReference = 'internalId' in input;
          return database.prepare(`
            SELECT id, internal_id AS internalId, external_id AS externalId
            FROM mappings
            WHERE entity_id = ?
              AND system_id = ?
              AND ${byCanonicalReference ? 'internal_id' : 'external_id'} = ?
              AND state = 'MAPPED'
          `).all(
            input.entityId,
            input.systemId,
            byCanonicalReference ? input.internalId : input.externalId,
          ) as Array<{
            id: string;
            internalId: string;
            externalId: string;
          }>;
        },
        archiveMappings: (mappingIds) => {
          const archive = database.prepare(`
            UPDATE mappings
            SET
              state = 'ARCHIVED',
              updated_at = CURRENT_TIMESTAMP,
              archived_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `);
          for (const mappingId of mappingIds) {
            archive.run(mappingId);
          }
        },
        loadInactiveMapping: (input) => {
          return database.prepare(`
            SELECT id
            FROM mappings
            WHERE entity_id = ?
              AND system_id = ?
              AND internal_id = ?
              AND external_id = ?
              AND state <> 'MAPPED'
            LIMIT 1
          `).get(
            input.entityId,
            input.systemId,
            input.internalId,
            input.externalId,
          ) as { id: string } | undefined;
        },
        reactivateMapping: (mappingId) => {
          database.prepare(`
            UPDATE mappings
            SET state = 'MAPPED',
                updated_at = CURRENT_TIMESTAMP,
                archived_at = NULL
            WHERE id = ?
          `).run(mappingId);
        },
        insertMapping: (input) => {
          database.prepare(`
            INSERT INTO mappings (
              id, entity_id, system_id, internal_id, external_id, state
            ) VALUES (?, ?, ?, ?, ?, 'MAPPED')
          `).run(
            randomUUID(),
            input.entityId,
            input.systemId,
            input.internalId,
            input.externalId,
          );
        },
      });
    })(),
  };
}

function sqliteAsyncMappingPersistenceEffects(
  database: AsyncEntityPersistenceDatabase,
): AsyncEngineMappingPersistenceEffects {
  return {
    mode: 'async',
    transaction: (operation) => operation({
      loadActiveMappings: async (input) => {
        const rows = (await database.execute<{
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
        `, [
          input.entityId,
          input.systemId,
          input.internalId,
          input.externalId,
        ])).rows;
        return rows.map((row) => ({
          id: row.id,
          internalId: row.internal_id,
          externalId: row.external_id,
        }));
      },
      loadActiveMappingsForArchival: async (input) => {
        const byCanonicalReference = 'internalId' in input;
        const rows = (await database.execute<{
          id: string;
          internal_id: string;
          external_id: string;
        }>(`
          SELECT id, internal_id, external_id
          FROM mappings
          WHERE entity_id = ?
            AND system_id = ?
            AND ${byCanonicalReference ? 'internal_id' : 'external_id'} = ?
            AND state = 'MAPPED'
        `, [
          input.entityId,
          input.systemId,
          byCanonicalReference ? input.internalId : input.externalId,
        ])).rows;
        return rows.map((row) => ({
          id: row.id,
          internalId: row.internal_id,
          externalId: row.external_id,
        }));
      },
      archiveMappings: async (mappingIds) => {
        for (const mappingId of mappingIds) {
          await database.execute(`
            UPDATE mappings
            SET
              state = 'ARCHIVED',
              updated_at = CURRENT_TIMESTAMP,
              archived_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `, [mappingId]);
        }
      },
      loadInactiveMapping: async (input) => {
        return (await database.execute<{ id: string }>(`
          SELECT id
          FROM mappings
          WHERE entity_id = ?
            AND system_id = ?
            AND internal_id = ?
            AND external_id = ?
            AND state <> 'MAPPED'
          LIMIT 1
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
          WHERE id = ?
        `, [mappingId]);
      },
      insertMapping: async (input) => {
        await database.execute(`
          INSERT INTO mappings (
            id, entity_id, system_id, internal_id, external_id, state
          ) VALUES (?, ?, ?, ?, ?, 'MAPPED')
        `, [
          randomUUID(),
          input.entityId,
          input.systemId,
          input.internalId,
          input.externalId,
        ]);
      },
    }),
  };
}

class SqliteAsyncAppPersistenceSession
  implements AsyncAppPersistenceSession {
  public readonly dialect = 'sqlite' as const;
  #tail: Promise<void> = Promise.resolve();

  public constructor(private readonly persistence: DatabaseConnection) {}

  public async execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    return this.executeNow<Row>(sql, parameters);
  }

  private executeNow<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[],
  ): { rows: Row[]; affectedRows: number } {
    const statement = this.persistence.prepare(sql);
    if (/^\s*(?:SELECT|PRAGMA|WITH)\b/iu.test(sql)) {
      return {
        rows: statement.all(...parameters) as Row[],
        affectedRows: 0,
      };
    }
    const result = statement.run(...parameters);
    return {
      rows: [],
      affectedRows: result.changes,
    };
  }

  public async transaction<Result>(
    operation: (
      transaction: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result> {
    const active = activeSqliteTransactions.get(this.persistence);
    if (active !== undefined) {
      return operation(active);
    }
    return this.enqueueTransaction(async () => {
      this.persistence.exec('BEGIN IMMEDIATE');
      const transaction: AsyncEntityPersistenceSession = {
        dialect: this.dialect,
        execute: async (sql, parameters = []) =>
          this.executeNow(sql, parameters),
        transaction: (nested) => nested(transaction),
      };
      activeSqliteTransactions.set(this.persistence, transaction);
      try {
        const result = await operation(transaction);
        this.persistence.exec('COMMIT');
        return result;
      } catch (error) {
        this.persistence.exec('ROLLBACK');
        throw error;
      } finally {
        activeSqliteTransactions.delete(this.persistence);
      }
    });
  }

  public async health(): Promise<{
    dialect: 'sqlite';
    healthy: true;
  }> {
    this.persistence.checkHealth();
    return { dialect: 'sqlite', healthy: true };
  }

  public async close(): Promise<void> {
    await this.#tail;
    this.persistence.close();
  }

  private enqueueTransaction<Result>(
    operation: () => Result | Promise<Result>,
  ): Promise<Result> {
    const result = this.#tail.then(operation);
    this.#tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

const activeSqliteTransactions = new WeakMap<
  DatabaseConnection,
  AsyncEntityPersistenceSession
>();

function claimSqliteWebhookDeduplication(
  persistence: AppPersistence,
  sourceSystem: string,
  sourceId: string,
  expiresBefore: string,
): boolean {
  const internal = persistence as AppPersistence & {
    claimWebhookDeduplication?(
      sourceSystem: string,
      sourceId: string,
      expiresBefore: string,
    ): boolean;
  };
  if (internal.claimWebhookDeduplication !== undefined) {
    return internal.claimWebhookDeduplication(
      sourceSystem,
      sourceId,
      expiresBefore,
    );
  }
  throw new Error('SQLite persistence does not support atomic webhook acceptance');
}

function createSqliteSyncStorageCapabilities(
  persistence: SqliteAppPersistence,
): SyncStorageCapabilities {
  if (!isDatabaseConnection(persistence)) {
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
                `).get(input.processName)
              : persistence.prepare(`
                  SELECT *
                  FROM sync_bootstrap_runs
                  WHERE id = ?
                `).get(input.bootstrapRunId)
          ) as {
            id: string;
            process_name: string;
            status: SyncBootstrapStorageRun['status'];
            sync_run_id: string;
            started_at: string;
            completed_at: string | null;
            error_message: string | null;
            source_system_id: string;
            target_system_id: string | null;
            entity_id: string | null;
            source_polling_run_id: string | null;
            target_polling_run_id: string | null;
            schedule_was_enabled: number | null;
            delivery_status: 'PENDING' | 'SUCCESS' | 'FAILED' | null;
            report: string | null;
          } | undefined;
          if (run === undefined) return syncStorageSnapshot(undefined);
          const reviewCases = persistence.prepare(`
            SELECT id, bootstrap_run_id, system_id, external_id, reason,
                   outcome, state, candidate_ids, snapshot_status, proposal,
                   updated_at
            FROM sync_bootstrap_review_cases
            WHERE bootstrap_run_id = ?
            ORDER BY id
          `).all(run.id).map((reviewCase) =>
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
          `).all(input.bootstrapRunId).map((outcome) =>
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
          `).all(input.bootstrapRunId).map((reviewCase) =>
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
          `).all(input.bootstrapRunId).map((review) => ({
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
          `).all(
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
            `).all(bootstrapRunId).map((reviewCase) => ({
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
            `).get(bootstrapRunId) as
              | {
                  source_system_id: string;
                  target_system_id: string;
                  entity_id: string;
                  source_polling_run_id: string;
                  target_polling_run_id: string;
                }
              | undefined;
            if (run === undefined) return syncStorageSnapshot(undefined);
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
                `).all(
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
                `).all(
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
            `).all(bootstrapRunId).map((outcome) => ({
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
    syncTarMaterialization: {
      isActionEligibleForDelivery: ({ actionId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'syncTarMaterialization',
            name: 'isActionEligibleForDelivery',
          },
          execute: () => persistence.isActionEligibleForDelivery(actionId),
        }),
      loadDelivery: ({ transactionId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'syncTarMaterialization',
            name: 'loadDelivery',
          },
          execute: () => {
            const actions = persistence.prepare(`
              SELECT COUNT(*) AS total,
                     SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END)
                       AS success,
                     SUM(CASE WHEN status = 'FAILED'
                              THEN 1 ELSE 0 END) AS failed,
                     MAX(CASE WHEN status = 'FAILED'
                              THEN delivery_error END) AS delivery_error
              FROM actions
              WHERE transaction_id = ?
            `).get(transactionId) as {
              total: number;
              success: number | null;
              failed: number | null;
              delivery_error: string | null;
            };
            const trigger = persistence.prepare(`
              SELECT triggers.status AS trigger_status,
                     SUM(CASE WHEN actions.status IN ('PENDING', 'PROCESSING')
                              THEN 1 ELSE 0 END) AS pending
              FROM triggers
              LEFT JOIN actions ON actions.transaction_id = triggers.id
              WHERE triggers.id = ?
              GROUP BY triggers.id
            `).get(transactionId) as {
              trigger_status: string;
              pending: number | null;
            } | undefined;
            return {
              actionCount: actions.total,
              successCount: actions.success ?? 0,
              failedCount: actions.failed ?? 0,
              triggerStatus: trigger?.trigger_status,
              pendingCount: trigger?.pending ?? 0,
              deliveryError: actions.delivery_error,
            };
          },
        }),
      updateTriggerDeliveryStatus: ({ transactionId, status }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'syncTarMaterialization',
            name: 'updateTriggerDeliveryStatus',
          },
          execute: (operation) => syncStorageMutationOutcome({
            operation,
            affectedRows: persistence.prepare(`
              UPDATE triggers SET status = ? WHERE id = ?
            `).run(status, transactionId).changes,
            expectedRows: 1,
          }),
        }),
      load: ({ transactionId }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncTarMaterialization',
          name: 'load',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT id, status, raw_payload
            FROM triggers
            WHERE id = ?
          `).get<{
            id: string;
            status: string;
            raw_payload: string;
          }>(transactionId);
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
          dialect: 'sqlite',
          capability: 'syncTarMaterialization',
          name: 'complete',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE triggers
            SET status = 'processed'
            WHERE id = ?
          `).run(transactionId).changes,
          expectedRows: 1,
        }),
      }),
      materializeTrigger: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncTarMaterialization',
          name: 'materializeTrigger',
        },
        execute: (storageOperation) => {
          const serializedPayload = JSON.stringify(effect.rawPayload);
          const result = effect.status === 'pending'
            ? persistence.prepare(`
                INSERT INTO triggers (
                  id, source_system, event_type, source_id, raw_payload,
                  status
                ) VALUES (?, ?, ?, ?, ?, 'pending')
                ON CONFLICT(id) DO UPDATE SET
                  raw_payload = excluded.raw_payload
              `).run(
                effect.transactionId,
                effect.sourceSystem,
                effect.eventType,
                effect.sourceId,
                serializedPayload,
              )
            : persistence.prepare(`
                INSERT INTO triggers (
                  id, source_system, event_type, source_id, raw_payload,
                  status
                ) VALUES (?, ?, ?, ?, ?, 'processed')
                ON CONFLICT(id) DO UPDATE SET
                  source_system = excluded.source_system,
                  event_type = excluded.event_type,
                  source_id = excluded.source_id,
                  raw_payload = excluded.raw_payload,
                  status = 'processed'
              `).run(
                effect.transactionId,
                effect.sourceSystem,
                effect.eventType,
                effect.sourceId,
                serializedPayload,
              );
          return syncStorageMutationOutcome({
            operation: storageOperation,
            affectedRows: result.changes,
            expectedRows: 1,
          });
        },
      }),
      updateTriggerPayload: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncTarMaterialization',
          name: 'updateTriggerPayload',
        },
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE triggers
            SET raw_payload = ?
            WHERE id = ? AND status = 'pending'
          `).run(JSON.stringify(effect.rawPayload), effect.transactionId).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      materializeAction: ({ transactionId, actionIndex, action }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'syncTarMaterialization',
            name: 'materializeAction',
          },
          execute: () => persistence.tar.logAction(
            transactionId,
            actionIndex,
            action.targetSystem,
            action.transformedPayload,
            action.operation,
            action.targetId,
            action.mappingIntent,
            action.dependencyActionIndexes,
          ),
        }),
      linkActionToDesire: (identity) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncTarMaterialization',
          name: 'linkActionToDesire',
        },
        execute: () => {
          persistence.linkActionToDesire(identity);
          return { kind: 'APPLIED', affectedRows: 1 } as const;
        },
      }),
      linkActionToCurrentDesire: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncTarMaterialization',
          name: 'linkActionToCurrentDesire',
        },
        execute: () => {
          const linked = persistence.linkActionToCurrentDesire(
            effect.transactionId,
            effect.actionIndex,
            effect.entityId,
            effect.internalId,
            effect.targetSystemId,
          );
          return linked
            ? { kind: 'APPLIED', affectedRows: 1 } as const
            : { kind: 'NO_CHANGE', affectedRows: 0 } as const;
        },
      }),
      resetDeliveryError: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncTarMaterialization',
          name: 'resetDeliveryError',
        },
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_runs
            SET delivery_status = ?, delivery_error = NULL
            WHERE id = ?
          `).run(
            effect.deliveryStatus,
            effect.transactionId,
          ).changes,
          expectedRows: 1,
        }),
      }),
    },
  };
}

interface SqliteOccurrenceStorageRow extends Record<string, unknown> {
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

interface SqlitePollingStorageRow extends Record<string, unknown> {
  readonly id: string;
  readonly status: string;
  readonly record_count: number;
  readonly completed_at: string | null;
  readonly error_message: string | null;
  readonly sync_run_id: string | null;
  readonly system_id: string;
  readonly entity_id: string;
}

interface SqliteReconciliationStorageRow extends Record<string, unknown> {
  readonly status: string;
  readonly completed_at: string | null;
  readonly matched_count: number;
  readonly unmapped_count: number;
  readonly pending_manual_review_count: number;
  readonly policy_satisfied: number | null;
  readonly status_message: string | null;
}

function sqlitePollingStorage(
  row: SqlitePollingStorageRow,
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

function sqlitePollingEvidence(
  persistence: Pick<SqliteAppPersistence, 'prepare'>,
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

function sqliteReconciliationStorage(
  reconciliationRunId: string,
  row: SqliteReconciliationStorageRow,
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
    statusMessage: row.status_message,
  };
}

function runSyncPersistenceOperation<Result>(
  operation:
    import('../contracts/sync-persistence.js').SyncPersistenceOperation,
  execute: () => Result,
): Result {
  try {
    return execute();
  } catch (error) {
    if (
      error instanceof SyncPersistenceCommandError ||
      error instanceof SyncPersistenceOperationError
    ) {
      throw error;
    }
    throw new SyncPersistenceOperationError(operation, { cause: error });
  }
}

function sqliteOccurrenceStorage(
  row: SqliteOccurrenceStorageRow,
): import('./sync-storage-capabilities.js').SyncOccurrenceStorageSnapshot {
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
}

function sqliteSyncRunInspection(
  row: import('./sync-storage-capabilities.js').SyncOccurrenceStorageSnapshot,
): SyncRunInspection {
  return {
    id: row.syncRunId,
    processName: row.processName,
    scheduledOccurrenceAt: row.scheduledOccurrenceAt,
    triggerId: row.triggerId,
    phase: row.phase as SyncRunInspection['phase'],
    attempts: row.attempts,
    leaseOwner: row.leaseOwner,
    leaseExpiresAt: row.leaseExpiresAt,
    completedAt: row.completedAt,
    errorMessage: row.errorMessage,
  };
}

function sqliteSyncRunClaim(
  row: import('./sync-storage-capabilities.js').SyncOccurrenceStorageSnapshot,
): SyncRunClaim {
  if (row.leaseOwner === null || row.leaseExpiresAt === null) {
    throw new SyncPersistenceCommandError(
      'CORRUPT_STATE',
      `Sync Run ${row.syncRunId} was claimed without a lease`,
    );
  }
  return {
    id: row.syncRunId,
    processName: row.processName,
    scheduledOccurrenceAt: row.scheduledOccurrenceAt,
    triggerId: row.triggerId,
    phase: row.phase as SyncRunClaim['phase'],
    attempts: row.attempts,
    leaseOwner: row.leaseOwner,
    leaseExpiresAt: row.leaseExpiresAt,
  };
}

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

function asAsyncPersistenceModule<Module extends object>(
  module: Module,
): AsyncPersistenceModule<Module> {
  return new Proxy(Object.create(null) as object, {
    get: (_target, property) => {
      const value = Reflect.get(module, property);
      if (typeof value !== 'function') return value;
      return (...parameters: unknown[]) =>
        asyncPersistenceOperation(() =>
          Reflect.apply(value, module, parameters));
    },
  }) as AsyncPersistenceModule<Module>;
}

function asyncPersistenceOperation<Result>(
  operation: () => Result | Promise<Result>,
): Promise<Awaited<Result>> {
  return Promise.resolve().then(operation);
}

function createAsyncSqliteEngineRetentionPersistenceEffects(
  effects: SyncEngineRetentionPersistenceEffects,
): AsyncEngineRetentionPersistenceEffects {
  return {
    mode: 'async',
    tar: {
      transaction: (operation) => asyncPersistenceOperation(() =>
        effects.tar.transaction(operation)),
    },
    sync: {
      transaction: (operation) => asyncPersistenceOperation(() =>
        effects.sync.transaction(operation)),
    },
  };
}

function deleteSqliteRetentionIds(
  ids: readonly string[],
  deleteBatch: (ids: readonly string[], placeholders: string) => number,
): number {
  let deleted = 0;
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    deleted += deleteBatch(
      batch,
      batch.map(() => '?').join(', '),
    );
  }
  return deleted;
}

class SqliteAppPersistence implements AppPersistence, SyncPersistenceStorage {
  public readonly driver = 'sqlite';
  public readonly tar: TarPersistence;
  public readonly sync: SyncPersistenceModule;
  public readonly syncContext: SyncPersistenceContributionContext;

  public constructor(
    private readonly database: Database.Database,
    entityPersistence: AsyncEntityPersistenceContribution =
      emptyAsyncEntityPersistenceContribution,
    syncContributions: SyncPersistenceContributionsProvider = {},
  ) {
    const repository = new SqliteTarRepository();
    this.tar = {
      loadTriggerStatus: (transactionId) =>
        repository.loadTriggerStatus(database, transactionId),
      listPendingTriggers: (staleBefore, limit) =>
        repository.listPendingTriggers(database, staleBefore, limit),
      loadResult: (transactionId, actionIndex) =>
        repository.loadResult(database, transactionId, actionIndex),
      logTrigger: (
        transactionId,
        sourceSystem,
        eventType,
        sourceId,
        rawPayload,
      ) => repository.logTrigger(
        database,
        transactionId,
        sourceSystem,
        eventType,
        sourceId,
        rawPayload,
      ),
      logAction: (
        transactionId,
        actionIndex,
        targetSystem,
        transformedPayload,
        operation,
        targetId,
        mappingIntent,
        dependencyActionIndexes,
      ) => repository.logAction(
        database,
        transactionId,
        actionIndex,
        targetSystem,
        transformedPayload,
        operation,
        targetId,
        mappingIntent,
        dependencyActionIndexes,
      ),
      listPendingActions: (staleBefore, limit) =>
        repository.listPendingActions(database, staleBefore, limit),
      listActionStatuses: (transactionId) =>
        repository.listActionStatuses(database, transactionId),
      claimAction: (actionId) =>
        repository.claimAction(database, actionId),
      loadAction: (actionId) => repository.loadAction(database, actionId),
      recordDeliveryAttempt: (record) =>
        repository.recordDeliveryAttempt(database, record),
      logResult: (
        transactionId,
        actionIndex,
        httpStatus,
        responsePayload,
        status,
        message,
      ) => repository.logResult(
        database,
        transactionId,
        actionIndex,
        httpStatus,
        responsePayload,
        status,
        message,
      ),
      updateActionFromOutcome: (record) =>
        repository.updateActionFromOutcome(database, record),
      updateActionStatus: (transactionId, actionIndex, status, error) =>
        repository.updateActionStatus(
          database,
          transactionId,
          actionIndex,
          status,
          error,
        ),
      claimTrigger: (transactionId, staleBefore) =>
        repository.claimTrigger(database, transactionId, staleBefore),
      updateTriggerStatus: (transactionId, status, error) =>
        repository.updateTriggerStatus(
          database,
          transactionId,
          status,
          error,
        ),
    };
    registerSyncEngineTar(this, {
      transaction: (operation) => this.database.transaction(() =>
        operation(createEngineTarPersistenceEffects(this.tar, {
          isActionEligibleForDelivery: (actionId) =>
            this.sync.isActionEligibleForDelivery(actionId),
          updateDeliveryStatus: (transactionId) =>
            this.sync.updateDeliveryStatus(transactionId),
          completeTriggerProcessing: (input) =>
            this.sync.completeTriggerProcessing(input),
          claimWebhookDeduplication: (
            sourceSystem,
            sourceId,
            expiresBefore,
          ) => this.claimWebhookDeduplication(
            sourceSystem,
            sourceId,
            expiresBefore,
          ),
        })))(),
    });
    registerSyncEngineIdentityState(this, {
      effects: {
        loadCanonicalIdentityCandidates: (input) =>
          this.loadCanonicalIdentityCandidates(input),
        loadTargetMappingCandidates: (input) =>
          this.loadTargetMappingCandidates(input),
        loadMappedTargetCandidates: (input) =>
          this.loadMappedTargetCandidates(input),
        mappingPersistence: sqliteSyncMappingPersistenceEffects(
          this.database,
        ),
        persistDeliveredProjection: (input) =>
          this.persistDeliveredProjection(input),
        loadDesiredProjectionState: (input) =>
          this.loadDesiredProjectionState(
            input.entityId,
            input.internalId,
            input.targetSystemId,
          ),
        persistDesiredProjection: (input) =>
          this.persistDesiredProjection(input),
      },
    });
    this.sync = new SqliteSyncPersistenceModule(
      database,
      this,
      entityPersistence,
      syncContributions,
    );
    registerSelectedSyncStorageCapabilities(
      this,
      createSqliteSyncStorageCapabilities(this),
    );
    registerSyncEngineSyncLifecycle(this, {
      effects: createSyncEngineSyncLifecyclePersistenceEffects(this.sync),
    });
    registerSyncEngineRetention(this, {
      effects: () => this.engineRetentionPersistenceEffects(),
    });
    this.syncContext = {
      sync: this.sync,
      entities: new EntityPersistenceRegistry(entityPersistence).bind(
        new SqliteAsyncAppPersistenceSession(this),
      ),
    };
  }

  public get open(): boolean {
    return this.database.open;
  }

  public prepare(sql: string): PersistenceStatement {
    const statement = this.database.prepare(sql);
    return {
      run: (...parameters) => statement.run(...parameters),
      get: <Row>(...parameters: unknown[]) =>
        statement.get(...parameters) as Row | undefined,
      all: <Row>(...parameters: unknown[]) =>
        statement.all(...parameters) as Row[],
    };
  }

  public transaction<T>(operation: () => T): () => T {
    return this.database.transaction(operation);
  }

  public exec(sql: string): this {
    this.database.exec(sql);
    return this;
  }

  public resolveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): string | undefined {
    return getSyncEngineIdentityState(this).resolveTargetMapping({
      entityId,
      internalId,
      targetSystemId: targetSystem,
    });
  }

  public getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): {
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined {
    return getSyncEngineIdentityState(this).loadMappedTargetState({
      entityId,
      internalId,
      targetSystemId,
    });
  }

  public loadTargetMappingCandidates(
    input: ResolveTargetMappingInput,
  ): readonly EngineTargetMappingCandidate[] {
    return this.database.prepare(`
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
       AND target.system_id = ?
      WHERE source.entity_id = ?
    `).all(input.targetSystemId, input.entityId).map((row) => {
      const candidate = row as {
        source_internal_id: string;
        source_external_id: string;
        source_state: EngineMappingState;
        target_system_id: string | null;
        target_external_id: string | null;
        target_state: EngineMappingState | null;
      };
      return {
        sourceInternalId: candidate.source_internal_id,
        sourceExternalId: candidate.source_external_id,
        sourceState: candidate.source_state,
        targetSystemId: candidate.target_system_id ?? undefined,
        targetExternalId: candidate.target_external_id ?? undefined,
        targetState: candidate.target_state ?? undefined,
      };
    });
  }

  public loadMappedTargetCandidates(
    input: LoadMappedTargetStateInput,
  ): readonly EngineMappedTargetCandidate[] {
    return this.database.prepare(`
      SELECT mappings.external_id, mappings.state,
             desired_projections.delivered_projection
      FROM mappings
      LEFT JOIN desired_projections
        ON desired_projections.entity_id = mappings.entity_id
       AND desired_projections.internal_id = mappings.internal_id
       AND desired_projections.target_system_id = mappings.system_id
      WHERE mappings.entity_id = ?
        AND mappings.internal_id = ?
        AND mappings.system_id = ?
    `).all(
      input.entityId,
      input.internalId,
      input.targetSystemId,
    ).map((row) => {
      const candidate = row as {
        external_id: string;
        state: EngineMappingState;
        delivered_projection: string | null;
      };
      return {
        externalId: candidate.external_id,
        mappingState: candidate.state,
        deliveredProjection: candidate.delivered_projection === null
          ? undefined
          : JSON.parse(candidate.delivered_projection) as Record<
              string,
              unknown
            >,
      };
    });
  }

  public loadDesiredProjectionState(
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): EngineDesiredProjectionState | undefined {
    const state = this.database.prepare(`
        SELECT delivered_projection, delivered_at
        FROM desired_projections
        WHERE entity_id = ?
          AND internal_id = ?
          AND target_system_id = ?
        LIMIT 1
    `).get(entityId, internalId, targetSystemId) as {
        delivered_projection: string | null;
        delivered_at: string | null;
    } | undefined;
    if (state === undefined) return undefined;
    return {
        deliveredProjection: state.delivered_projection === null
          ? undefined
          : JSON.parse(state.delivered_projection) as Record<string, unknown>,
        deliveredAt: state.delivered_at ?? undefined,
    };
  }

  public persistDesiredProjection(input: PersistDesiredProjectionInput): void {
    this.database.prepare(`
        INSERT INTO desired_projections (
          entity_id, internal_id, source_system_id, source_external_id,
          target_system_id, projection, source_present, polling_run_id,
          delivered_projection, delivered_at, source_version_kind,
          source_version, desire_generation
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(
          entity_id, source_system_id, target_system_id, internal_id
        ) DO UPDATE SET
          source_external_id = excluded.source_external_id,
          projection = excluded.projection,
          source_present = excluded.source_present,
          polling_run_id = excluded.polling_run_id,
          delivered_projection = excluded.delivered_projection,
          delivered_at = excluded.delivered_at,
          source_version_kind = excluded.source_version_kind,
          source_version = excluded.source_version,
          desire_generation = excluded.desire_generation,
          updated_at = CURRENT_TIMESTAMP
    `).run(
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
    );
  }

  public persistDeliveredProjection(
    input: PersistDeliveredProjectionInput,
  ): void {
    const updated = this.database.prepare(`
      UPDATE desired_projections
      SET delivered_projection = ?,
          delivered_at = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ?
        AND internal_id = ?
        AND target_system_id = ?
    `).run(
      JSON.stringify(input.projection),
      input.deliveredAt,
      input.entityId,
      input.internalId,
      input.targetSystemId,
    );
    if (updated.changes === 0) {
      throw new Error(
        `No desired projection exists for ${input.entityId}:` +
          `${input.internalId} and ${input.targetSystemId}`,
      );
    }
  }

  public resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): string | undefined {
    return getSyncEngineIdentityState(this).resolveCanonicalIdentity({
      entityId,
      systemId,
      externalId,
    });
  }

  public loadCanonicalIdentityCandidates(
    input: ResolveCanonicalIdentityInput,
  ): readonly EngineCanonicalIdentityCandidate[] {
    return this.database.prepare(`
      SELECT internal_id, system_id, external_id, state
      FROM mappings
      WHERE entity_id = ?
        AND external_id = ?
    `).all(input.entityId, input.externalId).map((row) => {
      const candidate = row as {
        internal_id: string;
        system_id: string;
        external_id: string;
        state: EngineMappingState;
      };
      return {
        internalId: candidate.internal_id,
        systemId: candidate.system_id,
        externalId: candidate.external_id,
        state: candidate.state,
      };
    });
  }

  public replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): void {
    getSyncEngineIdentityState(this).replaceMapping({
      entityId,
      internalId,
      systemId: targetSystem,
      externalId,
    });
  }

  public archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): void {
    getSyncEngineIdentityState(this).archiveMapping({
      entityId,
      internalId,
      systemId: targetSystem,
    });
  }

  public archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): void {
    getSyncEngineIdentityState(this).archiveMappingByExternalId({
      entityId,
      systemId: targetSystem,
      externalId,
    });
  }

  public claimWebhookDeduplication(
    sourceSystem: string,
    sourceId: string,
    expiresBefore: string,
  ): boolean {
    const result = this.database.prepare(`
      INSERT INTO dedup_cache (source_system, source_id, seen_at)
      VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(source_system, source_id) DO UPDATE
      SET seen_at = CURRENT_TIMESTAMP
      WHERE julianday(dedup_cache.seen_at) <= julianday(?)
    `).run(sourceSystem, sourceId, expiresBefore);
    return result.changes === 1;
  }

  public deleteExpiredRecords(retentionDays: number): number {
    return getSyncEngineRetention(this).cleanupTar({
      tarRetentionDays: retentionDays,
      syncRetentionDays: retentionDays,
    });
  }

  public engineRetentionPersistenceEffects(
  ): SyncEngineRetentionPersistenceEffects {
    const database = this.database;
    return {
      mode: 'sync',
      tar: {
        transaction: (operation) => database.transaction(() =>
          operation({
            loadCandidates: (selection) => {
              const candidates = database.prepare(`
                SELECT
                  candidate.id,
                  julianday(candidate.created_at) < julianday(?) AS expired,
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
                        OR EXISTS (
                          SELECT 1
                          FROM polling_runs
                          WHERE polling_runs.sync_run_id = sync_runs.id
                        )
                      )
                  ) AS isCurrent,
                  (
                    EXISTS (
                      SELECT 1
                      FROM actions
                      WHERE actions.transaction_id = candidate.id
                        AND actions.status IN ('PENDING', 'PROCESSING')
                    )
                    OR EXISTS (
                      SELECT 1
                      FROM sync_runs
                      INNER JOIN sync_bootstrap_runs
                        ON sync_bootstrap_runs.sync_run_id = sync_runs.id
                      WHERE sync_runs.trigger_id = candidate.id
                        AND sync_bootstrap_runs.status = 'FAILED'
                    )
                  ) AS isFailedRecoverable,
                  EXISTS (
                    SELECT 1
                    FROM sync_runs
                    INNER JOIN sync_bootstrap_runs
                      ON sync_bootstrap_runs.sync_run_id = sync_runs.id
                    WHERE sync_runs.trigger_id = candidate.id
                      AND sync_bootstrap_runs.status = 'AWAITING_REVIEW'
                  ) AS isActiveReview,
                  EXISTS (
                    SELECT 1
                    FROM sync_runs
                    INNER JOIN sync_bootstrap_runs
                      ON sync_bootstrap_runs.sync_run_id = sync_runs.id
                    WHERE sync_runs.trigger_id = candidate.id
                      AND sync_bootstrap_runs.status NOT IN (
                        'FAILED',
                        'AWAITING_REVIEW',
                        'SUCCESS'
                      )
                  ) AS isActivating,
                  EXISTS (
                    SELECT 1
                    FROM sync_runs
                    INNER JOIN sync_bootstrap_runs
                      ON sync_bootstrap_runs.sync_run_id = sync_runs.id
                    WHERE sync_runs.trigger_id = candidate.id
                      AND sync_bootstrap_runs.status = 'SUCCESS'
                  ) AS isSuccessful
                FROM triggers AS candidate
                WHERE julianday(candidate.created_at) < julianday(?)
              `).all(
                selection.cutoffAt,
                selection.cutoffAt,
              ) as Array<{
                id: string;
                expired: number;
                hasPendingDelivery: number;
                isCurrent: number;
                isFailedRecoverable: number;
                isActiveReview: number;
                isActivating: number;
                isSuccessful: number;
              }>;
              return candidates.map(normalizeTarRetentionCandidate);
            },
            deleteResults: (triggerIds) =>
              deleteSqliteRetentionIds(
                triggerIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM results
                  WHERE transaction_id IN (${placeholders})
                `).run(...batch).changes,
              ),
            deleteDeliveryAttempts: (triggerIds) =>
              deleteSqliteRetentionIds(
                triggerIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM action_delivery_attempts
                  WHERE action_id IN (
                    SELECT id
                    FROM actions
                    WHERE transaction_id IN (${placeholders})
                  )
                `).run(...batch).changes,
              ),
            deleteActions: (triggerIds) =>
              deleteSqliteRetentionIds(
                triggerIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM actions
                  WHERE transaction_id IN (${placeholders})
                `).run(...batch).changes,
              ),
            deleteCompletedSyncRuns: (triggerIds) =>
              deleteSqliteRetentionIds(
                triggerIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM sync_runs
                  WHERE trigger_id IN (${placeholders})
                    AND completed_at IS NOT NULL
                `).run(...batch).changes,
              ),
            deleteTriggers: (triggerIds) =>
              deleteSqliteRetentionIds(
                triggerIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM triggers
                  WHERE id IN (${placeholders})
                `).run(...batch).changes,
              ),
          }))(),
      },
      sync: {
        transaction: (operation) => database.transaction(() =>
          operation({
            loadSnapshotCandidates: (selection) => {
              const hasDesiredProjections = database.prepare(`
                SELECT 1
                FROM sqlite_master
                WHERE type = 'table' AND name = 'desired_projections'
              `).get() !== undefined;
              const candidates = database.prepare(`
                SELECT
                  candidate.id,
                  julianday(candidate.completed_at) <
                    julianday(?) AS expired,
                  candidate.status = 'RUNNING' AS isRunning,
                  EXISTS (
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
                  ) AS hasNewerSuccessfulSnapshot,
                  EXISTS (
                    SELECT 1
                    FROM sync_runs
                    INNER JOIN actions
                      ON actions.transaction_id = sync_runs.trigger_id
                    WHERE sync_runs.id = candidate.sync_run_id
                      AND actions.status IN ('PENDING', 'PROCESSING')
                  ) AS hasPendingDelivery,
                  EXISTS (
                    SELECT 1
                    FROM sync_runs
                    WHERE sync_runs.id = candidate.sync_run_id
                      AND sync_runs.completed_at IS NULL
                  ) AS hasActiveRun,
                  EXISTS (
                    SELECT 1
                    FROM sync_logs
                    WHERE sync_logs.polling_run_id = candidate.id
                      AND sync_logs.reconciliation_state =
                        'PENDING_MANUAL_REVIEW'
                  ) AS hasOpenReview,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE (
                      sync_bootstrap_runs.source_polling_run_id =
                        candidate.id
                      OR sync_bootstrap_runs.target_polling_run_id =
                        candidate.id
                    )
                  ) AS hasBootstrapEvidence,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE (
                      sync_bootstrap_runs.source_polling_run_id =
                        candidate.id
                      OR sync_bootstrap_runs.target_polling_run_id =
                        candidate.id
                    )
                      AND sync_bootstrap_runs.status = 'FAILED'
                  ) AS hasFailedBootstrap,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE (
                      sync_bootstrap_runs.source_polling_run_id =
                        candidate.id
                      OR sync_bootstrap_runs.target_polling_run_id =
                        candidate.id
                    )
                      AND sync_bootstrap_runs.status = 'AWAITING_REVIEW'
                  ) AS hasActiveBootstrapReview,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE (
                      sync_bootstrap_runs.source_polling_run_id =
                        candidate.id
                      OR sync_bootstrap_runs.target_polling_run_id =
                        candidate.id
                    )
                      AND sync_bootstrap_runs.status = 'SUCCESS'
                  ) AS hasSuccessfulBootstrap,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    INNER JOIN sync_bootstrap_review_cases
                      ON sync_bootstrap_review_cases.bootstrap_run_id =
                        sync_bootstrap_runs.id
                    WHERE (
                        sync_bootstrap_runs.source_polling_run_id =
                          candidate.id
                        OR sync_bootstrap_runs.target_polling_run_id =
                          candidate.id
                      )
                      AND sync_bootstrap_review_cases.state = 'OPEN'
                      AND sync_bootstrap_review_cases.snapshot_status =
                        'CURRENT'
                  ) AS hasOpenBootstrapReview,
                  EXISTS (
                    SELECT 1
                    FROM sync_schedules
                    INNER JOIN sync_runs
                      ON sync_runs.id = sync_schedules.active_run_id
                    WHERE sync_runs.id = candidate.sync_run_id
                  ) AS hasActiveSchedule
                  ${hasDesiredProjections ? `, EXISTS (
                    SELECT 1
                    FROM desired_projections
                    WHERE desired_projections.polling_run_id =
                      candidate.id
                  ) AS hasDesiredProjectionReference` : `,
                  0 AS hasDesiredProjectionReference`}
                FROM polling_runs AS candidate
                WHERE candidate.completed_at IS NOT NULL
                  AND julianday(candidate.completed_at) < julianday(?)
              `).all(
                selection.cutoffAt,
                selection.cutoffAt,
              ) as Array<{
                id: string;
                expired: number;
                hasNewerSuccessfulSnapshot: number;
                hasPendingDelivery: number;
                hasActiveRun: number;
                hasOpenReview: number;
                hasBootstrapEvidence: number;
                hasFailedBootstrap: number;
                hasActiveBootstrapReview: number;
                hasSuccessfulBootstrap: number;
                hasOpenBootstrapReview: number;
                hasActiveSchedule: number;
                hasDesiredProjectionReference: number;
              }>;
              return candidates.map(
                normalizeSyncSnapshotRetentionCandidate,
              );
            },
            deleteSnapshotLogs: (pollingRunIds) =>
              deleteSqliteRetentionIds(
                pollingRunIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM sync_logs
                  WHERE polling_run_id IN (${placeholders})
                `).run(...batch).changes,
              ),
            deleteSnapshots: (pollingRunIds) =>
              deleteSqliteRetentionIds(
                pollingRunIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM polling_runs
                  WHERE id IN (${placeholders})
                `).run(...batch).changes,
              ),
            loadRunCandidates: (selection) => {
              const candidates = database.prepare(`
                SELECT
                  candidate.id,
                  julianday(candidate.completed_at) <
                    julianday(?) AS expired,
                  EXISTS (
                    SELECT 1
                    FROM sync_schedules
                    WHERE sync_schedules.active_run_id = candidate.id
                  ) AS hasActiveSchedule,
                  EXISTS (
                    SELECT 1
                    FROM polling_runs
                    WHERE polling_runs.sync_run_id = candidate.id
                  ) AS hasSnapshot,
                  EXISTS (
                    SELECT 1
                    FROM actions
                    WHERE actions.transaction_id = candidate.trigger_id
                      AND actions.status IN ('PENDING', 'PROCESSING')
                  ) AS hasPendingDelivery,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE sync_bootstrap_runs.sync_run_id = candidate.id
                  ) AS hasBootstrapEvidence,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE sync_bootstrap_runs.sync_run_id = candidate.id
                      AND sync_bootstrap_runs.status = 'FAILED'
                  ) AS hasFailedBootstrap,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE sync_bootstrap_runs.sync_run_id = candidate.id
                      AND sync_bootstrap_runs.status = 'AWAITING_REVIEW'
                  ) AS hasActiveBootstrapReview,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE sync_bootstrap_runs.sync_run_id = candidate.id
                      AND sync_bootstrap_runs.status = 'SUCCESS'
                  ) AS hasSuccessfulBootstrap
                FROM sync_runs AS candidate
                WHERE candidate.completed_at IS NOT NULL
                  AND julianday(candidate.completed_at) < julianday(?)
              `).all(
                selection.cutoffAt,
                selection.cutoffAt,
              ) as Array<{
                id: string;
                expired: number;
                hasActiveSchedule: number;
                hasSnapshot: number;
                hasPendingDelivery: number;
                hasBootstrapEvidence: number;
                hasFailedBootstrap: number;
                hasActiveBootstrapReview: number;
                hasSuccessfulBootstrap: number;
              }>;
              return candidates.map(
                normalizeSyncRunRetentionCandidate,
              );
            },
            deleteRuns: (syncRunIds) =>
              deleteSqliteRetentionIds(
                syncRunIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM sync_runs
                  WHERE id IN (${placeholders})
                `).run(...batch).changes,
              ),
          }))(),
      },
    };
  }

  public deleteExpiredSyncRecords(retentionDays: number): number {
    return getSyncEngineRetention(this).cleanupSync({
      tarRetentionDays: retentionDays,
      syncRetentionDays: retentionDays,
    });
  }

  public getSyncObservability(): SyncObservability {
    const scheduleRows = this.database.prepare(`
      SELECT process_name, enabled, next_due_at, active_run_id,
             lease_owner, lease_expires_at
      FROM sync_schedules
      ORDER BY process_name
    `).all() as Array<{
      process_name: string;
      enabled: number;
      next_due_at: string;
      active_run_id: string | null;
      lease_owner: string | null;
      lease_expires_at: string | null;
    }>;
    const activeRunRows = this.database.prepare(`
      SELECT id, process_name, phase, attempts, lease_owner,
             lease_expires_at, updated_at
      FROM sync_runs
      WHERE completed_at IS NULL
      ORDER BY created_at
    `).all() as Array<{
      id: string;
      process_name: string;
      phase: string;
      attempts: number;
      lease_owner: string | null;
      lease_expires_at: string | null;
      updated_at: string;
    }>;
    const snapshot = this.database.prepare(`
      SELECT
        SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS success,
        SUM(CASE WHEN status <> 'SUCCESS' THEN 1 ELSE 0 END) AS incomplete,
        COALESCE(SUM(record_count), 0) AS records
      FROM polling_runs
    `).get() as {
      success: number | null;
      incomplete: number | null;
      records: number | null;
    };
    const actionRows = this.database.prepare(`
      SELECT status, COUNT(*) AS count
      FROM actions
      GROUP BY status
    `).all() as Array<{ status: string; count: number }>;
    const result = this.database.prepare(`
      SELECT
        SUM(CASE WHEN status = 'RETRY_PENDING' THEN 1 ELSE 0 END)
          AS retry_pending
      FROM results
    `).get() as { retry_pending: number | null };
    const ambiguous = this.database.prepare(`
      SELECT COUNT(*) AS count
      FROM action_delivery_attempts AS latest
      WHERE latest.ambiguous = 1
        AND latest.attempt_number = (
          SELECT MAX(attempt.attempt_number)
          FROM action_delivery_attempts AS attempt
          WHERE attempt.action_id = latest.action_id
        )
    `).get() as { count: number };
    const actionCounts = Object.fromEntries(
      actionRows.map(({ status, count }) => [status, count]),
    );
    const oldestReview = this.database.prepare(`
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
      )
      ORDER BY created_at
      LIMIT 1
    `).get() as {
      id: string;
      sync_run_id: string;
      source: 'NORMAL_SYNC' | 'BOOTSTRAP';
      reason: string;
      created_at: string;
    } | undefined;

    return {
      schedules: scheduleRows.map((row) => ({
        processName: row.process_name,
        enabled: row.enabled === 1,
        nextDueAt: row.next_due_at,
        activeRunId: row.active_run_id,
        leaseOwner: row.lease_owner,
        leaseExpiresAt: row.lease_expires_at,
      })),
      activeRuns: activeRunRows.map((row) => ({
        id: row.id,
        processName: row.process_name,
        phase: row.phase,
        attempts: row.attempts,
        leaseOwner: row.lease_owner,
        leaseExpiresAt: row.lease_expires_at,
        updatedAt: row.updated_at,
      })),
      snapshots: {
        success: snapshot.success ?? 0,
        incomplete: snapshot.incomplete ?? 0,
        records: snapshot.records ?? 0,
      },
      actions: {
        pending: actionCounts.PENDING ?? 0,
        processing: actionCounts.PROCESSING ?? 0,
        success: actionCounts.SUCCESS ?? 0,
        failed: actionCounts.FAILED ?? 0,
        retryPending: result.retry_pending ?? 0,
        ambiguous: ambiguous.count,
        superseded: actionCounts.SUPERSEDED ?? 0,
      },
      oldestReviewCase: oldestReview === undefined
        ? null
        : {
            id: oldestReview.id,
            syncRunId: oldestReview.sync_run_id,
            source: oldestReview.source,
            reason: oldestReview.reason,
            createdAt: oldestReview.created_at,
          },
    };
  }

  public ensurePollingEntities(
    system: PollingSystemRegistration,
    entity: PollingEntityRegistration,
  ): void {
    this.database.prepare(`
      INSERT INTO systems (id, name, type, enabled)
      VALUES (?, ?, ?, 1)
      ON CONFLICT(id) DO NOTHING
    `).run(system.id, system.name, system.connectionType);
    this.database.prepare(`
      INSERT INTO entities (id, name, zod_schema)
      VALUES (?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).run(entity.id, entity.name, JSON.stringify(entity.schema));
  }

  private requirePollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
    expectedStatus: PollingRunStatus,
    operation: string,
  ): void {
    const pollingRun = this.database.prepare(`
      SELECT system_id, entity_id, status
      FROM polling_runs
      WHERE id = ?
    `).get(pollingRunId) as Pick<
      PollingRunRecord,
      'system_id' | 'entity_id' | 'status'
    > | undefined;
    if (
      pollingRun === undefined ||
      pollingRun.system_id !== systemId ||
      pollingRun.entity_id !== entityId ||
      pollingRun.status !== expectedStatus
    ) {
      throw new Error(`Poll Run ${pollingRunId} cannot ${operation}`);
    }
  }

  public beginPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): void {
    this.database.prepare(`
      INSERT INTO polling_runs (
        id, system_id, entity_id, record_count, status
      ) VALUES (?, ?, ?, 0, 'RUNNING')
      ON CONFLICT(id) DO NOTHING
    `).run(pollingRunId, systemId, entityId);
    this.requirePollingRun(
      pollingRunId,
      systemId,
      entityId,
      'RUNNING',
      'be resumed',
    );
  }

  public completePollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
    syncRunId: string,
    records: readonly PollingRecord[],
    options?: { preserveMappings?: boolean },
  ): {
    readonly pollingRunId: string;
    readonly evidence: readonly EnginePollingEvidenceRecord[];
  } {
    const externalIds = records.map(({ externalId }) => externalId);
    this.requirePollingRun(
      pollingRunId,
      systemId,
      entityId,
      'RUNNING',
      'publish its snapshot',
    );

    return this.database.transaction(() => {
      this.database.prepare(`
        DELETE FROM sync_logs
        WHERE polling_run_id = ?
      `).run(pollingRunId);
      const completedSnapshot = this.database.prepare(`
        SELECT id
        FROM polling_runs
        WHERE system_id = ?
          AND entity_id = ?
          AND sync_run_id = ?
          AND status = 'SUCCESS'
        LIMIT 1
      `).get(systemId, entityId, syncRunId) as
        | { id: string }
        | undefined;
      if (completedSnapshot !== undefined) {
        this.database.prepare(`
          DELETE FROM polling_pages
          WHERE polling_run_id = ?
        `).run(pollingRunId);
        this.database.prepare(`
          DELETE FROM polling_runs
          WHERE id = ?
        `).run(pollingRunId);
        return {
          pollingRunId: completedSnapshot.id,
          evidence: sqlitePollingEvidence(this, completedSnapshot.id),
        };
      }
      const insert = this.database.prepare(`
        INSERT INTO sync_logs (
          id, system_id, entity_id, external_id, identifier, payload,
          identity_projection, transfer_projection, source_representation,
          observation_metadata, sync_run_id, polling_run_id,
          source_version_kind, source_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(system_id, entity_id, external_id, sync_run_id)
        DO NOTHING
      `);
      for (const record of records) {
        const sourceVersion = sourceVersionFromObservation(
          record.observationMetadata,
        );
        insert.run(
          record.id,
          systemId,
          entityId,
          record.externalId,
          record.identifier,
          JSON.stringify(record.sourceRepresentation),
          JSON.stringify(record.identityProjection),
          JSON.stringify(record.transferProjection),
          JSON.stringify(record.sourceRepresentation),
          JSON.stringify(record.observationMetadata),
          syncRunId,
          pollingRunId,
          sourceVersion?.kind ?? null,
          sourceVersion?.value ?? null,
        );
      }
      const persistedEvidence = sqlitePollingEvidence(this, pollingRunId);
      const publishedExternalIds = new Set(externalIds);
      const mappingExternalIdAliases = new Set(
        records.flatMap((record) => record.mappingExternalIdAliases),
      );
      const activeMappings = this.database.prepare(`
        SELECT id, external_id
        FROM mappings
        WHERE entity_id = ?
          AND system_id = ?
          AND state != 'ARCHIVED'
      `).all(entityId, systemId) as Array<{ id: string; external_id: string }>;
      if (options?.preserveMappings !== true) {
        const hasArchivedAt = this.database.prepare(`
          SELECT 1
          FROM pragma_table_info('mappings')
          WHERE name = 'archived_at'
        `).get() !== undefined;
        const archiveMapping = hasArchivedAt
          ? this.database.prepare(`
              UPDATE mappings
              SET
                state = 'ARCHIVED',
                updated_at = CURRENT_TIMESTAMP,
                archived_at = CURRENT_TIMESTAMP
              WHERE id = ?
            `)
          : this.database.prepare(`
              UPDATE mappings
              SET
                state = 'ARCHIVED',
                updated_at = CURRENT_TIMESTAMP
              WHERE id = ?
            `);
        for (const mapping of activeMappings) {
          if (
            !publishedExternalIds.has(mapping.external_id) &&
            !mappingExternalIdAliases.has(mapping.external_id)
          ) {
            archiveMapping.run(mapping.id);
          }
        }
      }
      this.database.prepare(`
        UPDATE polling_runs
        SET record_count = ?, status = 'SUCCESS',
              sync_run_id = ?, completed_at = CURRENT_TIMESTAMP,
              next_attempt_at = NULL, diagnostics = NULL, error_message = NULL
        WHERE id = ?
      `).run(records.length, syncRunId, pollingRunId);
      return { pollingRunId, evidence: persistedEvidence };
    })();
  }

  public failPollingRun(pollingRunId: string, message: string): void {
    this.database.prepare(`
      UPDATE polling_runs
      SET status = 'FAILED',
          error_message = ?,
          completed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(message, pollingRunId);
  }

  public beginReconciliationRun(
    runId: string,
    sourceSystemId: string,
    targetSystemId: string,
    entityId: string,
  ): void {
    this.database.prepare(`
      INSERT INTO reconciliation_runs (
        id, source_system_id, target_system_id, entity_id
      ) VALUES (?, ?, ?, ?)
    `).run(runId, sourceSystemId, targetSystemId, entityId);
  }

  public beginSyncBootstrap(input: BeginSyncBootstrapInput): void {
    this.database.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this);
      const loaded = storage.schedule.load({
        processName: input.processName,
      });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      const scheduleWasEnabled = loaded.kind === 'FOUND'
        ? loaded.value.bootstrapWasEnabled ?? loaded.value.enabled
        : null;
      const begun = storage.bootstrap.beginPolling({
        ...input,
        scheduleWasEnabled,
      });
      if (begun instanceof Promise) {
        throw new Error('Synchronous Bootstrap storage returned a Promise');
      }
      const gated = storage.schedule.applyBootstrapGate({
        processName: input.processName,
        required: true,
      });
      if (gated instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
    })();
  }

  public awaitSyncBootstrap(input: BeginSyncBootstrapInput): void {
    this.database.transaction(() => {
      const loaded = getSelectedSyncStorageCapabilities(this)
        .schedule.load({ processName: input.processName });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      const admitted = getSelectedSyncStorageCapabilities(this)
        .bootstrap.admitForStart({
          ...input,
          scheduleWasEnabled: loaded.kind === 'FOUND'
            ? loaded.value.bootstrapWasEnabled ?? loaded.value.enabled
            : null,
        });
      if (admitted instanceof Promise) {
        throw new Error('Synchronous Bootstrap storage returned a Promise');
      }
    })();
  }

  public completeSyncBootstrap(report: SyncBootstrapReport): void {
    this.database.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this).bootstrap;
      const evidenceStorage = storage.loadRefreshEvidence({
        bootstrapRunId: report.bootstrapRunId,
        sourcePollingRunId: report.sourcePollingRunId,
        targetPollingRunId: report.targetPollingRunId,
      });
      if (evidenceStorage instanceof Promise) {
        throw new Error('Synchronous Bootstrap storage returned a Promise');
      }
      const snapshotLogs = evidenceStorage.logs;
      const logsByRecord = new Map(
        snapshotLogs.map((log) => [
          `${log.systemId}:${log.externalId}`,
          log,
        ]),
      );
      const outcomes: PersistSyncBootstrapRefreshOutcomeEffect[] = [];
      const reviewCases: PersistSyncBootstrapRefreshReviewCaseEffect[] = [];
      for (const record of report.records) {
        const evidence = buildBootstrapEvidence(record, logsByRecord);
        const proposal = buildBootstrapProposal(
          record,
          evidence,
          snapshotLogs,
          report.sourceSystemId,
          report.targetSystemId,
        );
        const priorReview = evidenceStorage.priorReviews.find((review) =>
          review.identity.systemId === record.systemId &&
            review.identity.externalId === record.externalId
        );
        const retained = planEngineSyncBootstrapReviewHandoff({
          previous: priorReview,
          evidence,
          proposal,
          outcome: record.outcome,
          sourcePollingRunId: report.sourcePollingRunId,
          targetPollingRunId: report.targetPollingRunId,
        });
        outcomes.push({
          bootstrapRunId: report.bootstrapRunId,
          identity: {
            systemId: record.systemId,
            externalId: record.externalId,
          },
          outcome: record.outcome,
          reason: record.reason,
          candidateRecordIds: record.candidateIds,
          evidence,
          proposal: retained.outcomeProposal,
        });
        if (retained.reviewCase !== undefined) {
          reviewCases.push({
            reviewCaseId: randomUUID(),
            bootstrapRunId: report.bootstrapRunId,
            identity: {
              systemId: record.systemId,
              externalId: record.externalId,
            },
            reason: record.reason,
            candidateRecordIds: record.candidateIds,
            evidence,
            proposal: retained.reviewCase.proposal,
            outcome: record.outcome,
            requiredForActivation: retained.reviewCase.requiredForActivation,
            state: retained.reviewCase.state,
            decision: retained.reviewCase.decision,
            decisionReason: retained.reviewCase.decisionReason,
            reviewer: retained.reviewCase.reviewer,
            decidedAt: retained.reviewCase.decidedAt,
            sourcePollingRunId: retained.reviewCase.sourcePollingRunId,
            targetPollingRunId: retained.reviewCase.targetPollingRunId,
            approvalValid: retained.reviewCase.approvalValid,
          });
        }
      }
      const persisted = storage.persistRefresh({
        bootstrapRunId: report.bootstrapRunId,
        sourcePollingRunId: report.sourcePollingRunId,
        targetPollingRunId: report.targetPollingRunId,
        status: resolveEngineSyncBootstrapReviewPhase({
          sourcePollingRunId: report.sourcePollingRunId,
          targetPollingRunId: report.targetPollingRunId,
          reviewCases: reviewCases.filter(
            ({ requiredForActivation }) => requiredForActivation,
          ).map((reviewCase) => ({
            outcome: reviewCase.outcome,
            state: reviewCase.state,
            snapshotStatus: 'CURRENT',
            approvalValid: reviewCase.approvalValid,
            sourcePollingRunId: reviewCase.sourcePollingRunId,
            targetPollingRunId: reviewCase.targetPollingRunId,
          })),
        }),
        report: { ...report },
        outcomes,
        reviewCases,
      });
      if (persisted instanceof Promise) {
        throw new Error('Synchronous Bootstrap storage returned a Promise');
      }
    })();
  }

  public getLatestSyncBootstrapRun(
    processName: string,
  ): PersistedSyncBootstrapRun | undefined {
    const loaded = getSelectedSyncStorageCapabilities(this)
      .bootstrap.loadLatest({ processName });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    return loaded.kind === 'MISSING'
      ? undefined
      : {
          id: loaded.value.bootstrapRunId,
          syncRunId: loaded.value.syncRunId,
          status: loaded.value.status,
        };
  }

  public getSyncBootstrapSnapshots(
    bootstrapRunId: string,
  ): PersistedSyncBootstrapSnapshots | undefined {
    const loaded = getSelectedSyncStorageCapabilities(this)
      .bootstrap.loadSnapshots({ bootstrapRunId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    return loaded.kind === 'MISSING' ? undefined : { ...loaded.value };
  }

  public isSyncBootstrapRequired(processName: string): boolean {
    const loaded = getSelectedSyncStorageCapabilities(this)
      .bootstrap.loadRequirement({ processName });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    return engineSyncBootstrapRequired({
      policy: loaded.policy,
      latestStatus: loaded.latestStatus,
      hasActiveRun: loaded.latestStatus !== undefined &&
        ['BOOTSTRAPPING', 'AWAITING_REVIEW', 'AWAITING_ACTIVATION']
          .includes(loaded.latestStatus),
      hasSuccessfulRun: loaded.hasSuccessfulRun,
    });
  }

  public async checkpointSyncBootstrapActivation<Result>(
    operation: () => Result | Promise<Result>,
  ): Promise<
    | { readonly kind: 'COMPLETED'; readonly value: Result }
    | { readonly kind: 'ROLLED_BACK'; readonly error: unknown }
  > {
    const savepoint = 'bridgekit_sync_bootstrap_activation';
    this.database.exec(`SAVEPOINT ${savepoint}`);
    try {
      const value = await operation();
      this.database.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return { kind: 'COMPLETED', value };
    } catch (error) {
      try {
        this.database.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        this.database.exec(`RELEASE SAVEPOINT ${savepoint}`);
      } catch (recoveryError) {
        throw new AggregateError(
          [error, recoveryError],
          'Bootstrap activation checkpoint recovery failed',
          { cause: recoveryError },
        );
      }
      return { kind: 'ROLLED_BACK', error };
    }
  }

  public recordSyncProcess(
    input: RecordSyncProcessInput,
  ): void {
    if (input.createTrigger) {
      this.tar.logTrigger(
        input.transactionId,
        input.sourceSystem,
        input.eventType,
        input.sourceId,
        input.payload,
      );
      return;
    }
    const updated = this.database.prepare(`
      UPDATE triggers
      SET raw_payload = ?
      WHERE id = ? AND status = 'pending'
    `).run(JSON.stringify(input.payload), input.transactionId);
    if (updated.changes !== 1) {
      throw new Error(
        `Sync Process Trigger ${input.transactionId} is not pending`,
      );
    }
  }

  public completeSyncProcess(
    input: CompleteSyncProcessInput,
  ): void {
    const storage = getSelectedSyncStorageCapabilities(this);
    const loaded = storage.syncOccurrence.loadFinalization({
      triggerId: input.transactionId,
    });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    if (
      loaded.kind === 'MISSING' ||
      loaded.value.completedAt !== null
    ) return;
    const finalized = storage.syncOccurrence.finalize({
      syncRunId: loaded.value.syncRunId,
      phase: planEngineSyncOccurrenceFinalization({
        hasPendingManualReview: loaded.value.hasPendingManualReview,
        hasIncompleteAction: loaded.value.hasIncompleteAction,
      }),
    });
    if (finalized instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    if (finalized.kind === 'CONFLICT') {
      throw new Error(
        `Sync Run ${loaded.value.syncRunId} is no longer actively leased`,
      );
    }
    const released = storage.schedule.completeOccurrence({
      processName: loaded.value.processName,
      syncRunId: loaded.value.syncRunId,
    });
    if (released instanceof Promise) {
      throw new Error('Synchronous schedule storage returned a Promise');
    }
    if (released.kind === 'CONFLICT') {
      throw new Error(
        `Schedule did not release active Sync Run ${loaded.value.syncRunId}`,
      );
    }
  }

  private advanceSyncBootstrapIfReady(bootstrapRunId: string): void {
    const storage = getSelectedSyncStorageCapabilities(this).bootstrap;
    const snapshots = storage.loadSnapshots({ bootstrapRunId });
    if (snapshots instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    if (snapshots.kind === 'MISSING') return;
    const reviewCases = storage.loadActivationReviewState({ bootstrapRunId });
    if (reviewCases instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    const advanced = storage.setPhase({
      bootstrapRunId,
      phase: resolveEngineSyncBootstrapReviewPhase({
        ...snapshots.value,
        reviewCases,
      }),
    });
    if (advanced instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
  }

  public listLatestSyncLogs(
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[] {
    return this.database.prepare(`
      WITH latest_poll AS (
        SELECT id
        FROM polling_runs
        WHERE system_id = ? AND entity_id = ? AND status = 'SUCCESS'
        ORDER BY completed_at DESC, started_at DESC, rowid DESC
        LIMIT 1
      )
      SELECT
        id, system_id, external_id, identifier, payload,
        transfer_projection, observation_metadata, polling_run_id
      FROM sync_logs
      WHERE polling_run_id = (
        SELECT id FROM latest_poll
      )
      ORDER BY external_id
    `).all(systemId, entityId) as PersistedSyncLog[];
  }

  public listSyncLogsForPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[] {
    return this.database.prepare(`
      SELECT
        id, system_id, external_id, identifier, payload,
        transfer_projection, observation_metadata, polling_run_id
      FROM sync_logs
      WHERE polling_run_id = ?
        AND system_id = ?
        AND entity_id = ?
      ORDER BY external_id
    `).all(
      pollingRunId,
      systemId,
      entityId,
    ) as PersistedSyncLog[];
  }

  public getLatestCompletePollingRunId(
    systemId: string,
    entityId: string,
  ): string | undefined {
    const pollingRun = this.database.prepare(`
      SELECT id
      FROM polling_runs
      WHERE system_id = ? AND entity_id = ? AND status = 'SUCCESS'
      ORDER BY completed_at DESC, started_at DESC, rowid DESC
      LIMIT 1
    `).get(systemId, entityId) as { id: string } | undefined;
    return pollingRun?.id;
  }

  public getCompletedPollingRun(
    systemId: string,
    entityId: string,
    syncRunId: string,
  ): { pollingRunId: string; recordCount: number } | undefined {
    const completed = this.database.prepare(`
      SELECT id, record_count
      FROM polling_runs
      WHERE system_id = ?
        AND entity_id = ?
        AND sync_run_id = ?
        AND status = 'SUCCESS'
      LIMIT 1
    `).get(systemId, entityId, syncRunId) as
      | { id: string; record_count: number }
      | undefined;
    return completed === undefined
      ? undefined
      : {
          pollingRunId: completed.id,
          recordCount: completed.record_count,
        };
  }

  public findReconciliationIdentity(
    entityId: string,
    log: PersistedSyncLog,
    state: ReconciliationState | 'ACTIVE' | 'ARCHIVED',
  ): string | undefined {
    const stateFilter = state === 'ACTIVE'
      ? "state != 'ARCHIVED'"
      : 'state = ?';
    const order = state === 'ACTIVE'
      ? `ORDER BY CASE state
          WHEN 'MAPPED' THEN 0
          WHEN 'PENDING_MANUAL_REVIEW' THEN 1
          ELSE 2
        END, updated_at DESC`
      : 'ORDER BY updated_at DESC';
    const parameters: unknown[] = [entityId, log.system_id, log.external_id];
    if (state !== 'ACTIVE') parameters.push(state);
    const mapping = this.database.prepare(`
      SELECT internal_id
      FROM mappings
      WHERE entity_id = ?
        AND system_id = ?
        AND external_id = ?
        AND ${stateFilter}
      ${order}
      LIMIT 1
    `).get(...parameters) as { internal_id: string } | undefined;
    return mapping?.internal_id;
  }

  public upsertReconciliationMapping(
    entityId: string,
    mapping: ReconciliationMappingUpdate,
  ): boolean {
    const { log, internalId, state } = mapping;
    const existingMapped = this.database.prepare(`
      SELECT internal_id
      FROM mappings
      WHERE entity_id = ?
        AND system_id = ?
        AND external_id = ?
        AND state = 'MAPPED'
    `).get(entityId, log.system_id, log.external_id) as
      | { internal_id: string }
      | undefined;
    if (existingMapped) {
      if (state === 'MAPPED' && existingMapped.internal_id !== internalId) {
        throw new Error(
          `Mapped identity conflict for ${log.system_id}:${log.external_id}`,
        );
      }
      return false;
    }
    const reusable = this.database.prepare(`
      SELECT id, state, identifier
      FROM mappings
      WHERE entity_id = ?
        AND system_id = ?
        AND external_id = ?
        AND internal_id = ?
        AND (
          (? = 'MAPPED'
            AND state IN ('PENDING_MANUAL_REVIEW', 'UNMAPPED', 'ARCHIVED'))
          OR (? = 'PENDING_MANUAL_REVIEW'
            AND state IN ('PENDING_MANUAL_REVIEW', 'UNMAPPED'))
          OR (? = 'UNMAPPED' AND state = 'UNMAPPED')
        )
      LIMIT 1
    `).get(
      entityId,
      log.system_id,
      log.external_id,
      internalId,
      state,
      state,
      state,
    ) as {
      id: string;
      state: ReconciliationState | 'ARCHIVED';
      identifier: string | null;
    } | undefined;
    if (reusable) {
      if (reusable.state === state && reusable.identifier === log.identifier) {
        return false;
      }
      this.database.prepare(`
        UPDATE mappings
        SET state = ?, identifier = ?, archived_at = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(state, log.identifier, reusable.id);
      return true;
    }
    this.database.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, identifier, state
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(),
      entityId,
      log.system_id,
      internalId,
      log.external_id,
      log.identifier,
      state,
    );
    return true;
  }

  public upsertDesiredProjection(
    entityId: string,
    desired: ReconciliationDesiredProjection,
  ): boolean {
    const { log } = desired;
    const observationMetadata = parseObservationMetadata(
      log.observation_metadata,
    );
    const sourceVersion = sourceVersionFromObservation(observationMetadata);
    const observed = desired.desireGeneration !== undefined
      ? { accepted: true, generation: desired.desireGeneration, superseded: false }
      : observationMetadata === undefined
      ? undefined
      : this.recordDesireObservation({
          entityId,
          internalId: desired.internalId,
          sourceSystemId: log.system_id,
          sourceExternalId: log.external_id,
          targetSystemId: desired.targetSystemId,
          ...(sourceVersion === undefined ? {} : { sourceVersion }),
          observedAt: new Date().toISOString(),
          completeSnapshot: true,
          desiredSignature: JSON.stringify({
            sourcePresent: desired.sourcePresent,
            projection: desired.projection,
          }),
        });
    if (observed?.accepted === false) return false;
    if (desired.desireGeneration !== undefined) {
      const bound = this.database.prepare(`
        UPDATE desire_observations
        SET internal_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ?
          AND source_system_id = ?
          AND source_external_id = ?
          AND target_system_id = ?
          AND generation = ?
          AND (internal_id IS NULL OR internal_id = ?)
      `).run(
        desired.internalId,
        entityId,
        log.system_id,
        log.external_id,
        desired.targetSystemId,
        desired.desireGeneration,
        desired.internalId,
      );
      if (bound.changes !== 1) {
        return false;
      }
    }
    getSyncEngineIdentityState(this).updateDesiredProjection({
      entityId,
      internalId: desired.internalId,
      sourceSystemId: log.system_id,
      sourceExternalId: log.external_id,
      targetSystemId: desired.targetSystemId,
      projection: desired.projection,
      sourcePresent: desired.sourcePresent,
      pollingRunId: log.polling_run_id,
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
    return true;
  }

  public recordDesireObservation(
    observation: DesireObservation,
  ): DesireObservationResult {
    const current = this.database.prepare(`
      SELECT
        internal_id, source_version_kind, source_version, observed_at,
        complete_snapshot, desired_signature, generation
      FROM desire_observations
      WHERE entity_id = ?
        AND source_system_id = ?
        AND source_external_id = ?
        AND target_system_id = ?
    `).get(
      observation.entityId,
      observation.sourceSystemId,
      observation.sourceExternalId,
      observation.targetSystemId,
    ) as {
      internal_id: string | null;
      source_version_kind: 'timestamp' | 'integer' | null;
      source_version: string | null;
      observed_at: string;
      complete_snapshot: number;
      desired_signature: string;
      generation: number;
    } | undefined;

    if (current === undefined) {
      const inserted = this.database.prepare(`
        INSERT INTO desire_observations (
          entity_id, internal_id, source_system_id, source_external_id,
          target_system_id, source_version_kind, source_version, observed_at,
          complete_snapshot, desired_signature, generation
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT (
          entity_id, source_system_id, source_external_id, target_system_id
        ) DO NOTHING
      `).run(
        observation.entityId,
        observation.internalId ?? null,
        observation.sourceSystemId,
        observation.sourceExternalId,
        observation.targetSystemId,
        observation.sourceVersion?.kind ?? null,
        observation.sourceVersion?.value ?? null,
        observation.observedAt,
        observation.completeSnapshot ? 1 : 0,
        observation.desiredSignature,
      );
      if (inserted.changes === 0) {
        return this.recordDesireObservation(observation);
      }
      return { accepted: true, generation: 1, superseded: false };
    }

    if (
      current.internal_id !== null &&
      observation.internalId !== undefined &&
      current.internal_id !== observation.internalId
    ) {
      return {
        accepted: false,
        generation: current.generation,
        superseded: false,
      };
    }
    if (
      observation.sourceVersion !== undefined &&
      current.source_version_kind !== null &&
      current.source_version !== null
    ) {
      if (observation.sourceVersion.kind !== current.source_version_kind) {
        return {
          accepted: false,
          generation: current.generation,
          superseded: false,
        };
      }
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
          this.database.prepare(`
            UPDATE desire_observations
            SET internal_id = ?, updated_at = CURRENT_TIMESTAMP
            WHERE entity_id = ?
              AND source_system_id = ?
              AND source_external_id = ?
              AND target_system_id = ?
              AND generation = ?
          `).run(
            observation.internalId,
            observation.entityId,
            observation.sourceSystemId,
            observation.sourceExternalId,
            observation.targetSystemId,
            current.generation,
          );
        }
        return {
          accepted: true,
          generation: current.generation,
          superseded: false,
        };
      }
      if (
        comparison <= 0
      ) {
        return {
          accepted: false,
          generation: current.generation,
          superseded: false,
        };
      }
    } else if (
      observation.sourceVersion === undefined &&
      !observation.completeSnapshot
    ) {
      if (
        current.complete_snapshot === 0 &&
        current.source_version_kind === null
      ) {
        return this.updateAcceptedDesireObservation(observation, current);
      }
      return {
        accepted: false,
        generation: current.generation,
        superseded: false,
      };
    } else if (
      observation.sourceVersion !== undefined &&
      (current.source_version === null ||
        current.source_version_kind === null) &&
      current.complete_snapshot === 1 &&
      observation.sourceVersion.kind === 'timestamp' &&
      Date.parse(observation.sourceVersion.value) <=
        Date.parse(current.observed_at)
    ) {
      return {
        accepted: false,
        generation: current.generation,
        superseded: false,
      };
    }

    return this.updateAcceptedDesireObservation(observation, current);
  }

  private updateAcceptedDesireObservation(
    observation: DesireObservation,
    current: {
      source_version_kind: 'timestamp' | 'integer' | null;
      source_version: string | null;
      desired_signature: string;
      generation: number;
    },
  ): DesireObservationResult {
    const superseded = current.desired_signature !== observation.desiredSignature;
    const generation = current.generation + (superseded ? 1 : 0);
    const updated = this.database.prepare(`
      UPDATE desire_observations
      SET
        internal_id = COALESCE(?, internal_id),
        source_version_kind = ?,
        source_version = ?,
        observed_at = ?,
        complete_snapshot = ?,
        desired_signature = ?,
        generation = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ?
        AND source_system_id = ?
        AND source_external_id = ?
        AND target_system_id = ?
        AND generation = ?
        AND desired_signature = ?
        AND COALESCE(source_version_kind, '') = COALESCE(?, '')
        AND COALESCE(source_version, '') = COALESCE(?, '')
    `).run(
      observation.internalId ?? null,
      observation.sourceVersion?.kind ?? null,
      observation.sourceVersion?.value ?? null,
      observation.observedAt,
      observation.completeSnapshot ? 1 : 0,
      observation.desiredSignature,
      generation,
      observation.entityId,
      observation.sourceSystemId,
      observation.sourceExternalId,
      observation.targetSystemId,
      current.generation,
      current.desired_signature,
      current.source_version_kind,
      current.source_version,
    );
    if (updated.changes === 0) {
      return this.recordDesireObservation(observation);
    }
    if (superseded) {
      this.supersedeObsoleteActions(observation, generation);
    }
    return { accepted: true, generation, superseded };
  }

  public linkActionToDesire(identity: DesireActionIdentity): void {
    const linked = this.database.prepare(`
      UPDATE actions
      SET
        desire_entity_id = ?,
        desire_internal_id = ?,
        desire_source_system_id = ?,
        desire_source_external_id = ?,
        desire_target_system_id = ?,
        desire_generation = ?
      WHERE transaction_id = ?
        AND action_index = ?
    `).run(
      identity.entityId,
      identity.internalId,
      identity.sourceSystemId,
      identity.sourceExternalId,
      identity.targetSystemId,
      identity.generation,
      identity.transactionId,
      identity.actionIndex,
    );
    if (linked.changes !== 1) {
      throw new Error(
        `Action ${identity.transactionId}#${identity.actionIndex} was not found`,
      );
    }
  }

  public linkActionToCurrentDesire(
    transactionId: string,
    actionIndex: number,
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): boolean {
    const current = this.database.prepare(`
      SELECT source_system_id, source_external_id, generation
      FROM desire_observations
      WHERE entity_id = ?
        AND internal_id = ?
        AND target_system_id = ?
      ORDER BY generation DESC
      LIMIT 1
    `).get(entityId, internalId, targetSystemId) as {
      source_system_id: string;
      source_external_id: string;
      generation: number;
    } | undefined;
    if (current === undefined) return false;
    this.linkActionToDesire({
      transactionId,
      actionIndex,
      entityId,
      internalId,
      sourceSystemId: current.source_system_id,
      sourceExternalId: current.source_external_id,
      targetSystemId,
      generation: current.generation,
    });
    return true;
  }

  public isActionEligibleForDelivery(actionId: string): boolean {
    const     action = this.database.prepare(`
      SELECT
        desire_entity_id, desire_source_system_id,
        desire_source_external_id, desire_target_system_id,
        desire_generation, status, delivery_phase
      FROM actions
      WHERE id = ?
    `).get(actionId) as {
      desire_entity_id: string | null;
      desire_source_system_id: string | null;
      desire_source_external_id: string | null;
      desire_target_system_id: string | null;
      desire_generation: number | null;
      status: string;
      delivery_phase: 'DELIVERY' | 'MAPPING_PERSISTENCE';
    } | undefined;
    if (
      action === undefined ||
      action.desire_entity_id === null ||
      action.desire_source_system_id === null ||
      action.desire_source_external_id === null ||
      action.desire_target_system_id === null ||
      action.desire_generation === null
    ) {
      return action !== undefined;
    }
    const current = this.database.prepare(`
      SELECT generation
      FROM desire_observations
      WHERE entity_id = ?
        AND source_system_id = ?
        AND source_external_id = ?
        AND target_system_id = ?
    `).get(
      action.desire_entity_id,
      action.desire_source_system_id,
      action.desire_source_external_id,
      action.desire_target_system_id,
    ) as { generation: number } | undefined;
    if (current !== undefined && current.generation !== action.desire_generation) {
      if (action.status === 'PROCESSING') return true;
      if (action.delivery_phase === 'MAPPING_PERSISTENCE') return true;
      const latest = this.database.prepare(`
        SELECT ambiguous
        FROM action_delivery_attempts
        WHERE action_id = ?
        ORDER BY attempt_number DESC, rowid DESC
        LIMIT 1
      `).get(actionId) as { ambiguous: number } | undefined;
      return latest?.ambiguous === 1;
    }
    const blocking = this.database.prepare(`
      SELECT 1
      FROM actions
      WHERE desire_entity_id = ?
        AND desire_source_system_id = ?
        AND desire_source_external_id = ?
        AND desire_target_system_id = ?
        AND desire_generation < ?
        AND status IN ('PENDING', 'PROCESSING')
      LIMIT 1
    `).get(
      action.desire_entity_id,
      action.desire_source_system_id,
      action.desire_source_external_id,
      action.desire_target_system_id,
      action.desire_generation,
    );
    return blocking === undefined;
  }

  private supersedeObsoleteActions(
    observation: DesireObservation,
    generation: number,
  ): void {
    this.database.prepare(`
      UPDATE actions
      SET
        status = 'SUPERSEDED',
        delivery_error = 'SUPERSEDED: newer desired state is authoritative'
      WHERE desire_entity_id = ?
        AND desire_source_system_id = ?
        AND desire_source_external_id = ?
        AND desire_target_system_id = ?
        AND desire_generation < ?
        AND status = 'PENDING'
        AND NOT EXISTS (
          SELECT 1
          FROM action_delivery_attempts
          WHERE action_delivery_attempts.action_id = actions.id
            AND action_delivery_attempts.id = (
              SELECT latest.id
              FROM action_delivery_attempts AS latest
              WHERE latest.action_id = actions.id
              ORDER BY latest.attempt_number DESC, latest.rowid DESC
              LIMIT 1
            )
            AND action_delivery_attempts.ambiguous = 1
        )
    `).run(
      observation.entityId,
      observation.sourceSystemId,
      observation.sourceExternalId,
      observation.targetSystemId,
      generation,
    );
  }

  public updateDeliveredProjection(
    entityId: string,
    internalId: string,
    targetSystem: string,
    projection: Readonly<Record<string, unknown>>,
  ): void {
    getSyncEngineIdentityState(this).recordDeliveredProjection({
      entityId,
      internalId,
      targetSystemId: targetSystem,
      projection,
    });
  }

  public markDesiredProjectionsAbsent(
    entityId: string,
    sourceSystemId: string,
    targetSystemId: string,
    pollingRunId: string,
    presentExternalIds: readonly string[],
  ): void {
    const placeholders = presentExternalIds.map(() => '?').join(', ');
    const presenceFilter = placeholders.length === 0
      ? ''
      : `AND source_external_id NOT IN (${placeholders})`;
    this.database.prepare(`
      UPDATE desired_projections
      SET
        source_present = 0,
        polling_run_id = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ?
        AND source_system_id = ?
        AND target_system_id = ?
        ${presenceFilter}
    `).run(
      pollingRunId,
      entityId,
      sourceSystemId,
      targetSystemId,
      ...presentExternalIds,
    );
  }

  public replaceReconciliationMapping(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): void {
    this.replaceMapping(
      entityId,
      internalId,
      log.system_id,
      log.external_id,
    );
  }

  public archiveSupersededReconciliationMappings(
    entityId: string,
    logs: readonly PersistedSyncLog[],
    desiredMappings: ReadonlyMap<string, readonly ReconciliationMappingUpdate[]>,
    outcomes: ReadonlyMap<string, ReconciliationState>,
  ): number {
    let affectedRows = 0;
    const archive = this.database.prepare(`
      UPDATE mappings
      SET
        state = 'ARCHIVED',
        updated_at = CURRENT_TIMESTAMP,
        archived_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    for (const log of logs) {
      const superseded = this.database.prepare(`
        SELECT id, internal_id
        FROM mappings
        WHERE entity_id = ?
          AND system_id = ?
          AND external_id = ?
          AND state IN ('PENDING_MANUAL_REVIEW', 'UNMAPPED')
      `).all(
        entityId,
        log.system_id,
        log.external_id,
      ) as Array<{ id: string; internal_id: string }>;
      const desiredActive = new Set(
        (desiredMappings.get(log.id) ?? [])
          .map((mapping) => mapping.internalId),
      );
      for (const mappingId of selectEngineSupersededMappingIds(
        superseded.map((mapping) => ({
          id: mapping.id,
          internalId: mapping.internal_id,
        })),
        desiredActive,
        outcomes.has(log.id),
      )) {
        affectedRows += archive.run(mappingId).changes;
      }
    }
    return affectedRows;
  }

  public countExclusiveMappingViolations(entityId: string): number {
    const row = this.database.prepare(`
      SELECT COUNT(*) AS count
      FROM (
        SELECT internal_id
        FROM mappings
        WHERE entity_id = ? AND state = 'MAPPED'
        GROUP BY system_id, internal_id
        HAVING COUNT(*) > 1
      )
    `).get(entityId) as { count: number };
    return row.count;
  }

  public hasOtherMappedExternalRecord(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): boolean {
    return this.database.prepare(`
      SELECT 1
      FROM mappings
      WHERE entity_id = ?
        AND system_id = ?
        AND internal_id = ?
        AND external_id != ?
        AND state = 'MAPPED'
      LIMIT 1
    `).get(entityId, log.system_id, internalId, log.external_id) !== undefined;
  }

  public markSyncLogsState(
    logs: readonly PersistedSyncLog[],
    state: ReconciliationState,
  ): void {
    const update = this.database.prepare(`
      UPDATE sync_logs
      SET reconciliation_state = ?,
          reconciled_at = CASE
            WHEN ? = 'MAPPED' THEN COALESCE(reconciled_at, CURRENT_TIMESTAMP)
            ELSE NULL
          END
      WHERE id = ?
    `);
    for (const log of logs) update.run(state, state, log.id);
  }

  public completeReconciliationRun(
    runId: string,
    result: {
      matchedCount: number;
      unmappedCount: number;
      pendingManualReviewCount: number;
      status: 'SUCCESS' | 'PARTIAL';
      policySatisfied: boolean;
    },
  ): void {
    this.database.prepare(`
      UPDATE reconciliation_runs
      SET completed_at = CURRENT_TIMESTAMP,
          matched_count = ?,
          unmapped_count = ?,
          pending_manual_review_count = ?,
          status = ?,
          policy_satisfied = ?,
          status_message = ?
      WHERE id = ?
    `).run(
      result.matchedCount,
      result.unmappedCount,
      result.pendingManualReviewCount,
      result.status,
      result.policySatisfied ? 1 : 0,
      result.policySatisfied
        ? `Reconciliation completed: ${result.matchedCount} matched, ` +
          `${result.unmappedCount} unmapped, ` +
          `${result.pendingManualReviewCount} pending manual review; policy satisfied`
        : `Reconciliation completed: ${result.matchedCount} matched, ` +
          `${result.unmappedCount} unmapped, ` +
          `${result.pendingManualReviewCount} pending manual review; policy unsatisfied`,
      runId,
    );
  }

  public failReconciliationRun(runId: string, message: string): void {
    this.database.prepare(`
      UPDATE reconciliation_runs
      SET completed_at = CURRENT_TIMESTAMP,
          status = 'PARTIAL',
          policy_satisfied = 0,
          status_message = ?
      WHERE id = ?
    `).run(`Reconciliation failed: ${message}`, runId);
  }

  public pragma(
    statement: string,
    options?: { simple?: boolean },
  ): unknown {
    return this.database.pragma(statement, options);
  }

  public checkHealth(): void {
    this.database.prepare('SELECT 1').get();
  }

  public close(): void {
    this.database.close();
  }

}

/**
 * Run all pending migrations.
 * This function is idempotent and safe to call multiple times.
 */
function runMigrations(
  db: Database.Database,
): void {
  // Create a schema version table if it doesn't exist
  db.exec(`
    CREATE TABLE IF NOT EXISTS _schema_version (
      version INTEGER PRIMARY KEY,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Run all migrations in order
  const migrations = [
    { version: 1, name: 'Create triggers table', fn: createTriggersTable },
    { version: 2, name: 'Create dedup_cache table', fn: createDedupCacheTable },
    { version: 3, name: 'Create actions table', fn: createActionsTable },
    { version: 4, name: 'Create results table', fn: createResultsTable },
    { version: 5, name: 'Update triggers table with shipped_to_core_at', fn: updateTriggersTableMigration },
    { version: 6, name: 'Add action processing status', fn: migrateActionsStatus },
    { version: 7, name: 'Add action updated timestamp', fn: migrateActionsUpdatedAt },
    { version: 8, name: 'Add pluggable architecture tables', fn: migratePluggableArchitectureTables },
    { version: 9, name: 'Enforce mapped identity uniqueness', fn: enforceMappedIdentityUniqueness },
    { version: 10, name: 'Canonical TAR action and result tables', fn: migrateCanonicalTarTables },
    { version: 11, name: 'Trigger processing claim timestamp', fn: addTriggerProcessingClaim },
    { version: 12, name: 'Remove Core shipping metadata', fn: removeShippingMetadata },
    {
      version: 13,
      name: 'Separate Trigger Processing and Action Delivery state',
      fn: separateProcessingAndDelivery,
    },
    {
      version: 15,
      name: 'Require published polling snapshots',
      fn: migratePollAndSync,
    },
    {
      version: 16,
      name: 'Persist Sync Schedules and Runs',
      fn: migrateSyncSchedules,
    },
    {
      version: 17,
      name: 'Persist Sync Bootstrap state and reports',
      fn: migrateSyncBootstrap,
    },
    {
      version: 18,
      name: 'Persist Sync Bootstrap review evidence and decisions',
      fn: migrateSyncBootstrapReview,
    },
    {
      version: 19,
      name: 'Persist Sync Bootstrap delivery state',
      fn: migrateSyncBootstrapDelivery,
    },
    {
      version: 20,
      name: 'Persist Action delivery dependencies',
      fn: addActionDependencies,
    },
    {
      version: 21,
      name: 'Persist Desired State generations',
      fn: migrateSyncGenerations,
    },
    {
      version: 22,
      name: 'Persist Sync Schedule Bootstrap Policy',
      fn: migrateSyncScheduleBootstrapPolicy,
    },
    {
      version: 23,
      name: 'Persist Sync Schedule revision',
      fn: migrateSyncScheduleRevision,
    },
    {
      version: 24,
      name: 'Persist awaiting Sync Bootstrap starts',
      fn: migrateSyncBootstrapAwaitingStart,
    },
    {
      version: 25,
      name: 'Use TTL cache for Trigger deduplication',
      fn: migrateTriggerTtlDeduplication,
    },
    {
      version: 26,
      name: 'Persist Action retry deadlines',
      fn: addActionRetryDeadlines,
    },
    {
      version: 27,
      name: 'Complete retry metadata and Polling page persistence',
      fn: completeRetryMetadataPersistence,
    },
  ];

  for (const migration of migrations) {
    const applied = db
      .prepare('SELECT version FROM _schema_version WHERE version = ?')
      .get(migration.version);

    if (!applied) {
      migration.fn(db);
      db.prepare('INSERT INTO _schema_version (version) VALUES (?)').run(migration.version);
    }
  }

}

/**
 * Migration 1: Create triggers table
 * 
 * Stores authoritative Trigger objects.
 * Schema matches ADR-0002 requirements.
 */
function createTriggersTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS triggers (
      id TEXT PRIMARY KEY,
      source_system TEXT NOT NULL,
      event_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      raw_payload JSON NOT NULL,
      idempotency_key TEXT UNIQUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      logged_to_core_at TIMESTAMP,
      status TEXT DEFAULT 'pending',
      UNIQUE(source_system, source_id)
    )
  `);

  // Create indexes for efficient querying
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_triggers_source_created 
      ON triggers(source_system, created_at)
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_triggers_status 
      ON triggers(status)
  `);
}

/**
 * Migration 2: Create dedup_cache table
 * 
 * Stores recently seen event IDs for deduplication.
 * 24-hour TTL is enforced by the application layer.
 * Schema matches ADR-0002 requirements.
 */
function createDedupCacheTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dedup_cache (
      source_system TEXT NOT NULL,
      source_id TEXT NOT NULL,
      seen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (source_system, source_id)
    )
  `);

  // Create index for efficient TTL-based cleanup
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_dedup_cache_seen_at 
      ON dedup_cache(seen_at)
  `);
}

/**
 * Migration 3: Create actions table
 * 
 * Stores Action objects from the TAR logging chain.
 * TAR sequence: Trigger -> Action -> Result
 */
function createActionsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS actions (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL UNIQUE,
      action_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      raw_payload JSON,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      logged_to_core_at TIMESTAMP,
      FOREIGN KEY (transaction_id) REFERENCES triggers(id)
    )
  `);

  // Create indexes for efficient querying
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_actions_transaction_id 
      ON actions(transaction_id)
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_actions_status 
      ON actions(status)
  `);
}

/**
 * Migration 4: Create results table
 * 
 * Stores Result objects from the TAR logging chain.
 * TAR sequence: Trigger -> Action -> Result
 */
function createResultsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS results (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL UNIQUE,
      action_id TEXT NOT NULL,
      status TEXT DEFAULT 'pending',
      message TEXT,
      raw_payload JSON,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      logged_to_core_at TIMESTAMP,
      FOREIGN KEY (transaction_id) REFERENCES triggers(id),
      FOREIGN KEY (action_id) REFERENCES actions(id)
    )
  `);

  // Create indexes for efficient querying
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_results_transaction_id 
      ON results(transaction_id)
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_results_status 
      ON results(status)
  `);
}

/**
 * Migration 5: Update triggers table with shipped_to_core_at column
 * 
 * Adds the shipped_to_core_at column to the triggers table to track
 * when triggers are shipped to Core MCP. This replaces the previously
 * named logged_to_core_at column for consistency with the Core MCP API.
 * 
 * This migration is idempotent and safe to run on existing databases.
 */
function updateTriggersTableMigration(db: Database.Database): void {
  const columns = db.prepare('PRAGMA table_info(triggers)').all() as Array<{
    name: string;
  }>;

  if (!columns.some((column) => column.name === 'shipped_to_core_at')) {
    db.exec(`
      ALTER TABLE triggers ADD COLUMN shipped_to_core_at TIMESTAMP
    `);
  }
}

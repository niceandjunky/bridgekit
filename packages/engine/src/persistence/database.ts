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
  compareSourceVersions,
  parseObservationMetadata,
  sourceVersionFromObservation,
  type DesireActionIdentity,
  type DesireObservation,
  type DesireObservationResult,
} from '../contracts/desire-generation.js';
import type {
  ActivateBootstrapReviewInput,
  ActivateSyncBootstrapCommand,
  ActivatedBootstrapReview,
  BeginSyncBootstrapCommand,
  ApproveBootstrapMappingInput,
  BeginSyncBootstrapInput,
  BootstrapMappingDecisionResult,
  ClassifyBootstrapTargetOnlyInput,
  ClassifySyncBootstrapTargetOnlyCommand,
  FailSyncBootstrapCommand,
  SyncBootstrapReport,
  PollingEntityRegistration,
  PollingRecord,
  PollingSystemRegistration,
  PersistedSyncLog,
  ReconciliationDesiredProjection,
  ReconciliationMappingUpdate,
  CompleteReconciliationCommand,
  PersistedSyncBootstrapRun,
  PersistedSyncBootstrapSnapshots,
  StartSyncBootstrapCommand,
  CompleteSyncProcessInput,
  CompleteSyncBootstrapCommand,
  RecordSyncProcessInput,
  RecordSyncBootstrapActivationInput,
  SyncBootstrapInspectionReviewCase,
  SyncBootstrapInspectionReviewCounts,
  SyncBootstrapInspectionRun,
  SyncBootstrapInspectionSchedule,
  SyncBootstrapActivationRecordResult,
  SyncBootstrapActivationPlan,
  SyncBootstrapPairing,
  InspectSyncBootstrapInput,
  SyncPersistenceBootstrapInspection,
  SyncPersistenceBootstrapRefreshInspection,
  SyncPersistenceCommand,
  SyncPersistenceContributionRegistration,
  SyncPersistenceContributionContext,
  SyncPersistenceContributionOutcome,
  SyncPersistenceContributionEffect,
  SyncPersistenceContributions,
  SyncPersistenceModule,
  RefreshSyncBootstrapCommand,
  ReviewSyncBootstrapPairingCommand,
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
  SyncPersistenceContributionsFactory,
  CompleteSyncTriggerProcessingInput,
  RequestManualSyncRunInput,
  ManualSyncRunRequest,
  InspectSyncScheduleInput,
  SyncScheduleInspection,
  EnableSyncScheduleInput,
  DisableSyncScheduleInput,
  UpdateSyncScheduleRecurrenceInput,
} from '../contracts/sync-persistence.js';
import {
  isSyncPersistenceContributionRegistration,
  SyncPersistenceCommandError,
  SyncBootstrapInspectionError,
} from '../contracts/sync-persistence.js';
import { resolveBootstrapPairing } from '../sync/bootstrap-pairing.js';
import type { ContractRegistry } from '../contracts/host-contribution.js';
import {
  emptyAsyncEntityPersistenceContribution,
  EntityPersistenceRegistry,
  runAsyncEntityPersistenceMigrations,
  type AsyncEntityPersistenceContribution,
  type AsyncEntityPersistenceDatabase,
} from '../contracts/entity-persistence.js';
import { SqliteTarRepository } from './sqlite-tar-repository.js';
import {
  validateActionDependencies,
} from '../contracts/action-dependency.js';
import { SyncScheduleService } from '../sync/schedule.js';
import type {
  SyncScheduleRegistration,
} from '../contracts/sync-schedule.js';
import type { DatabaseSystemConnection } from '../contracts/action-delivery-driver.js';
import {
  openPostgresAppPersistence,
  openReadOnlyPostgresAppPersistence,
} from './postgres-app-persistence.js';
import {
  openMysqlAppPersistence,
  openReadOnlyMysqlAppPersistence,
} from './mysql-app-persistence.js';

type WithoutDatabase<F> = F extends (
  database: Database.Database,
  ...arguments_: infer Arguments
) => infer Result
  ? (...arguments_: Arguments) => Result
  : never;

export type TarPersistence = {
  [Method in keyof SqliteTarRepository]:
    WithoutDatabase<SqliteTarRepository[Method]>;
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));

class BootstrapActivationEvidenceAgeError extends Error {
  public override readonly name = 'BootstrapActivationEvidenceAgeError';
}

export interface PersistenceRunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface PersistenceStatement {
  run(...parameters: unknown[]): PersistenceRunResult;
  get<Row = unknown>(...parameters: unknown[]): Row | undefined;
  all<Row = unknown>(...parameters: unknown[]): Row[];
}

export interface SyncObservability {
  schedules: Array<{
    processName: string;
    enabled: boolean;
    nextDueAt: string;
    activeRunId: string | null;
    leaseOwner: string | null;
    leaseExpiresAt: string | null;
  }>;
  activeRuns: Array<{
    id: string;
    processName: string;
    phase: string;
    attempts: number;
    leaseOwner: string | null;
    leaseExpiresAt: string | null;
    updatedAt: string;
  }>;
  snapshots: {
    success: number;
    incomplete: number;
    records: number;
  };
  actions: {
    pending: number;
    processing: number;
    success: number;
    failed: number;
    retryPending: number;
    ambiguous: number;
    superseded: number;
  };
  oldestReviewCase: {
    id: string;
    syncRunId: string;
    source: 'NORMAL_SYNC' | 'BOOTSTRAP';
    reason: string;
    createdAt: string;
  } | null;
}

export interface AppPersistence {
  readonly driver: 'sqlite';
  readonly open: boolean;
  readonly tar: TarPersistence;
  readonly sync: SyncPersistenceModule & InternalSyncSchedulePersistence;
  transaction<T>(operation: () => T): () => T;
  resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): string | undefined;
  resolveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): string | undefined;
  getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): {
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined;
  replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): void;
  updateDeliveredProjection(
    entityId: string,
    internalId: string,
    targetSystem: string,
    projection: Readonly<Record<string, unknown>>,
  ): void;
  archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): void;
  archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): void;
  isDuplicate(sourceSystem: string, sourceId: string, ttlMs: number): boolean;
  cacheEvent(sourceSystem: string, sourceId: string): void;
  deleteExpiredRecords(retentionDays: number): number;
  deleteExpiredSyncRecords(retentionDays: number): number;
  getSyncObservability(): SyncObservability;
  checkHealth(): void;
  close(): void;
}

export interface AsyncAppPersistenceSession
  extends AsyncEntityPersistenceDatabase {
  readonly dialect: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  transaction<Result>(
    operation: (
      transaction: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result>;
  readonlyTransaction?<Result>(
    operation: (
      transaction: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result>;
  health(): Promise<{
    dialect: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
    healthy: true;
  }>;
  close(): Promise<void>;
}

type AsyncPersistenceMethod<Method> = Method extends
  (...parameters: infer Parameters) => infer Result
  ? (...parameters: Parameters) => Promise<Awaited<Result>>
  : Method;

export type AsyncPersistenceModule<Module extends object> = {
  [Method in keyof Module]: AsyncPersistenceMethod<Module[Method]>;
};

export interface AsyncAppPersistenceTransaction {
  readonly tar: AsyncPersistenceModule<TarPersistence>;
  readonly sync: AsyncPersistenceModule<
    SyncPersistenceModule & InternalSyncSchedulePersistence
  >;
  execute<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    parameters?: readonly unknown[],
  ): Promise<{ rows: Row[]; affectedRows: number }>;
  resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): Promise<string | undefined>;
  resolveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<string | undefined>;
  getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<{
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined>;
  replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void>;
  updateDeliveredProjection(
    entityId: string,
    internalId: string,
    targetSystem: string,
    projection: Readonly<Record<string, unknown>>,
  ): Promise<void>;
  archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<void>;
  archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void>;
  isDuplicate(
    sourceSystem: string,
    sourceId: string,
    ttlMs: number,
  ): Promise<boolean>;
  cacheEvent(sourceSystem: string, sourceId: string): Promise<void>;
  deleteExpiredRecords(retentionDays: number): Promise<number>;
  deleteExpiredSyncRecords(retentionDays: number): Promise<number>;
  getSyncObservability(): Promise<SyncObservability>;
}

export interface AsyncAppPersistence
  extends AsyncAppPersistenceTransaction, AsyncEntityPersistenceDatabase {
  readonly driver: AsyncAppPersistenceSession['dialect'];
  readonly open: boolean;
  transaction<Result>(
    operation: (
      transaction: AsyncAppPersistenceTransaction,
    ) => Promise<Result>,
  ): Promise<Result>;
  migrate(
    contribution: AsyncEntityPersistenceContribution,
    registry?: unknown,
  ): Promise<void>;
  checkHealth(): Promise<{
    dialect: AsyncAppPersistenceSession['dialect'];
    healthy: true;
  }>;
  close(): Promise<void>;
}

interface BootstrapEvidenceLog {
  id: string;
  system_id: string;
  external_id: string;
  identity_projection: string;
  transfer_projection: string;
  polling_run_id: string;
}

interface BootstrapPairingReviewCase {
  id: string;
  system_id: string;
  external_id: string;
  candidate_ids: string;
  proposal: string;
}

interface ReviewableBootstrapRun {
  source_system_id: string;
  target_system_id: string;
  source_polling_run_id: string;
  target_polling_run_id: string;
}

interface BootstrapPairingDecision {
  sourceSystemRecordId: string;
  targetSystemRecordId: string;
  decision: 'APPROVE_MAPPING' | 'REJECT_PAIRING';
  reviewer: string;
  reason: string;
  sourcePollingRunId: string;
  targetPollingRunId: string;
  reviewedAt: string;
}

function pairingForCandidate(
  reviewCase: BootstrapPairingReviewCase,
  candidateRecordId: string,
  run: ReviewableBootstrapRun,
): SyncBootstrapPairing {
  return resolveBootstrapPairing({
    reviewCaseSystemId: reviewCase.system_id,
    reviewCaseSystemRecordId: reviewCase.external_id,
    candidateSystemRecordId: candidateRecordId,
    sourceSystemId: run.source_system_id,
  });
}

function currentBootstrapPairingDecisions(
  proposal: Record<string, unknown>,
  run: ReviewableBootstrapRun,
): BootstrapPairingDecision[] {
  const decisions = Array.isArray(proposal.pairingDecisions)
    ? proposal.pairingDecisions as BootstrapPairingDecision[]
    : [];
  return decisions.filter((entry) =>
    entry.sourcePollingRunId === run.source_polling_run_id &&
    entry.targetPollingRunId === run.target_polling_run_id
  );
}
function addBootstrapPairingDecision(
  reviewCase: BootstrapPairingReviewCase,
  decision: BootstrapPairingDecision,
  run: ReviewableBootstrapRun,
): {
  proposal: Record<string, unknown>;
  state: 'OPEN' | 'RESOLVED';
  decision: 'APPROVE_MAPPING' | 'REJECT_PAIRING';
  approvalValid: boolean;
} {
  const proposal = JSON.parse(
    reviewCase.proposal,
  ) as Record<string, unknown>;
  const currentDecisions = currentBootstrapPairingDecisions(proposal, run);
  const otherApproval = currentDecisions.find((entry) =>
    entry.decision === 'APPROVE_MAPPING' &&
    (
      entry.sourceSystemRecordId !== decision.sourceSystemRecordId ||
      entry.targetSystemRecordId !== decision.targetSystemRecordId
    ),
  );
  if (decision.decision === 'APPROVE_MAPPING' && otherApproval !== undefined) {
    throw new Error(
      'Bootstrap record already has a different approved generated-ID mapping',
    );
  }
  const decisions = [
    ...currentDecisions.filter((entry) =>
      entry.sourceSystemRecordId !== decision.sourceSystemRecordId ||
      entry.targetSystemRecordId !== decision.targetSystemRecordId
    ),
    decision,
  ];
  const candidateIds = JSON.parse(reviewCase.candidate_ids) as string[];
  const decisionForCandidate = (candidateId: string) => {
    const pairing = pairingForCandidate(reviewCase, candidateId, run);
    return decisions.find((entry) =>
      entry.sourceSystemRecordId === pairing.sourceSystemRecordId &&
      entry.targetSystemRecordId === pairing.targetSystemRecordId
    );
  };
  const allCandidatesResolved = candidateIds.length > 0 &&
    candidateIds.every((candidateId) =>
      decisionForCandidate(candidateId) !== undefined
    );
  const approved = decisions.filter(({ decision: pairDecision }) =>
    pairDecision === 'APPROVE_MAPPING'
  );
  const state = allCandidatesResolved && approved.length <= 1
    ? 'RESOLVED'
    : 'OPEN';
  const selectedApproval = approved[0];
  if (selectedApproval === undefined) {
    delete proposal.approvedSourceSystemRecordId;
    delete proposal.approvedTargetSystemRecordId;
    proposal.rejectedSourceSystemRecordId =
      decision.sourceSystemRecordId;
    proposal.rejectedTargetSystemRecordId =
      decision.targetSystemRecordId;
  } else {
    proposal.approvedSourceSystemRecordId =
      selectedApproval.sourceSystemRecordId;
    proposal.approvedTargetSystemRecordId =
      selectedApproval.targetSystemRecordId;
  }
  proposal.pairingDecisions = decisions;
  return {
    proposal,
    state,
    decision: approved.length === 0
      ? 'REJECT_PAIRING'
      : 'APPROVE_MAPPING',
    approvalValid: state === 'RESOLVED',
  };
}

function parseSqlTimestamp(value: string): Date {
  return new Date(`${value.replace(' ', 'T')}Z`);
}

function buildBootstrapEvidence(
  record: {
    systemId: string;
    externalId: string;
    candidateIds: string[];
  },
  logsByRecord: ReadonlyMap<string, BootstrapEvidenceLog>,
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
      candidate.system_id !== record.systemId &&
      record.candidateIds.includes(candidate.external_id),
    )
    .map((candidate) => ({
      systemId: candidate.system_id,
      systemRecordId: candidate.external_id,
      syncLogId: candidate.id,
      pollingRunId: candidate.polling_run_id,
      normalized: JSON.parse(candidate.identity_projection),
    }))
    .sort((left, right) =>
      left.systemRecordId.localeCompare(right.systemRecordId),
    );
  return {
    systemId: ownLog.system_id,
    systemRecordId: ownLog.external_id,
    syncLogId: ownLog.id,
    pollingRunId: ownLog.polling_run_id,
    normalized: JSON.parse(ownLog.identity_projection),
    candidates,
  };
}

function buildBootstrapProposal(
  record: SyncBootstrapReport['records'][number],
  evidence: Record<string, unknown>,
  snapshotLogs: readonly BootstrapEvidenceLog[],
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
      ({ system_id, external_id }) =>
        system_id === sourceSystemId &&
        external_id === record.externalId,
    );
    return {
      kind: 'CREATE',
      sourceSystemRecordId: record.externalId,
      payload: sourceLog === undefined
        ? {}
        : JSON.parse(sourceLog.transfer_projection),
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
    ({ system_id, external_id }) =>
      system_id === sourceSystemId &&
      external_id === sourceSystemRecordId,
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
      : JSON.parse(sourceLog.transfer_projection),
  };
}

function retainedBootstrapOutcomeProposal(
  previous: {
    evidence: string;
    proposal: string;
    decision: string | null;
    approved_source_polling_run_id: string | null;
    approved_target_polling_run_id: string | null;
    approval_valid: number;
  } | undefined,
  evidenceJson: string,
  proposal: Record<string, unknown>,
  report: SyncBootstrapReport,
  record: SyncBootstrapReport['records'][number],
): { proposal: Record<string, unknown> } {
  if (previous === undefined || previous.approval_valid !== 1) {
    return { proposal };
  }
  const previousProposal = JSON.parse(previous.proposal) as Record<
    string,
    unknown
  >;
  const previousEvidence = JSON.parse(previous.evidence) as Record<
    string,
    unknown
  >;
  const evidence = JSON.parse(evidenceJson) as Record<string, unknown>;
  const sourceMatches =
    record.outcome === 'UNMANAGED' ||
    previous.approved_source_polling_run_id === report.sourcePollingRunId;
  if (
    !sourceMatches ||
    previous.approved_target_polling_run_id !== report.targetPollingRunId ||
    stableBootstrapJson(previousEvidence) !== stableBootstrapJson(evidence) ||
    stableBootstrapJson(withoutBootstrapReviewFields(previousProposal)) !==
      stableBootstrapJson(withoutBootstrapReviewFields(proposal))
  ) {
    return { proposal };
  }
  if (
    previous.decision === 'APPROVE_MAPPING' &&
    typeof previousProposal.approvedSourceSystemRecordId === 'string' &&
    typeof previousProposal.approvedTargetSystemRecordId === 'string'
  ) {
    return {
      proposal: {
        ...proposal,
        approvedMapping: {
          sourceSystemRecordId:
            previousProposal.approvedSourceSystemRecordId,
          targetSystemRecordId:
            previousProposal.approvedTargetSystemRecordId,
          mappingKey: 'System Record ID',
        },
      },
    };
  }
  if (previous.decision === 'CLASSIFY_TARGET_ONLY') {
    return {
      proposal: {
        ...proposal,
        approvedClassification: 'UNMANAGED',
      },
    };
  }
  return { proposal };
}

function withoutBootstrapReviewFields(
  proposal: Record<string, unknown>,
): Record<string, unknown> {
  const base = { ...proposal };
  for (const field of [
    'approvedSourceSystemRecordId',
    'approvedTargetSystemRecordId',
    'rejectedSourceSystemRecordId',
    'rejectedTargetSystemRecordId',
    'approvedClassification',
    'reviewer',
    'reason',
    'reviewedAt',
    'pairingDecisions',
    'approvedMapping',
  ]) {
    delete base[field];
  }
  return base;
}

function stableBootstrapJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableBootstrapJson).join(',')}]`;
  }
  if (typeof value !== 'object' || value === null) {
    return JSON.stringify(value) ?? 'undefined';
  }
  return `{${
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) =>
        `${JSON.stringify(key)}:${stableBootstrapJson(entry)}`)
      .join(',')
  }}`;
}

export interface DatabaseConnection extends AppPersistence {
  readonly syncContext: SyncPersistenceContributionContext;
  prepare(sql: string): PersistenceStatement;
  transaction<T>(operation: () => T): () => T;
  exec(sql: string): this;
  pragma(statement: string, options?: { simple?: boolean }): unknown;
}

export type SyncPersistenceContributionsProvider =
  | SyncPersistenceContributions
  | SyncPersistenceContributionsFactory;

export interface AppPersistenceOptions {
  driver: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  connection: string;
  entityPersistence?: AsyncEntityPersistenceContribution;
  syncContributions?: SyncPersistenceContributionsProvider;
  session?: AsyncAppPersistenceSession;
  databaseConfiguration?: DatabaseSystemConnection;
  sessionFactory?: AsyncAppPersistenceSessionFactory;
  sessionModule?: string;
}

export type AsyncAppPersistenceSessionFactory = (
  connection: DatabaseSystemConnection,
) => Promise<AsyncAppPersistenceSession>;

export type OpenedSyncPersistence =
  | (SyncPersistenceModule & { close(): Promise<void> })
  | (AsyncPersistenceModule<SyncPersistenceModule> & {
      readonly asynchronous: true;
      close(): Promise<void>;
    });

export interface OpenSyncPersistenceOptions {
  driver: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  connection: string;
  entityPersistence?: AsyncEntityPersistenceContribution;
  readonly?: boolean;
  session?: AsyncAppPersistenceSession;
  databaseConfiguration?: DatabaseSystemConnection;
  sessionFactory?: AsyncAppPersistenceSessionFactory;
  sessionModule?: string;
}

interface InternalSyncSchedulePersistence {
  lockSyncSchedule(processName: string): void;
  advanceSyncProcess(
    input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult;
  completeSyncClaim(
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult;
}

export interface SetSyncProcessPhaseCommand {
  kind: 'SET_SYNC_PROCESS_PHASE';
  syncRunId: string;
  leaseOwner: string;
  leaseFenceAt?: string;
  phase: 'POLLING' | 'RECONCILING' | 'ACTIONS_READY';
  pollingRunId?: string;
  reconciliationRunId?: string;
}

export interface CompleteSyncClaimCommand {
  kind: 'COMPLETE_SYNC_CLAIM';
  syncRunId: string;
  leaseOwner: string;
  leaseFenceAt?: string;
  pollingRunId: string;
  reconciliationRunId: string;
  sourceSystemId: string;
  targetSystemId: string;
  entityId: string;
  result: CompleteReconciliationCommand['result'];
}

type InternalSyncPersistenceLifecycleCommand =
  | SyncPersistenceLifecycleCommand
  | SetSyncProcessPhaseCommand
  | CompleteSyncClaimCommand;

type InternalSyncPersistenceCommand =
  | SyncPersistenceCommand
  | InternalSyncPersistenceLifecycleCommand;

interface SyncBootstrapInspectionPersistence {
  getBootstrapRun(
    bootstrapRunId: string,
  ): SyncBootstrapInspectionRun | undefined;
  getLatestBootstrapRun(
    processName: string,
  ): SyncBootstrapInspectionRun | undefined;
  getBootstrapReviewCounts(
    bootstrapRunId: string,
  ): SyncBootstrapInspectionReviewCounts;
  listCurrentBootstrapReviewCases(
    bootstrapRunId: string,
  ): SyncBootstrapInspectionReviewCase[];
  getSyncSchedule(
    processName: string,
  ): SyncBootstrapInspectionSchedule | undefined;
  close(): void;
}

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

export type MappingState =
  | 'UNMAPPED'
  | 'PENDING_MANUAL_REVIEW'
  | 'MAPPED'
  | 'ARCHIVED';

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

export function initializeAppPersistence(
  options: AppPersistenceOptions,
  contractRegistry?: ContractRegistry,
): AppPersistence {
  if (options.driver !== 'sqlite') {
    throw new Error(
      `APP Database driver ${options.driver} is Planned; the only Current driver is sqlite`,
    );
  }
  return initializeDatabase(
    options.connection,
    contractRegistry,
    options.entityPersistence,
    options.syncContributions,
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

export async function openAsyncAppPersistence(
  options: AppPersistenceOptions,
  contractRegistry?: ContractRegistry,
): Promise<AsyncAppPersistence & {
  readonly connection: DatabaseConnection | AsyncAppPersistence;
}> {
  if (options.driver !== 'sqlite') {
    if (
      options.driver === 'postgres' ||
      options.driver === 'mysql' ||
      options.driver === 'mariadb'
    ) {
      const session = options.session ?? await createConfiguredDatabaseSession(
        options.databaseConfiguration ?? {
          type: options.driver,
          connectionString: options.connection,
          tls: {
            enabled: false,
            rejectUnauthorized: true,
          },
          pool: {
            maxConnections: 5,
            acquisitionTimeoutMs: 5000,
            idleTimeoutMs: 30000,
          },
        },
        options.sessionFactory,
        options.sessionModule,
      );
      const asynchronous = options.driver === 'postgres'
        ? await openPostgresAppPersistence(
            session,
            options.entityPersistence,
            contractRegistry,
            options.syncContributions,
          )
        : await openMysqlAppPersistence(
            session,
            options.entityPersistence,
            contractRegistry,
            options.syncContributions,
          );
      return Object.assign(asynchronous, {
        connection: asynchronous,
      });
    }

    throw new Error(
      `APP Database driver ${options.driver} is Planned; ` +
        'the only Current driver is sqlite',
    );
  }
  const entityPersistence =
    options.entityPersistence ?? emptyAsyncEntityPersistenceContribution;
  const persistence = initializeDatabase(
    options.connection,
    contractRegistry,
    entityPersistence,
    options.syncContributions,
  );
  const asynchronous = createSqliteAsyncAppPersistence(persistence);
  try {
    await asynchronous.migrate(entityPersistence, contractRegistry);
    return Object.assign(asynchronous, { connection: persistence });
  } catch (error) {
    await asynchronous.close();
    throw error;
  }
}

export async function openSyncPersistence(
  options: OpenSyncPersistenceOptions,
  contractRegistry?: ContractRegistry,
  syncContributions: SyncPersistenceContributionsProvider = {},
): Promise<OpenedSyncPersistence> {
  if (
    options.driver !== 'sqlite' &&
    options.driver !== 'postgres' &&
    options.driver !== 'mysql' &&
    options.driver !== 'mariadb'
  ) {
    throw new SyncBootstrapInspectionError(
      `APP Database driver ${options.driver} is Planned; ` +
        'the only Current driver is sqlite',
    );
  }

  if (options.readonly !== true) {
    const persistence = await openAsyncAppPersistence({
      driver: options.driver,
      connection: options.connection,
      entityPersistence: options.entityPersistence,
      syncContributions,
      databaseConfiguration: options.databaseConfiguration,
      session: options.session,
      sessionFactory: options.sessionFactory,
      sessionModule: options.sessionModule,
    }, contractRegistry);
    if (isAsyncAppPersistence(persistence.connection)) {
      return Object.assign(persistence.sync, {
        asynchronous: true as const,
        close: () => persistence.close(),
      });
    }
    return Object.assign(persistence.connection.sync, {
      close: () => persistence.close(),
    });
  }

  if (options.driver !== 'sqlite') {
    const session = options.session ?? await createConfiguredDatabaseSession(
      options.databaseConfiguration ?? {
        type: options.driver,
        connectionString: options.connection,
        tls: {
          enabled: false,
          rejectUnauthorized: true,
        },
        pool: {
          maxConnections: 5,
          acquisitionTimeoutMs: 5000,
          idleTimeoutMs: 30000,
        },
      },
      options.sessionFactory,
      options.sessionModule,
    );
    const persistence = options.driver === 'postgres'
      ? openReadOnlyPostgresAppPersistence(
          session,
          options.entityPersistence,
          syncContributions,
        )
      : openReadOnlyMysqlAppPersistence(
          session,
          options.entityPersistence,
          syncContributions,
        );
    return Object.assign(persistence.sync, {
      asynchronous: true as const,
      close: () => persistence.close(),
    });
  }

  let database: Database.Database;
  try {
    database = new Database(options.connection, {
      readonly: true,
      fileMustExist: true,
    });
  } catch (error) {
    throw new SyncBootstrapInspectionError(
      `Unable to open the APP Database at ${options.connection}: ` +
        inspectionErrorMessage(error),
    );
  }
  const persistence = new SqliteAppPersistence(database);
  return Object.assign(persistence.sync, {
    close: async () => persistence.close(),
  });
}

async function createConfiguredDatabaseSession(
  connection: DatabaseSystemConnection,
  sessionFactory?: AsyncAppPersistenceSessionFactory,
  sessionModule?: string,
): Promise<AsyncAppPersistenceSession> {
  if (sessionFactory !== undefined) {
    return sessionFactory(connection);
  }
  if (sessionModule === undefined) {
    throw new Error(
      'PostgreSQL APP persistence requires a Baseline Database Session ' +
        'factory or module',
    );
  }
  const module = await import(sessionModule) as {
    createDatabaseAdapter?: AsyncAppPersistenceSessionFactory;
  };
  if (typeof module.createDatabaseAdapter !== 'function') {
    throw new Error(
      `Database Session module ${sessionModule} does not export ` +
        'createDatabaseAdapter',
    );
  }
  return module.createDatabaseAdapter(connection);
}

function isAsyncAppPersistence(
  persistence: DatabaseConnection | AsyncAppPersistence,
): persistence is AsyncAppPersistence {
  return persistence.driver !== 'sqlite';
}

const optionalInspectionText = z.string().nullish()
  .transform((value) => value ?? undefined);
const optionalInspectionFlag = z.union([z.literal(0), z.literal(1)]).nullish()
  .transform((value) => value === null || value === undefined
    ? undefined
    : value === 1);

const inspectionJsonText = (description: string) => z.string()
  .transform((value, context) => {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      context.addIssue({
        code: 'custom',
        message: `${description} is not valid JSON`,
      });
      return z.NEVER;
    }
  });

const bootstrapInspectionRunSchema = z.object({
  id: z.string().min(1),
  process_name: z.string().min(1),
  status: z.enum([
    'AWAITING_START',
    'BOOTSTRAPPING',
    'AWAITING_REVIEW',
    'AWAITING_ACTIVATION',
    'SUCCESS',
    'FAILED',
  ]),
  sync_run_id: z.string().min(1),
  started_at: z.string().min(1),
  completed_at: optionalInspectionText,
  error_message: optionalInspectionText,
  source_system_id: z.string().min(1),
  target_system_id: optionalInspectionText,
  source_polling_run_id: optionalInspectionText,
  target_polling_run_id: optionalInspectionText,
  schedule_was_enabled: optionalInspectionFlag,
  delivery_status: z.enum(['PENDING', 'SUCCESS', 'FAILED']).nullable(),
}).superRefine((run, context) => {
  if (
    run.status !== 'AWAITING_START' &&
    run.status !== 'BOOTSTRAPPING' &&
    run.target_system_id === undefined
  ) {
    context.addIssue({
      code: 'custom',
      path: ['target_system_id'],
      message: 'Required after Bootstrap polling starts',
    });
  }
});

const bootstrapInspectionCountsSchema = z.object({
  current: z.number().int().min(0),
  open: z.number().int().min(0),
  resolved: z.number().int().min(0),
});

const bootstrapInspectionScheduleSchema = z.object({
  enabled: z.union([z.literal(0), z.literal(1)]),
  next_due_at: z.string().min(1),
});

const bootstrapInspectionReviewCaseSchema = z.object({
  id: z.string().min(1),
  bootstrap_run_id: z.string().min(1),
  system_id: z.string().min(1),
  external_id: z.string().min(1),
  reason: z.string().min(1),
  outcome: optionalInspectionText,
  state: z.enum(['OPEN', 'RESOLVED']),
  candidate_ids: inspectionJsonText('candidate_ids')
    .pipe(z.array(z.string())),
  snapshot_status: z.literal('CURRENT'),
  proposal: inspectionJsonText('proposal')
    .pipe(z.object({ kind: z.string().min(1) }).loose()),
});

const BOOTSTRAP_INSPECTION_RUN_COLUMNS = `
  id, process_name, status, sync_run_id, started_at, completed_at,
  error_message, source_system_id, target_system_id,
  source_polling_run_id, target_polling_run_id, schedule_was_enabled,
  delivery_status
`;

function inspectionIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
}

function parseBootstrapInspectionRow<Schema extends z.ZodType>(
  schema: Schema,
  row: unknown,
  description: string,
): z.output<Schema> {
  const parsed = schema.safeParse(row);
  if (!parsed.success) {
    throw new SyncBootstrapInspectionError(
      `${description} in the APP Database is malformed: ` +
        inspectionIssues(parsed.error),
    );
  }
  return parsed.data;
}

function inspectionErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function inspectBootstrapData<Result>(
  description: string,
  operation: () => Result,
): Result {
  try {
    return operation();
  } catch (error) {
    if (error instanceof SyncBootstrapInspectionError) {
      throw error;
    }
    throw new SyncBootstrapInspectionError(
      `Unable to inspect ${description} in the APP Database: ` +
        inspectionErrorMessage(error),
    );
  }
}

class SqliteSyncBootstrapInspectionPersistence
  implements SyncBootstrapInspectionPersistence {
  private closed = false;

  public constructor(private readonly database: Database.Database) {}

  public getBootstrapRun(
    bootstrapRunId: string,
  ): SyncBootstrapInspectionRun | undefined {
    return inspectBootstrapData('Bootstrap run', () => {
      const row = this.connection().prepare(`
        SELECT ${BOOTSTRAP_INSPECTION_RUN_COLUMNS}
        FROM sync_bootstrap_runs
        WHERE id = ?
      `).get(bootstrapRunId);
      return row === undefined ? undefined : this.parseRun(row);
    });
  }

  public getLatestBootstrapRun(
    processName: string,
  ): SyncBootstrapInspectionRun | undefined {
    return inspectBootstrapData('latest Bootstrap run', () => {
      const row = this.connection().prepare(`
        SELECT ${BOOTSTRAP_INSPECTION_RUN_COLUMNS}
        FROM sync_bootstrap_runs
        WHERE process_name = ?
        ORDER BY started_at DESC, rowid DESC
        LIMIT 1
      `).get(processName);
      return row === undefined ? undefined : this.parseRun(row);
    });
  }

  public getBootstrapReviewCounts(
    bootstrapRunId: string,
  ): SyncBootstrapInspectionReviewCounts {
    return inspectBootstrapData('Bootstrap review counts', () => {
      const row = this.connection().prepare(`
        SELECT
          COUNT(*) AS current,
          COALESCE(SUM(CASE WHEN state = 'OPEN' THEN 1 ELSE 0 END), 0)
            AS open,
          COALESCE(SUM(CASE WHEN state = 'RESOLVED' THEN 1 ELSE 0 END), 0)
            AS resolved
        FROM sync_bootstrap_review_cases
        WHERE bootstrap_run_id = ?
          AND required_for_activation = 1
          AND snapshot_status = 'CURRENT'
      `).get(bootstrapRunId);
      const parsed = parseBootstrapInspectionRow(
        bootstrapInspectionCountsSchema,
        row,
        'Review case count data',
      );
      return {
        current: parsed.current,
        open: parsed.open,
        resolved: parsed.resolved,
      };
    });
  }

  public listCurrentBootstrapReviewCases(
    bootstrapRunId: string,
  ): SyncBootstrapInspectionReviewCase[] {
    return inspectBootstrapData('Bootstrap review cases', () => {
      const rows = this.connection().prepare(`
        SELECT id, bootstrap_run_id, system_id, external_id, reason,
               outcome, state, candidate_ids, snapshot_status, proposal
        FROM sync_bootstrap_review_cases
        WHERE bootstrap_run_id = ?
          AND required_for_activation = 1
          AND snapshot_status = 'CURRENT'
        ORDER BY created_at ASC, rowid ASC
      `).all(bootstrapRunId);

      return rows.map((row) => {
        const caseId = typeof row === 'object'
            && row !== null
            && 'id' in row
          ? String(row.id)
          : '(unknown)';
        const parsed = parseBootstrapInspectionRow(
          bootstrapInspectionReviewCaseSchema,
          row,
          `Review case ${caseId}`,
        );
        return {
          caseId: parsed.id,
          bootstrapRunId: parsed.bootstrap_run_id,
          systemId: parsed.system_id,
          externalId: parsed.external_id,
          reason: parsed.reason,
          outcome: parsed.outcome,
          state: parsed.state,
          candidateRecordIds: parsed.candidate_ids,
          snapshotStatus: parsed.snapshot_status,
          proposalKind: parsed.proposal.kind,
        };
      });
    });
  }

  public getSyncSchedule(
    processName: string,
  ): SyncBootstrapInspectionSchedule | undefined {
    return inspectBootstrapData('Sync Schedule', () => {
      const row = this.connection().prepare(`
        SELECT enabled, next_due_at
        FROM sync_schedules
        WHERE process_name = ?
      `).get(processName);
      if (row === undefined) {
        return undefined;
      }
      const parsed = parseBootstrapInspectionRow(
        bootstrapInspectionScheduleSchema,
        row,
        `Schedule data for process ${processName}`,
      );
      return {
        enabled: parsed.enabled === 1,
        nextDueAt: parsed.next_due_at,
      };
    });
  }

  public close(): void {
    if (!this.closed) {
      this.database.close();
      this.closed = true;
    }
  }

  private connection(): Database.Database {
    if (this.closed || !this.database.open) {
      throw new SyncBootstrapInspectionError(
        'Sync Bootstrap inspection persistence is closed',
      );
    }
    return this.database;
  }

  private parseRun(row: unknown): SyncBootstrapInspectionRun {
    const parsed = parseBootstrapInspectionRow(
      bootstrapInspectionRunSchema,
      row,
      'Bootstrap run data',
    );
    return {
      id: parsed.id,
      processName: parsed.process_name,
      status: parsed.status,
      syncRunId: parsed.sync_run_id,
      startedAt: parsed.started_at,
      completedAt: parsed.completed_at,
      errorMessage: parsed.error_message,
      sourceSystemId: parsed.source_system_id,
      targetSystemId: parsed.target_system_id,
      sourceSnapshotId: parsed.source_polling_run_id,
      targetSnapshotId: parsed.target_polling_run_id,
      scheduleWasEnabled: parsed.schedule_was_enabled,
      ...(parsed.delivery_status === null
        ? {}
        : { deliveryStatus: parsed.delivery_status }),
    };
  }
}

export function openReadOnlySyncBootstrapInspection(
  options: Pick<AppPersistenceOptions, 'driver' | 'connection'>,
): SyncBootstrapInspectionPersistence {
  if (options.driver !== 'sqlite') {
    throw new SyncBootstrapInspectionError(
      `APP Database driver ${options.driver} is Planned; ` +
        'the only Current inspection driver is sqlite',
    );
  }
  try {
    return new SqliteSyncBootstrapInspectionPersistence(
      new Database(options.connection, {
        readonly: true,
        fileMustExist: true,
      }),
    );
  } catch (error) {
    throw new SyncBootstrapInspectionError(
      `Unable to open the APP Database at ${options.connection}: ` +
        inspectionErrorMessage(error),
    );
  }
}

export function checkAppPersistenceHealth(
  persistence: AppPersistence,
): void {
  persistence.checkHealth();
}

interface SyncPersistenceStorage {
  setSyncProcessPhase(input: {
    syncRunId: string;
    leaseOwner: string;
    leaseFenceAt?: string;
    phase: 'POLLING' | 'RECONCILING' | 'ACTIONS_READY';
  }): void;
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
  ): string;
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
  ): void;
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
  ): void;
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
  ): void;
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
  failSyncBootstrap(bootstrapRunId: string, message: string): void;
  getLatestSyncBootstrapRun(
    processName: string,
  ): PersistedSyncBootstrapRun | undefined;
  getSyncBootstrapSnapshots(
    bootstrapRunId: string,
  ): PersistedSyncBootstrapSnapshots | undefined;
  isSyncBootstrapRequired(processName: string): boolean;
  resolveSyncBootstrapPairing(
    input: ApproveBootstrapMappingInput,
    decision: 'APPROVE_MAPPING' | 'REJECT_PAIRING',
  ): BootstrapMappingDecisionResult;
  classifySyncBootstrapTargetOnly(
    input: ClassifyBootstrapTargetOnlyInput,
  ): void;
  activateSyncBootstrapReview(
    input: ActivateBootstrapReviewInput,
  ): ActivatedBootstrapReview;
  getSyncBootstrapActivationPlan(
    bootstrapRunId: string,
  ): SyncBootstrapActivationPlan;
  recordSyncBootstrapActivation(
    input: RecordSyncBootstrapActivationInput,
  ): SyncBootstrapActivationRecordResult;
  recordSyncProcess(input: RecordSyncProcessInput): void;
  completeSyncProcess(input: CompleteSyncProcessInput): void;
  updateSyncProcessDeliveryStatus(transactionId: string): void;
  updateSyncBootstrapDeliveryStatus(transactionId: string): void;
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
    return new SyncScheduleService(this.#persistence).requestManualRun(
      input.processName,
      input.requestedAt,
    );
  }

  public inspectSyncSchedule(
    input: InspectSyncScheduleInput,
  ): SyncScheduleInspection {
    return new SyncScheduleService(this.#persistence).inspect(
      input.processName,
      input.now,
    );
  }

  public enableSyncSchedule(
    input: EnableSyncScheduleInput,
  ): SyncScheduleRegistration {
    return new SyncScheduleService(this.#persistence).enable(
      input.processName,
      input.now,
    );
  }

  public disableSyncSchedule(
    input: DisableSyncScheduleInput,
  ): SyncScheduleRegistration {
    return new SyncScheduleService(this.#persistence).disable(
      input.processName,
    );
  }

  public updateSyncScheduleRecurrence(
    input: UpdateSyncScheduleRecurrenceInput,
  ): SyncScheduleInspection {
    return new SyncScheduleService(this.#persistence).updateRecurrence(input);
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
          message: error instanceof Error ? error.message : String(error),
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
      for (const mapping of input.mappings) {
        this.#execute({ kind: 'REPLACE_MAPPING', ...mapping });
      }
      this.#execute({
        kind: 'RECORD_SYNC_ACTION_SET',
        transactionId: input.transactionId,
        actions: input.actions,
      });
      for (const desire of input.desires) {
        if (desire.observed) {
          this.#execute({
            kind: 'LINK_ACTION_TO_DESIRE',
            identity: {
              ...desire.identity,
              transactionId: input.transactionId,
              actionIndex: desire.actionIndex,
            },
          });
        } else {
          this.#execute({
            kind: 'LINK_ACTION_TO_CURRENT_DESIRE',
            transactionId: input.transactionId,
            actionIndex: desire.actionIndex,
            entityId: desire.entityId,
            internalId: desire.internalId,
            targetSystemId: desire.targetSystemId,
          });
        }
      }
      this.#persistence.tar.updateTriggerStatus(
        input.transactionId,
        'processed',
      );
      this.#execute({
        kind: 'COMPLETE_SYNC_PROCESS',
        transactionId: input.transactionId,
      });
    })();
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
    return this.#persistence.getMappedTargetState(
      entityId,
      internalId,
      targetSystemId,
    );
  }

  public resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): string | undefined {
    return this.#persistence.resolveCanonicalIdentity(
      entityId,
      systemId,
      externalId,
    );
  }

  public hasActiveSyncMapping(
    entityId: string,
    internalId: string,
  ): boolean {
    return this.#database.prepare(`
      SELECT 1
      FROM mappings
      WHERE entity_id = ? AND internal_id = ? AND state = 'MAPPED'
      LIMIT 1
    `).get(entityId, internalId) !== undefined;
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
    const row = this.#database.prepare(`
      SELECT raw_payload
      FROM triggers
      WHERE id = ?
    `).get(transactionId) as { raw_payload: string } | undefined;
    if (row === undefined) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Process occurrence ${transactionId} was not found`,
      );
    }
    let payload: unknown;
    try {
      payload = JSON.parse(row.raw_payload);
    } catch (error) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Process occurrence ${transactionId} has invalid payload`,
        { cause: error },
      );
    }
    const parsed = z.object({
      processName: z.string(),
      syncRunId: z.string(),
      status: z.enum(['COMPLETE', 'PARTIAL']),
      recordCount: z.number().int().nonnegative(),
      reviewCount: z.number().int().nonnegative(),
    }).passthrough().safeParse(payload);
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
    const row = this.#database.prepare(`
      SELECT
        status,
        matched_count,
        unmapped_count,
        pending_manual_review_count,
        policy_satisfied
      FROM reconciliation_runs
      WHERE id = ?
    `).get(reconciliationRunId) as {
      status: string;
      matched_count: number;
      unmapped_count: number;
      pending_manual_review_count: number;
      policy_satisfied: number | null;
    } | undefined;
    if (
      row === undefined ||
      (row.status !== 'SUCCESS' && row.status !== 'PARTIAL')
    ) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Reconciliation occurrence ${reconciliationRunId} was not complete`,
      );
    }
    return {
      reconciliationRunId,
      state: row.status,
      matchedCount: row.matched_count,
      unmappedCount: row.unmapped_count,
      pendingManualReviewCount: row.pending_manual_review_count,
      policySatisfied: Boolean(row.policy_satisfied),
    };
  }

  public async acquirePolling(
    input: AcquirePollingInput,
  ): Promise<SyncPersistencePollingResult> {
    try {
      if (!this.#database.open) {
        throw new Error('APP database is unavailable');
      }
      const completed = this.getCompletedPollingRun(
        input.system.id,
        input.entity.id,
        input.syncRunId,
      );
      if (completed !== undefined) {
        return {
          ...this.genericResult(
            'COMPLETE_POLLING',
            'POLLING_RUN',
            completed.pollingRunId,
            'SUCCESS',
            { recordCount: completed.recordCount },
          ),
          recordCount: completed.recordCount,
        };
      }
      this.ensurePollingEntities(input.system, input.entity);
      this.#persistence.beginPollingRun(
        input.pollingRunId,
        input.system.id,
        input.entity.id,
      );
      const records = await input.loadRecords();
      if (records.length === 0 && input.allowEmptySnapshot !== true) {
        throw new Error(input.emptySnapshotMessage);
      }
      const pollingRunId = this.#persistence.completePollingRun(
        input.pollingRunId,
        input.system.id,
        input.entity.id,
        input.syncRunId,
        records,
        input.preserveMappings === undefined
          ? undefined
          : { preserveMappings: input.preserveMappings },
      );
      return this.pollingResult('COMPLETE_POLLING', pollingRunId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (this.#database.open) {
        try {
          this.#persistence.failPollingRun(
            input.pollingRunId,
            `${input.failureName}: ${message}`,
          );
        } catch (loggingError) {
          const loggingMessage = loggingError instanceof Error
            ? loggingError.message
            : String(loggingError);
          throw new Error(
            `${input.failureName}: ${message}; ` +
              `polling failure logging failed: ${loggingMessage}`,
            { cause: loggingError },
          );
        }
      }
      throw new Error(`${input.failureName}: ${message}`, { cause: error });
    }
  }

  public getLatestBootstrapRun(
    processName: string,
  ): PersistedSyncBootstrapRun | undefined {
    return this.#persistence.getLatestSyncBootstrapRun(processName);
  }

  public getBootstrapSnapshots(
    bootstrapRunId: string,
  ): PersistedSyncBootstrapSnapshots | undefined {
    return this.#persistence.getSyncBootstrapSnapshots(bootstrapRunId);
  }

  public isBootstrapRequired(processName: string): boolean {
    return this.#persistence.isSyncBootstrapRequired(processName);
  }

  public getCompletedPollingRun(
    systemId: string,
    entityId: string,
    syncRunId: string,
  ): { pollingRunId: string; recordCount: number } | undefined {
    return this.#persistence.getCompletedPollingRun(
      systemId,
      entityId,
      syncRunId,
    );
  }

  public getLatestCompletePollingRunId(
    systemId: string,
    entityId: string,
  ): string | undefined {
    return this.#persistence.getLatestCompletePollingRunId(systemId, entityId);
  }

  public listLatestSyncLogs(
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[] {
    return this.#persistence.listLatestSyncLogs(systemId, entityId);
  }

  public listSyncLogsForPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[] {
    return this.#persistence.listSyncLogsForPollingRun(
      pollingRunId,
      systemId,
      entityId,
    );
  }

  public findReconciliationIdentity(
    entityId: string,
    log: PersistedSyncLog,
    state: ReconciliationState | 'ACTIVE' | 'ARCHIVED',
  ): string | undefined {
    return this.#persistence.findReconciliationIdentity(entityId, log, state);
  }

  public countExclusiveMappingViolations(entityId: string): number {
    return this.#persistence.countExclusiveMappingViolations(entityId);
  }

  public hasOtherMappedExternalRecord(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): boolean {
    return this.#persistence.hasOtherMappedExternalRecord(
      entityId,
      log,
      internalId,
    );
  }

  public isActionEligibleForDelivery(actionId: string): boolean {
    return this.#persistence.isActionEligibleForDelivery(actionId);
  }

  public updateDeliveryStatus(transactionId: string): void {
    this.#persistence.transaction(() => {
      this.#persistence.updateSyncBootstrapDeliveryStatus(transactionId);
      this.#persistence.updateSyncProcessDeliveryStatus(transactionId);
    })();
  }

  public inspectBootstrap(
    input: InspectSyncBootstrapInput,
  ): SyncPersistenceBootstrapInspection {
    const run = (
      input.bootstrapRunId === undefined
        ? this.#database.prepare(`
            SELECT id, process_name, status, sync_run_id, started_at,
                   completed_at, error_message, source_system_id,
                   target_system_id, source_polling_run_id,
                   target_polling_run_id, schedule_was_enabled, delivery_status
            FROM sync_bootstrap_runs
            WHERE process_name = ?
            ORDER BY started_at DESC, rowid DESC
            LIMIT 1
          `).get(input.processName)
        : this.#database.prepare(`
            SELECT id, process_name, status, sync_run_id, started_at,
                   completed_at, error_message, source_system_id,
                   target_system_id, source_polling_run_id,
                   target_polling_run_id, schedule_was_enabled, delivery_status
            FROM sync_bootstrap_runs
            WHERE id = ?
          `).get(input.bootstrapRunId)
    ) as {
      id: string;
      process_name: string;
      status: SyncBootstrapInspectionRun['status'];
      sync_run_id: string;
      started_at: string;
      completed_at: string | null;
      error_message: string | null;
      source_system_id: string;
      target_system_id: string | null;
      source_polling_run_id: string | null;
      target_polling_run_id: string | null;
      schedule_was_enabled: number | null;
      delivery_status: 'PENDING' | 'SUCCESS' | 'FAILED' | null;
    } | undefined;
    if (run === undefined) {
      throw new Error(
        input.bootstrapRunId === undefined
          ? `No ${input.processName} Sync Bootstrap run exists`
          : `Sync Bootstrap run ${input.bootstrapRunId} was not found`,
      );
    }
    if (run.process_name !== input.processName) {
      throw new Error(
        `Sync Bootstrap run ${run.id} belongs to ${run.process_name}, ` +
          `not ${input.processName}`,
      );
    }

    const reviewRows = this.#database.prepare(`
      SELECT id, bootstrap_run_id, system_id, external_id, reason, outcome,
             state, candidate_ids, snapshot_status, proposal, updated_at
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
      ORDER BY id
    `).all(run.id) as Array<{
      id: string;
      bootstrap_run_id: string;
      system_id: string;
      external_id: string;
      reason: string;
      outcome: string | null;
      state: 'OPEN' | 'RESOLVED';
      candidate_ids: string;
      snapshot_status: string;
      proposal: string;
      updated_at: string;
    }>;
    const cases = reviewRows.flatMap((review) => {
      if (review.snapshot_status !== 'CURRENT') return [];
      let proposal: { kind?: unknown };
      let candidateRecordIds: unknown;
      try {
        proposal = JSON.parse(review.proposal) as { kind?: unknown };
        candidateRecordIds = JSON.parse(review.candidate_ids) as unknown;
      } catch (error) {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Bootstrap review case ${review.id} contains malformed data`,
          { cause: error },
        );
      }
      if (
        typeof proposal.kind !== 'string' ||
        !Array.isArray(candidateRecordIds) ||
        !candidateRecordIds.every((id) => typeof id === 'string')
      ) {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Bootstrap review case ${review.id} has malformed proposal data`,
        );
      }
      return [{
        caseId: review.id,
        bootstrapRunId: review.bootstrap_run_id,
        systemId: review.system_id,
        externalId: review.external_id,
        reason: review.reason,
        outcome: review.outcome ?? undefined,
        state: review.state,
        candidateRecordIds,
        snapshotStatus: 'CURRENT' as const,
        proposalKind: proposal.kind,
      }];
    });
    const schedule = this.#database.prepare(`
      SELECT enabled, next_due_at
      FROM sync_schedules
      WHERE process_name = ?
    `).get(input.processName) as
      | { enabled: number; next_due_at: string }
      | undefined;
    const activation = this.#database.prepare(`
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
    const revision = createHash('sha256')
      .update(JSON.stringify({ run, reviewRows, schedule, activation }))
      .digest('hex');

    return {
      revision,
      bootstrapRunId: run.id,
      processName: run.process_name,
      phase: run.status,
      syncRunId: run.sync_run_id,
      startedAt: run.started_at,
      completedAt: run.completed_at ?? undefined,
      errorMessage: run.error_message ?? undefined,
      sourceSystemId: run.source_system_id,
      targetSystemId: run.target_system_id ?? undefined,
      sourceSnapshotId: run.source_polling_run_id ?? undefined,
      targetSnapshotId: run.target_polling_run_id ?? undefined,
      ...(run.delivery_status === null || activation === undefined
        ? {}
        : { deliveryStatus: run.delivery_status }),
      ...(activation === undefined
        ? {}
        : {
            triggerId: activation.id,
            actionCount: activation.action_count,
            actionCounts: {
              pending: activation.pending_count,
              processing: activation.processing_count,
              success: activation.success_count,
              failed: activation.failed_count,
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
        enabled: schedule === undefined ? undefined : schedule.enabled === 1,
        nextDueAt: schedule?.next_due_at,
        wasEnabledBeforeBootstrap:
          run.schedule_was_enabled === null
            ? undefined
            : run.schedule_was_enabled === 1,
      },
    };
  }

  public beginBootstrap(
    input: Omit<BeginSyncBootstrapCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection {
    return this.#execute({ kind: 'BEGIN_BOOTSTRAP', ...input });
  }

  public startBootstrap(
    input: Omit<StartSyncBootstrapCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection {
    return this.#execute({ kind: 'START_BOOTSTRAP', ...input });
  }

  public completeBootstrap(
    input: Omit<CompleteSyncBootstrapCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection {
    return this.#execute({ kind: 'COMPLETE_BOOTSTRAP', ...input });
  }

  public failBootstrap(
    input: Omit<FailSyncBootstrapCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection {
    return this.#execute({ kind: 'FAIL_BOOTSTRAP', ...input });
  }

  public async activateBootstrap(
    input: Omit<ActivateSyncBootstrapCommand, 'kind'>,
  ): Promise<SyncPersistenceBootstrapInspection> {
    return this.entitySession.transaction(async () =>
      await this.#execute({ kind: 'ACTIVATE_BOOTSTRAP', ...input }));
  }

  public refreshBootstrap(
    input: Omit<RefreshSyncBootstrapCommand, 'kind'>,
  ): Promise<SyncPersistenceBootstrapRefreshInspection> {
    return this.#execute({ kind: 'REFRESH_BOOTSTRAP', ...input });
  }

  public reviewBootstrapPairing(
    input: ReviewSyncBootstrapPairingCommand,
  ): SyncPersistenceBootstrapInspection {
    return this.#execute(input);
  }

  public classifyBootstrapTargetOnly(
    input: Omit<ClassifySyncBootstrapTargetOnlyCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection {
    return this.#execute({
      kind: 'CLASSIFY_BOOTSTRAP_TARGET_ONLY',
      ...input,
    });
  }

  public lockSyncSchedule(processName: string): void {
    void processName;
  }

  public advanceSyncProcess(
    input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult {
    try {
      return this.#execute({ kind: 'SET_SYNC_PROCESS_PHASE', ...input });
    } catch (error) {
      throw this.translateLeaseContention(error, input);
    }
  }

  public completeSyncClaim(
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult {
    try {
      return this.#execute({ kind: 'COMPLETE_SYNC_CLAIM', ...input });
    } catch (error) {
      throw this.translateLeaseContention(error, input);
    }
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
      const latest = this.#persistence.getLatestSyncBootstrapRun(
        command.processName,
      );
      if (
        latest !== undefined &&
        latest.id === command.bootstrapRunId &&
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
        latest.id !== command.bootstrapRunId
      ) {
        if (latest.status !== 'FAILED') {
          throw new SyncPersistenceCommandError(
            'INVALID_PHASE',
            `Sync Bootstrap run ${latest.id} has phase ${latest.status} ` +
              'and cannot be replaced',
          );
        }
        this.#persistence.awaitSyncBootstrap({
          bootstrapRunId: command.bootstrapRunId,
          processName: command.processName,
          sourceSystemId: command.sourceSystemId,
          targetSystemId: command.targetSystemId,
          entityId: command.entityId,
          syncRunId: command.syncRunId,
        });
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
      }
      this.#persistence.beginSyncBootstrap({
        bootstrapRunId: command.bootstrapRunId,
        processName: command.processName,
        sourceSystemId: command.sourceSystemId,
        targetSystemId: command.targetSystemId,
        entityId: command.entityId,
        syncRunId: command.syncRunId,
      });
      return this.inspectBootstrap({
        processName: command.processName,
        bootstrapRunId: command.bootstrapRunId,
      });
    }
    if (command.kind === 'START_BOOTSTRAP') {
      return this.#database.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        this.assertRevision(inspection, command.expectedRevision);
        const latest = this.#persistence.getLatestSyncBootstrapRun(
          command.processName,
        );
        if (latest?.id !== command.bootstrapRunId) {
          throw new SyncPersistenceCommandError(
            'STALE_EVIDENCE',
            `Sync Bootstrap run ${command.bootstrapRunId} is not the latest run`,
          );
        }
        if (inspection.phase !== 'AWAITING_START') {
          throw new SyncPersistenceCommandError(
            'INVALID_PHASE',
            `Sync Bootstrap run ${inspection.bootstrapRunId} has phase ` +
              `${inspection.phase} and cannot start`,
          );
        }
        const started = this.#database.prepare(`
          UPDATE sync_bootstrap_runs
          SET status = 'BOOTSTRAPPING'
          WHERE id = ?
            AND status = 'AWAITING_START'
        `).run(command.bootstrapRunId);
        if (started.changes !== 1) {
          throw new SyncPersistenceCommandError(
            'INVALID_PHASE',
            `Sync Bootstrap run ${command.bootstrapRunId} could not start`,
          );
        }
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
      })();
    }
    if (command.kind === 'COMPLETE_BOOTSTRAP') {
      return this.#database.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        this.assertRevision(inspection, command.expectedRevision);
        if (inspection.phase !== 'BOOTSTRAPPING') {
          throw new SyncPersistenceCommandError(
            'INVALID_PHASE',
            `Sync Bootstrap run ${inspection.bootstrapRunId} has phase ` +
              `${inspection.phase} and cannot complete`,
          );
        }
        if (
          command.report.bootstrapRunId !== command.bootstrapRunId ||
          command.report.processName !== command.processName ||
          command.report.syncRunId !== inspection.syncRunId ||
          command.report.sourceSystemId !== inspection.sourceSystemId ||
          command.report.targetSystemId !== inspection.targetSystemId
        ) {
          throw new SyncPersistenceCommandError(
            'CORRUPT_STATE',
            `Bootstrap completion contribution returned mismatched ` +
              'authoritative identities',
          );
        }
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
        this.assertRevision(inspection, command.expectedRevision);
        if (inspection.phase !== 'BOOTSTRAPPING') {
          throw new SyncPersistenceCommandError(
            'INVALID_PHASE',
            `Sync Bootstrap run ${inspection.bootstrapRunId} has phase ` +
              `${inspection.phase} and cannot fail`,
          );
        }
        this.#persistence.failSyncBootstrap(
          command.bootstrapRunId,
          command.message,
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
        this.assertRevision(inspection, command.expectedRevision);
        this.assertReviewable(
          inspection,
          command.expectedSourcePollingRunId,
          command.expectedTargetPollingRunId,
        );
        this.#persistence.resolveSyncBootstrapPairing(
          {
            bootstrapRunId: command.bootstrapRunId,
            expectedSourcePollingRunId:
              command.expectedSourcePollingRunId,
            expectedTargetPollingRunId:
              command.expectedTargetPollingRunId,
            sourceSystemRecordId: command.sourceSystemRecordId,
            targetSystemRecordId: command.targetSystemRecordId,
            reviewer: command.reviewer,
            reason: command.reason,
          },
          command.kind === 'APPROVE_BOOTSTRAP_PAIRING'
            ? 'APPROVE_MAPPING'
            : 'REJECT_PAIRING',
        );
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
        this.assertRevision(inspection, command.expectedRevision);
        this.assertReviewable(
          inspection,
          command.expectedSourcePollingRunId,
          command.expectedTargetPollingRunId,
        );
        this.#persistence.classifySyncBootstrapTargetOnly({
          bootstrapRunId: command.bootstrapRunId,
          expectedSourcePollingRunId:
            command.expectedSourcePollingRunId,
          expectedTargetPollingRunId:
            command.expectedTargetPollingRunId,
          targetSystemRecordId: command.targetSystemRecordId,
          classification: command.classification,
          reviewer: command.reviewer,
          reason: command.reason,
        });
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
      })();
    }
    if (command.kind === 'ACTIVATE_BOOTSTRAP') {
      return (async () => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        this.assertRevision(inspection, command.expectedRevision);
        if (
          inspection.phase !== 'AWAITING_REVIEW' &&
          inspection.phase !== 'AWAITING_ACTIVATION'
        ) {
          throw new SyncPersistenceCommandError(
            'INVALID_PHASE',
            `Sync Bootstrap run ${inspection.bootstrapRunId} has phase ` +
              `${inspection.phase} and cannot be activated`,
          );
        }
        this.assertBootstrapEvidence(
          inspection,
          command.expectedSourcePollingRunId,
          command.expectedTargetPollingRunId,
        );
        if (inspection.reviewCounts.open !== 0) {
          throw new SyncPersistenceCommandError(
              'UNRESOLVED_REVIEW',
              `Sync Bootstrap run ${inspection.bootstrapRunId} has ` +
                `${inspection.reviewCounts.open} unresolved review cases`,
          );
        }
        const contribution = this.contributions.bootstrapActivation;
        if (
          contribution === undefined ||
          contribution.processName !== command.processName
        ) {
          throw new SyncPersistenceCommandError(
            'MISSING_CONTRIBUTION',
            `No Bootstrap activation contribution is registered for ` +
              command.processName,
          );
        }

        try {
          this.#persistence.activateSyncBootstrapReview({
            bootstrapRunId: command.bootstrapRunId,
            expectedSourcePollingRunId:
              command.expectedSourcePollingRunId,
            expectedTargetPollingRunId:
              command.expectedTargetPollingRunId,
            reviewer: command.reviewer,
            reason: command.reason,
            maximumSnapshotAgeMs: command.maximumSnapshotAgeMs,
            now: command.now,
          });
        } catch (error) {
          if (error instanceof BootstrapActivationEvidenceAgeError) {
            throw new SyncPersistenceCommandError(
              'OVER_AGE_EVIDENCE',
              error.message,
              { cause: error },
            );
          }
          throw error;
        }
        const plan = this.#persistence.getSyncBootstrapActivationPlan(
          command.bootstrapRunId,
        );
        let effects: Awaited<ReturnType<typeof contribution.contribute>>;
        try {
          effects = await contribution.contribute(plan, {
            bootstrapRunId: command.bootstrapRunId,
            sourcePollingRunId: command.expectedSourcePollingRunId,
            targetPollingRunId: command.expectedTargetPollingRunId,
          });
        } catch (error) {
          throw new SyncPersistenceCommandError(
            'CONTRIBUTION_FAILED',
            `Bootstrap activation contribution failed for ` +
              command.processName,
            { cause: error },
          );
        }
        for (const mapping of effects.mappingEffects ?? []) {
          this.#execute({ kind: 'REPLACE_MAPPING', ...mapping });
        }
        for (const desired of effects.desiredProjectionEffects ?? []) {
          this.#execute({
            kind: 'UPSERT_DESIRED_PROJECTION',
            ...desired,
          });
        }
        this.#persistence.recordSyncBootstrapActivation({
          transactionId: command.bootstrapRunId,
          ...effects,
        });
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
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
          const message = error instanceof Error
            ? error.message
            : String(error);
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
          const invariant = outcome.invariant as {
            recordCount?: unknown;
            reviewCount?: unknown;
          };
          if (
            evidence.transactionId !==
              outcome.effects.recordSyncProcess.transactionId ||
            typeof processPayload.processName !== 'string' ||
            evidence.processName !== processPayload.processName ||
            evidence.state !== outcome.state ||
            evidence.syncRunId !== processPayload.syncRunId ||
            evidence.recordCount !== processPayload.recordCount ||
            evidence.reviewCount !== processPayload.reviewCount ||
            evidence.recordCount !== invariant.recordCount ||
            evidence.reviewCount !== invariant.reviewCount
          ) {
            throw new SyncPersistenceCommandError(
              'CONTRIBUTION_FAILED',
              `Sync contribution ${command.contribution} failed to persist ` +
                'its process effect',
            );
          }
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
          const invariant = outcome.invariant as {
            matchedCount?: unknown;
            unmappedCount?: unknown;
            pendingManualReviewCount?: unknown;
            policySatisfied?: unknown;
          };
          if (
            evidence.reconciliationRunId !== effect.reconciliationRunId ||
            evidence.state !== outcome.state ||
            evidence.matchedCount !== effect.result.matchedCount ||
            evidence.unmappedCount !== effect.result.unmappedCount ||
            evidence.pendingManualReviewCount !==
              effect.result.pendingManualReviewCount ||
            evidence.policySatisfied !== effect.result.policySatisfied ||
            evidence.matchedCount !== invariant.matchedCount ||
            evidence.unmappedCount !== invariant.unmappedCount ||
            evidence.pendingManualReviewCount !==
              invariant.pendingManualReviewCount ||
            evidence.policySatisfied !== invariant.policySatisfied
          ) {
            throw new SyncPersistenceCommandError(
              'CONTRIBUTION_FAILED',
              `Sync contribution ${command.contribution} failed to persist ` +
                'its reconciliation effect',
            );
          }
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
      const polling = command.pollingRunId === undefined
        ? this.#database.prepare(`
            SELECT id, status
            FROM polling_runs
            WHERE system_id = ?
              AND entity_id = ?
            ORDER BY started_at DESC, rowid DESC
            LIMIT 1
          `).get(command.sourceSystemId, command.entityId) as
            | { id: string; status: string }
            | undefined
        : this.#database.prepare(`
            SELECT id, status
            FROM polling_runs
            WHERE id = ?
              AND sync_run_id = ?
              AND system_id = ?
              AND entity_id = ?
          `).get(
            command.pollingRunId,
            command.syncRunId,
            command.sourceSystemId,
            command.entityId,
          ) as { id: string; status: string } | undefined;
      if (polling?.status !== 'SUCCESS') {
        const message = 'Reconciliation requires a complete source snapshot';
        this.#database.transaction(() => {
          this.#persistence.beginReconciliationRun(
            command.reconciliationRunId,
            command.sourceSystemId,
            command.targetSystemId,
            command.entityId,
          );
          this.#persistence.failReconciliationRun(
            command.reconciliationRunId,
            message,
          );
        })();
        throw new SyncPersistenceCommandError(
          'INVALID_PHASE',
          `${message} for run ${command.reconciliationRunId}`,
        );
      }
      this.#persistence.beginReconciliationRun(
        command.reconciliationRunId,
        command.sourceSystemId,
        command.targetSystemId,
        command.entityId,
      );
      return this.reconciliationResult(
        command.kind,
        command.reconciliationRunId,
      );
    }
    if (command.kind === 'COMPLETE_RECONCILIATION') {
      this.#persistence.completeReconciliationRun(
        command.reconciliationRunId,
        command.result,
      );
      return this.reconciliationResult(
        command.kind,
        command.reconciliationRunId,
      );
    }
    if (command.kind === 'FAIL_RECONCILIATION') {
      this.#persistence.failReconciliationRun(
        command.reconciliationRunId,
        command.message,
      );
      return this.reconciliationResult(
        command.kind,
        command.reconciliationRunId,
      );
    }
    if (command.kind === 'SET_SYNC_PROCESS_PHASE') {
      const activeRun = this.#database.prepare(`
        SELECT phase
        FROM sync_runs
        WHERE id = ?
          AND lease_owner = ?
          AND completed_at IS NULL
          AND (? IS NULL OR lease_expires_at > ?)
      `).get(
        command.syncRunId,
        command.leaseOwner,
        command.leaseFenceAt ?? null,
        command.leaseFenceAt ?? null,
      ) as
        | { phase: string }
        | undefined;
      if (activeRun === undefined) {
        throw new SyncPersistenceCommandError(
          command.leaseFenceAt === undefined
            ? 'INVALID_PHASE'
            : 'LEASE_LOST',
          `Sync Run ${command.syncRunId} has no active lease for ` +
            command.leaseOwner,
        );
      }
      const allowedPreviousPhases: Readonly<Record<
        'POLLING' | 'RECONCILING' | 'ACTIONS_READY',
        readonly string[]
      >> = {
        POLLING: ['PENDING_POLL', 'POLLING'],
        RECONCILING: ['POLLING', 'RECONCILING'],
        ACTIONS_READY: ['RECONCILING', 'ACTIONS_READY'],
      };
      if (!allowedPreviousPhases[command.phase].includes(activeRun.phase)) {
        throw new SyncPersistenceCommandError(
          'INVALID_PHASE',
          `Sync Run ${command.syncRunId} cannot advance from ` +
            `${activeRun.phase} to ${command.phase}`,
        );
      }
      if (command.phase === 'RECONCILING') {
        const completedPolling = command.pollingRunId === undefined
          ? undefined
          : this.#database.prepare(`
          SELECT id
          FROM polling_runs
          WHERE id = ?
            AND sync_run_id = ?
            AND status = 'SUCCESS'
          LIMIT 1
        `).get(command.pollingRunId, command.syncRunId);
        if (completedPolling === undefined) {
          throw new SyncPersistenceCommandError(
            'INVALID_PHASE',
            `Sync Run ${command.syncRunId} cannot reconcile before ` +
              'a Poll Run completes',
          );
        }
      }
      if (command.phase === 'ACTIONS_READY') {
        const pollingRunId = command.pollingRunId;
        const reconciliationRunId = command.reconciliationRunId;
        const completedReconciliation =
          pollingRunId === undefined || reconciliationRunId === undefined
            ? undefined
            : this.#database.prepare(`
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
                LIMIT 1
              `).get(
                pollingRunId,
                command.syncRunId,
                reconciliationRunId,
              );
        if (completedReconciliation === undefined) {
          throw new SyncPersistenceCommandError(
            'INVALID_PHASE',
            `Sync Run ${command.syncRunId} requires a completed ` +
              'Reconciliation Run before Actions are ready',
          );
        }
      }
      this.#persistence.setSyncProcessPhase({
        syncRunId: command.syncRunId,
        leaseOwner: command.leaseOwner,
        phase: command.phase,
        ...(command.leaseFenceAt === undefined
          ? {}
          : { leaseFenceAt: command.leaseFenceAt }),
      });
      return this.syncRunResult(command.kind, command.syncRunId);
    }
    if (command.kind === 'COMPLETE_SYNC_CLAIM') {
      return this.#database.transaction(() => {
        this.#execute({
          kind: 'SET_SYNC_PROCESS_PHASE',
          syncRunId: command.syncRunId,
          leaseOwner: command.leaseOwner,
          ...(command.leaseFenceAt === undefined
            ? {}
            : { leaseFenceAt: command.leaseFenceAt }),
          phase: 'RECONCILING',
          pollingRunId: command.pollingRunId,
        });
        this.#execute({
          kind: 'BEGIN_RECONCILIATION',
          reconciliationRunId: command.reconciliationRunId,
          syncRunId: command.syncRunId,
          pollingRunId: command.pollingRunId,
          sourceSystemId: command.sourceSystemId,
          targetSystemId: command.targetSystemId,
          entityId: command.entityId,
        });
        this.#execute({
          kind: 'COMPLETE_RECONCILIATION',
          reconciliationRunId: command.reconciliationRunId,
          result: command.result,
        });
        return this.#execute({
          kind: 'SET_SYNC_PROCESS_PHASE',
          syncRunId: command.syncRunId,
          leaseOwner: command.leaseOwner,
          ...(command.leaseFenceAt === undefined
            ? {}
            : { leaseFenceAt: command.leaseFenceAt }),
          phase: 'ACTIONS_READY',
          pollingRunId: command.pollingRunId,
          reconciliationRunId: command.reconciliationRunId,
        });
      })();
    }
    if (command.kind === 'RECORD_SYNC_PROCESS') {
      this.#persistence.recordSyncProcess({
        transactionId: command.transactionId,
        sourceSystem: command.sourceSystem,
        eventType: command.eventType,
        sourceId: command.sourceId,
        payload: command.payload,
        createTrigger: command.createTrigger,
      });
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
      const changed = this.#persistence.upsertDesiredProjection(
        command.entityId,
        command.desired,
      );
      return this.genericResult(
        command.kind,
        'DESIRED_PROJECTION',
        `${command.entityId}:${command.desired.internalId}:` +
          command.desired.targetSystemId,
        changed ? 'UPDATED' : 'UNCHANGED',
      );
    }
    if (command.kind === 'MARK_DESIRED_PROJECTIONS_ABSENT') {
      this.#persistence.markDesiredProjectionsAbsent(
        command.entityId,
        command.sourceSystemId,
        command.targetSystemId,
        command.pollingRunId,
        command.presentExternalIds,
      );
      const absences = this.#database.prepare(`
        SELECT
          desired.internal_id,
          desired.source_external_id,
          target.external_id AS target_external_id
        FROM desired_projections AS desired
        INNER JOIN mappings AS source
          ON source.entity_id = desired.entity_id
         AND source.internal_id = desired.internal_id
         AND source.system_id = desired.source_system_id
         AND source.external_id = desired.source_external_id
         AND source.state = 'MAPPED'
        LEFT JOIN mappings AS target
          ON target.entity_id = desired.entity_id
         AND target.internal_id = desired.internal_id
         AND target.system_id = desired.target_system_id
         AND target.state = 'MAPPED'
        WHERE desired.entity_id = ?
          AND desired.source_system_id = ?
          AND desired.target_system_id = ?
          AND desired.source_present = 0
          AND desired.polling_run_id = ?
      `).all(
        command.entityId,
        command.sourceSystemId,
        command.targetSystemId,
        command.pollingRunId,
      ) as Array<{
        internal_id: string;
        source_external_id: string;
        target_external_id: string | null;
      }>;
      const authoritativeAbsences = absences.map((absence) => ({
        internalId: absence.internal_id,
        sourceExternalId: absence.source_external_id,
        ...(absence.target_external_id === null
          ? {}
          : { targetExternalId: absence.target_external_id }),
      }));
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
      const desired = this.#database.prepare(`
        SELECT 1
        FROM desired_projections
        WHERE entity_id = ?
          AND internal_id = ?
          AND source_system_id = ?
          AND source_external_id = ?
          AND target_system_id = ?
          AND source_present = 0
      `).get(
        command.entityId,
        command.internalId,
        command.sourceSystemId,
        command.sourceExternalId,
        command.targetSystemId,
      );
      if (desired === undefined) {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Entity ${command.internalId} is not in a delivered-absence state`,
        );
      }
      const archive = this.#database.prepare(`
        UPDATE mappings
        SET
          state = 'ARCHIVED',
          archived_at = COALESCE(archived_at, CURRENT_TIMESTAMP),
          updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ?
          AND internal_id = ?
          AND system_id = ?
          AND external_id = ?
          AND state = 'MAPPED'
      `);
      archive.run(
        command.entityId,
        command.internalId,
        command.sourceSystemId,
        command.sourceExternalId,
      );
      archive.run(
        command.entityId,
        command.internalId,
        command.targetSystemId,
        command.targetExternalId,
      );
      this.#database.prepare(`
        UPDATE desired_projections
        SET
          delivered_projection = NULL,
          delivered_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ?
          AND internal_id = ?
          AND source_system_id = ?
          AND source_external_id = ?
          AND target_system_id = ?
          AND source_present = 0
      `).run(
        command.entityId,
        command.internalId,
        command.sourceSystemId,
        command.sourceExternalId,
        command.targetSystemId,
      );
      const remaining = this.#database.prepare(`
        SELECT 1
        FROM mappings
        WHERE entity_id = ?
          AND internal_id = ?
          AND state = 'MAPPED'
        LIMIT 1
      `).get(command.entityId, command.internalId);
      const hasActiveMappings = remaining !== undefined;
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
      const result = this.#persistence.recordDesireObservation(
        command.observation,
      );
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
      this.#persistence.linkActionToDesire(command.identity);
      return this.genericResult(
        command.kind,
        'ACTION_DESIRE',
        `${command.identity.transactionId}:${command.identity.actionIndex}`,
        `GENERATION_${command.identity.generation}`,
      );
    }
    if (command.kind === 'LINK_ACTION_TO_CURRENT_DESIRE') {
      this.#persistence.linkActionToCurrentDesire(
        command.transactionId,
        command.actionIndex,
        command.entityId,
        command.internalId,
        command.targetSystemId,
      );
      return this.genericResult(
        command.kind,
        'ACTION_DESIRE',
        `${command.transactionId}:${command.actionIndex}`,
        'CURRENT_GENERATION',
      );
    }
    if (command.kind === 'UPSERT_RECONCILIATION_MAPPING') {
      this.#persistence.upsertReconciliationMapping(
        command.entityId,
        command.mapping,
      );
      return this.genericResult(
        command.kind,
        'RECONCILIATION_MAPPING',
        `${command.entityId}:${command.mapping.log.id}`,
        command.mapping.state,
      );
    }
    if (command.kind === 'REPLACE_RECONCILIATION_MAPPING') {
      this.#persistence.replaceReconciliationMapping(
        command.entityId,
        command.log,
        command.internalId,
      );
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
      this.#persistence.archiveSupersededReconciliationMappings(
        command.entityId,
        command.logs,
        command.desiredMappings,
        command.outcomes,
      );
      return this.genericResult(
        command.kind,
        'RECONCILIATION_MAPPING',
        `${command.entityId}:${command.logs.length}`,
        'ARCHIVED',
      );
    }
    if (command.kind === 'MARK_SYNC_LOGS_STATE') {
      this.#persistence.markSyncLogsState(command.logs, command.state);
      return this.genericResult(
        command.kind,
        'SYNC_LOG',
        command.logs.map(({ id }) => id).join(','),
        command.state,
      );
    }
    if (command.kind === 'REPLACE_MAPPING') {
      this.#persistence.replaceMapping(
        command.entityId,
        command.internalId,
        command.systemId,
        command.externalId,
      );
      return this.genericResult(
        command.kind,
        'MAPPING',
        `${command.entityId}:${command.systemId}:${command.externalId}`,
        'MAPPED',
      );
    }
    if (command.kind === 'RECORD_SYNC_ACTION_SET') {
      this.#persistence.tar.logActionSet(
        command.transactionId,
        command.actions,
      );
      return this.genericResult(
        command.kind,
        'ACTION_SET',
        command.transactionId,
        `RECORDED_${command.actions.length}`,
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
    this.assertRevision(before, command.expectedRevision);
    if (
      before.phase !== 'AWAITING_REVIEW' &&
      before.phase !== 'AWAITING_ACTIVATION'
    ) {
      throw new SyncPersistenceCommandError(
        'INVALID_PHASE',
        `Sync Bootstrap run ${before.bootstrapRunId} has phase ` +
          `${before.phase} and cannot be refreshed`,
      );
    }
    const latest = this.#persistence.getLatestSyncBootstrapRun(
      command.processName,
    );
    if (latest?.id !== command.bootstrapRunId) {
      throw new SyncPersistenceCommandError(
        'STALE_EVIDENCE',
        `Sync Bootstrap run ${command.bootstrapRunId} is not the latest run`,
      );
    }
    const contribution = this.contributions.bootstrapRefresh;
    if (
      contribution === undefined ||
      contribution.processName !== command.processName
    ) {
      throw new SyncPersistenceCommandError(
        'MISSING_CONTRIBUTION',
        `No Bootstrap refresh contribution is registered for ` +
          command.processName,
      );
    }

    let report: SyncBootstrapReport;
    try {
      report = await contribution.refresh({
        bootstrapRunId: command.bootstrapRunId,
        snapshot: command.snapshot,
      });
    } catch (error) {
      throw new SyncPersistenceCommandError(
        'CONTRIBUTION_FAILED',
        `Bootstrap refresh contribution failed for ${command.processName}`,
        { cause: error },
      );
    }
    if (
      report.bootstrapRunId !== command.bootstrapRunId ||
      report.processName !== command.processName ||
      report.sourceSystemId !== before.sourceSystemId ||
      report.targetSystemId !== before.targetSystemId ||
      report.syncRunId !== before.syncRunId
    ) {
      throw new SyncPersistenceCommandError(
        'CONTRIBUTION_FAILED',
        `Bootstrap refresh contribution returned mismatched ` +
          'authoritative identities',
      );
    }
    if (
      command.snapshot === 'source' &&
      report.targetPollingRunId !== before.targetSnapshotId
    ) {
      throw new SyncPersistenceCommandError(
        'STALE_EVIDENCE',
        `Bootstrap source refresh changed the retained target snapshot`,
      );
    }
    if (
      command.snapshot === 'target' &&
      report.sourcePollingRunId !== before.sourceSnapshotId
    ) {
      throw new SyncPersistenceCommandError(
        'STALE_EVIDENCE',
        `Bootstrap target refresh changed the retained source snapshot`,
      );
    }

    return this.#database.transaction(() => {
      const current = this.inspectBootstrap({
        processName: command.processName,
        bootstrapRunId: command.bootstrapRunId,
      });
      this.assertRevision(current, command.expectedRevision);
      const latest = this.#persistence.getLatestSyncBootstrapRun(
        command.processName,
      );
      if (latest?.id !== command.bootstrapRunId) {
        throw new SyncPersistenceCommandError(
          'STALE_EVIDENCE',
          `Sync Bootstrap run ${command.bootstrapRunId} is not the latest run`,
        );
      }
      this.#persistence.completeSyncBootstrap(report);
      const inspection = this.inspectBootstrap({
        processName: command.processName,
        bootstrapRunId: command.bootstrapRunId,
      });
      return {
        ...inspection,
        refresh: {
          snapshot: command.snapshot,
          counts: report.counts,
        },
      };
    })();
  }

  private assertRevision(
    inspection: SyncPersistenceBootstrapInspection,
    expectedRevision: string,
  ): void {
    if (inspection.revision !== expectedRevision) {
      throw new SyncPersistenceCommandError(
        'STALE_REVISION',
        `Sync Bootstrap run ${inspection.bootstrapRunId} has a stale revision`,
      );
    }
  }

  private assertBootstrapEvidence(
    inspection: SyncPersistenceBootstrapInspection,
    sourceSnapshotId: string,
    targetSnapshotId: string,
  ): void {
    if (
      inspection.sourceSnapshotId !== sourceSnapshotId ||
      inspection.targetSnapshotId !== targetSnapshotId
    ) {
      throw new SyncPersistenceCommandError(
        'STALE_EVIDENCE',
        `Sync Bootstrap run ${inspection.bootstrapRunId} does not match ` +
          'the submitted Poll Run evidence',
      );
    }
  }

  private assertReviewable(
    inspection: SyncPersistenceBootstrapInspection,
    sourceSnapshotId: string,
    targetSnapshotId: string,
  ): void {
    if (
      inspection.phase !== 'AWAITING_REVIEW' &&
      inspection.phase !== 'AWAITING_ACTIVATION'
    ) {
      throw new SyncPersistenceCommandError(
        'INVALID_PHASE',
        `Sync Bootstrap run ${inspection.bootstrapRunId} has phase ` +
          `${inspection.phase} and cannot be reviewed`,
      );
    }
    this.assertBootstrapEvidence(
      inspection,
      sourceSnapshotId,
      targetSnapshotId,
    );
  }

  private pollingResult(
    kind: InternalSyncPersistenceLifecycleCommand['kind'],
    pollingRunId: string,
  ): SyncPersistencePollingResult {
    const row = this.#database.prepare(`
      SELECT id, status, completed_at, record_count, error_message
      FROM polling_runs
      WHERE id = ?
    `).get(pollingRunId) as
      | {
          id: string;
          status: string;
          completed_at: string | null;
          record_count: number;
          error_message: string | null;
        }
      | undefined;
    if (row === undefined) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Polling run ${pollingRunId} was not found after command ${kind}`,
      );
    }
    return {
      kind,
      occurrenceType: 'POLLING_RUN',
      occurrenceId: row.id,
      state: row.status,
      recordCount: row.record_count,
      revision: createHash('sha256')
        .update(JSON.stringify(row))
        .digest('hex'),
    };
  }

  private reconciliationResult(
    kind: InternalSyncPersistenceLifecycleCommand['kind'],
    reconciliationRunId: string,
  ): SyncPersistenceOccurrenceResult {
    const row = this.#database.prepare(`
      SELECT id, status, completed_at, matched_count, unmapped_count,
             pending_manual_review_count, policy_satisfied, status_message
      FROM reconciliation_runs
      WHERE id = ?
    `).get(reconciliationRunId) as
      | {
          id: string;
          status: string;
          completed_at: string | null;
          matched_count: number;
          unmapped_count: number;
          pending_manual_review_count: number;
          policy_satisfied: number | null;
          status_message: string | null;
        }
      | undefined;
    if (row === undefined) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Reconciliation run ${reconciliationRunId} was not found after ` +
          `command ${kind}`,
      );
    }
    return {
      kind,
      occurrenceType: 'RECONCILIATION_RUN',
      occurrenceId: row.id,
      state: row.status,
      revision: createHash('sha256')
        .update(JSON.stringify(row))
        .digest('hex'),
    };
  }

  private syncRunResult(
    kind: InternalSyncPersistenceLifecycleCommand['kind'],
    syncRunId: string,
  ): SyncPersistenceOccurrenceResult {
    const row = this.#database.prepare(`
      SELECT id, phase, completed_at, updated_at, lease_owner
      FROM sync_runs
      WHERE id = ?
    `).get(syncRunId) as Record<string, unknown> | undefined;
    if (row === undefined) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Run ${syncRunId} was not found after command ${kind}`,
      );
    }
    return {
      kind,
      occurrenceType: 'SYNC_RUN',
      occurrenceId: syncRunId,
      state: String(row.phase),
      revision: createHash('sha256')
        .update(JSON.stringify(row))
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
  public readonly tar: AsyncPersistenceModule<TarPersistence>;
  public   readonly sync: AsyncPersistenceModule<
    SyncPersistenceModule & InternalSyncSchedulePersistence
  >;

  public constructor(
    private readonly persistence: AppPersistence,
    private readonly transactionDatabase?: AsyncEntityPersistenceDatabase,
  ) {
    this.tar = asAsyncPersistenceModule(persistence.tar);
    this.sync = asAsyncPersistenceModule(persistence.sync);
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
    return asyncPersistenceOperation(() =>
      this.persistence.resolveCanonicalIdentity(
        entityId,
        systemId,
        externalId,
      ));
  }

  public resolveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<string | undefined> {
    return asyncPersistenceOperation(() =>
      this.persistence.resolveMapping(entityId, internalId, targetSystem));
  }

  public getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<{
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined> {
    return asyncPersistenceOperation(() =>
      this.persistence.getMappedTargetState(
        entityId,
        internalId,
        targetSystem,
      ));
  }

  public replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void> {
    return asyncPersistenceOperation(() =>
      this.persistence.replaceMapping(
        entityId,
        internalId,
        targetSystem,
        externalId,
      ));
  }

  public updateDeliveredProjection(
    entityId: string,
    internalId: string,
    targetSystem: string,
    projection: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    return asyncPersistenceOperation(() =>
      this.persistence.updateDeliveredProjection(
        entityId,
        internalId,
        targetSystem,
        projection,
      ));
  }

  public archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<void> {
    return asyncPersistenceOperation(() =>
      this.persistence.archiveMapping(
        entityId,
        internalId,
        targetSystem,
      ));
  }

  public archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void> {
    return asyncPersistenceOperation(() =>
      this.persistence.archiveMappingByExternalId(
        entityId,
        targetSystem,
        externalId,
      ));
  }

  public isDuplicate(
    sourceSystem: string,
    sourceId: string,
    ttlMs: number,
  ): Promise<boolean> {
    return asyncPersistenceOperation(() =>
      this.persistence.isDuplicate(sourceSystem, sourceId, ttlMs));
  }

  public cacheEvent(sourceSystem: string, sourceId: string): Promise<void> {
    return asyncPersistenceOperation(() =>
      this.persistence.cacheEvent(sourceSystem, sourceId));
  }

  public deleteExpiredRecords(retentionDays: number): Promise<number> {
    return asyncPersistenceOperation(() =>
      this.persistence.deleteExpiredRecords(retentionDays));
  }

  public deleteExpiredSyncRecords(retentionDays: number): Promise<number> {
    return asyncPersistenceOperation(() =>
      this.persistence.deleteExpiredSyncRecords(retentionDays));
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
  persistence: AppPersistence,
): persistence is DatabaseConnection {
  return (
    'prepare' in persistence &&
    typeof persistence.prepare === 'function' &&
    'exec' in persistence &&
    typeof persistence.exec === 'function'
  );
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
      this.persistence.exec('BEGIN');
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

class SqliteAppPersistence implements AppPersistence, SyncPersistenceStorage {
  public readonly driver = 'sqlite';
  public readonly tar: TarPersistence;
  public readonly sync: SyncPersistenceModule & InternalSyncSchedulePersistence;
  public readonly syncContext: SyncPersistenceContributionContext;

  public constructor(
    private readonly database: Database.Database,
    entityPersistence: AsyncEntityPersistenceContribution =
      emptyAsyncEntityPersistenceContribution,
    syncContributions: SyncPersistenceContributionsProvider = {},
  ) {
    const repository = new SqliteTarRepository();
    this.tar = {
      listPendingTriggers: (staleBefore, limit) =>
        repository.listPendingTriggers(database, staleBefore, limit),
      loadResult: (transactionId, actionIndex) =>
        repository.loadResult(database, transactionId, actionIndex),
      logActionSet: (transactionId, actions) => {
        validateActionDependencies(actions);
        repository.logActionSet(database, transactionId, actions);
      },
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
      claimAction: (actionId, staleBefore) =>
        repository.claimAction(database, actionId, staleBefore),
      loadAction: (actionId) => repository.loadAction(database, actionId),
      recordDeliveryAttempt: (record) =>
        repository.recordDeliveryAttempt(database, record),
      markActionDeliveryExhausted: (action) =>
        repository.markActionDeliveryExhausted(database, action),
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
      updateActionStatus: (transactionId, actionIndex, status) =>
        repository.updateActionStatus(
          database,
          transactionId,
          actionIndex,
          status,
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
    this.sync = new SqliteSyncPersistenceModule(
      database,
      this,
      entityPersistence,
      syncContributions,
    );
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
    const mapping = this.database.prepare(`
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
    `).get(
      targetSystem,
      entityId,
      internalId,
      internalId,
    ) as { external_id: string } | undefined;
    return mapping?.external_id;
  }

  public getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): {
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined {
    const state = this.database.prepare(`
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
    `).get(entityId, internalId, targetSystemId) as {
      external_id: string;
      delivered_projection: string | null;
    } | undefined;
    if (state === undefined) return undefined;
    return {
      externalId: state.external_id,
      deliveredProjection: state.delivered_projection === null
        ? undefined
        : JSON.parse(state.delivered_projection) as Record<string, unknown>,
    };
  }

  public resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): string | undefined {
    const mapping = this.database.prepare(`
      SELECT internal_id
      FROM mappings
      WHERE entity_id = ?
        AND system_id IN (?, 'system-' || ?)
        AND external_id = ?
        AND state = 'MAPPED'
      LIMIT 1
    `).get(entityId, systemId, systemId, externalId) as {
      internal_id: string;
    } | undefined;
    return mapping?.internal_id;
  }

  public replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): void {
    return this.database.transaction(() => {
      const activeMappings = this.database.prepare(`
        SELECT id, internal_id, external_id
        FROM mappings
        WHERE entity_id = ?
          AND system_id = ?
          AND (internal_id = ? OR external_id = ?)
          AND state = 'MAPPED'
      `).all(entityId, targetSystem, internalId, externalId) as Array<{
        id: string;
        internal_id: string;
        external_id: string;
      }>;
      if (activeMappings.some((active) =>
        active.internal_id === internalId && active.external_id === externalId,
      )) {
        return;
      }
      if (activeMappings.length > 0) {
        const archive = this.database.prepare(`
          UPDATE mappings
          SET
            state = 'ARCHIVED',
            updated_at = CURRENT_TIMESTAMP,
            archived_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `);
        for (const active of activeMappings) {
          archive.run(active.id);
        }
      }
      this.database.prepare(`
        INSERT INTO mappings (
          id, entity_id, system_id, internal_id, external_id, state
        ) VALUES (?, ?, ?, ?, ?, 'MAPPED')
      `).run(randomUUID(), entityId, targetSystem, internalId, externalId);
    })();
  }

  public archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): void {
    this.database.prepare(`
      UPDATE mappings
      SET
        state = 'ARCHIVED',
        updated_at = CURRENT_TIMESTAMP,
        archived_at = CURRENT_TIMESTAMP
      WHERE entity_id = ?
        AND system_id = ?
        AND internal_id = ?
        AND state = 'MAPPED'
    `).run(entityId, targetSystem, internalId);
  }

  public archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): void {
    this.database.prepare(`
        UPDATE mappings
        SET
          state = 'ARCHIVED',
          updated_at = CURRENT_TIMESTAMP,
          archived_at = CURRENT_TIMESTAMP
        WHERE entity_id = ?
          AND system_id = ?
          AND external_id = ?
          AND state = 'MAPPED'
    `).run(entityId, targetSystem, externalId);
  }

  public isDuplicate(
    sourceSystem: string,
    sourceId: string,
    ttlMs: number,
  ): boolean {
    this.database.prepare(`
      DELETE FROM dedup_cache
      WHERE julianday(seen_at) < julianday(?)
    `).run(new Date(Date.now() - ttlMs).toISOString());
    const cached = this.database.prepare(`
      SELECT seen_at
      FROM dedup_cache
      WHERE source_system = ? AND source_id = ?
    `).get(sourceSystem, sourceId);
    return cached !== undefined;
  }

  public cacheEvent(sourceSystem: string, sourceId: string): void {
    this.database.prepare(`
      INSERT OR REPLACE INTO dedup_cache (source_system, source_id, seen_at)
      VALUES (?, ?, CURRENT_TIMESTAMP)
    `).run(sourceSystem, sourceId);
  }

  public deleteExpiredRecords(retentionDays: number): number {
    return this.database.transaction(() => {
      const expiredTriggers = `
        SELECT id
        FROM triggers
        WHERE created_at < datetime('now', ? || ' days')
          AND NOT EXISTS (
            SELECT 1
            FROM actions
            WHERE actions.transaction_id = triggers.id
              AND actions.status IN ('PENDING', 'PROCESSING')
          )
          AND NOT EXISTS (
            SELECT 1
            FROM sync_runs
            WHERE sync_runs.trigger_id = triggers.id
              AND (
                sync_runs.completed_at IS NULL
                OR EXISTS (
                  SELECT 1
                  FROM sync_schedules
                  WHERE sync_schedules.active_run_id = sync_runs.id
                )
              )
          )
      `;
      const cutoff = `-${retentionDays}`;
      this.database.prepare(
        `DELETE FROM results WHERE transaction_id IN (${expiredTriggers})`,
      ).run(cutoff);
      this.database.prepare(`
        DELETE FROM action_delivery_attempts
        WHERE action_id IN (
          SELECT id
          FROM actions
          WHERE transaction_id IN (${expiredTriggers})
        )
      `).run(cutoff);
      this.database.prepare(
        `DELETE FROM actions WHERE transaction_id IN (${expiredTriggers})`,
      ).run(cutoff);
      this.database.prepare(`
        DELETE FROM sync_runs
        WHERE trigger_id IN (${expiredTriggers})
          AND completed_at IS NOT NULL
      `).run(cutoff);
      return this.database.prepare(
        `DELETE FROM triggers WHERE id IN (${expiredTriggers})`,
      ).run(cutoff).changes;
    })();
  }

  public deleteExpiredSyncRecords(retentionDays: number): number {
    return this.database.transaction(() => {
      const cutoff = `-${retentionDays} days`;
      const hasDesiredProjections = this.database.prepare(`
        SELECT 1
        FROM sqlite_master
        WHERE type = 'table' AND name = 'desired_projections'
      `).get() !== undefined;
      const desiredProjectionReference = hasDesiredProjections
        ? `
          AND NOT EXISTS (
            SELECT 1
            FROM desired_projections
            WHERE desired_projections.polling_run_id = candidate.id
          )
        `
        : '';
      const expiredSnapshots = `
        SELECT candidate.id
        FROM polling_runs AS candidate
        WHERE candidate.completed_at < datetime('now', ?)
          AND candidate.status <> 'RUNNING'
          AND EXISTS (
            SELECT 1
            FROM polling_runs AS latest
            WHERE latest.system_id = candidate.system_id
              AND (latest.entity_id = candidate.entity_id
                   OR (latest.entity_id IS NULL
                       AND candidate.entity_id IS NULL))
              AND latest.status = 'SUCCESS'
              AND (
                latest.completed_at > candidate.completed_at
                OR (
                  latest.completed_at = candidate.completed_at
                  AND latest.id > candidate.id
                )
              )
          )
          AND NOT EXISTS (
            SELECT 1
            FROM sync_runs
            INNER JOIN actions
              ON actions.transaction_id = sync_runs.trigger_id
            WHERE sync_runs.id = candidate.sync_run_id
              AND actions.status IN ('PENDING', 'PROCESSING')
          )
          AND NOT EXISTS (
            SELECT 1
            FROM sync_logs
            WHERE sync_logs.polling_run_id = candidate.id
              AND sync_logs.reconciliation_state =
                'PENDING_MANUAL_REVIEW'
          )
          AND NOT EXISTS (
            SELECT 1
            FROM sync_bootstrap_runs
            WHERE (
                sync_bootstrap_runs.source_polling_run_id = candidate.id
                OR sync_bootstrap_runs.target_polling_run_id = candidate.id
              )
              AND sync_bootstrap_runs.status IN (
                'BOOTSTRAPPING',
                'AWAITING_REVIEW',
                'AWAITING_ACTIVATION',
                'SUCCESS'
              )
          )
          AND NOT EXISTS (
            SELECT 1
            FROM sync_bootstrap_runs
            INNER JOIN sync_bootstrap_review_cases
              ON sync_bootstrap_review_cases.bootstrap_run_id =
                sync_bootstrap_runs.id
            WHERE (
                sync_bootstrap_runs.source_polling_run_id = candidate.id
                OR sync_bootstrap_runs.target_polling_run_id = candidate.id
              )
              AND sync_bootstrap_review_cases.state = 'OPEN'
              AND sync_bootstrap_review_cases.snapshot_status = 'CURRENT'
          )
          AND NOT EXISTS (
            SELECT 1
            FROM sync_schedules
            INNER JOIN sync_runs
              ON sync_runs.id = sync_schedules.active_run_id
            WHERE sync_runs.id = candidate.sync_run_id
          )
          ${desiredProjectionReference}
      `;
      const deletedLogs = this.database.prepare(`
        DELETE FROM sync_logs
        WHERE polling_run_id IN (${expiredSnapshots})
      `).run(cutoff).changes;
      const deletedSnapshots = this.database.prepare(`
        DELETE FROM polling_runs
        WHERE id IN (${expiredSnapshots})
      `).run(cutoff).changes;
      const deletedRuns = this.database.prepare(`
        DELETE FROM sync_runs
        WHERE completed_at < datetime('now', ?)
          AND NOT EXISTS (
            SELECT 1
            FROM sync_schedules
            WHERE sync_schedules.active_run_id = sync_runs.id
          )
          AND NOT EXISTS (
            SELECT 1
            FROM polling_runs
            WHERE polling_runs.sync_run_id = sync_runs.id
          )
          AND NOT EXISTS (
            SELECT 1
            FROM actions
            WHERE actions.transaction_id = sync_runs.trigger_id
              AND actions.status IN ('PENDING', 'PROCESSING')
          )
          AND NOT EXISTS (
            SELECT 1
            FROM sync_bootstrap_runs
            WHERE sync_bootstrap_runs.sync_run_id = sync_runs.id
          )
      `).run(cutoff).changes;
      return deletedLogs + deletedSnapshots + deletedRuns;
    })();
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
  ): string {
    const externalIds = records.map(({ externalId }) => externalId);
    if (new Set(externalIds).size !== externalIds.length) {
      const duplicate = externalIds.find(
        (externalId, index) => externalIds.indexOf(externalId) !== index,
      );
      throw new Error(`Duplicate source external ID: ${duplicate}`);
    }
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
          DELETE FROM polling_runs
          WHERE id = ?
        `).run(pollingRunId);
        return completedSnapshot.id;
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
            sync_run_id = ?, completed_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(records.length, syncRunId, pollingRunId);
      return pollingRunId;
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
      const schedule = this.database.prepare(`
        SELECT COALESCE(bootstrap_was_enabled, enabled) AS enabled
        FROM sync_schedules
        WHERE process_name = ?
      `).get(input.processName) as { enabled: number } | undefined;
      const scheduleWasEnabled = schedule?.enabled ?? null;
      this.database.prepare(`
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
        input.bootstrapRunId,
        input.processName,
        input.sourceSystemId,
        input.targetSystemId,
        input.entityId,
        input.syncRunId,
        scheduleWasEnabled,
      );
      this.database.prepare(`
        UPDATE sync_schedules
        SET enabled = 0, updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `).run(input.processName);
    })();
  }

  public awaitSyncBootstrap(input: BeginSyncBootstrapInput): void {
    this.database.transaction(() => {
      const schedule = this.database.prepare(`
        SELECT COALESCE(bootstrap_was_enabled, enabled) AS enabled
        FROM sync_schedules
        WHERE process_name = ?
      `).get(input.processName) as { enabled: number } | undefined;
      this.database.prepare(`
        INSERT INTO sync_bootstrap_runs (
          id, process_name, source_system_id, target_system_id,
          entity_id, sync_run_id, status, schedule_was_enabled
        ) VALUES (?, ?, ?, ?, ?, ?, 'AWAITING_START', ?)
      `).run(
        input.bootstrapRunId,
        input.processName,
        input.sourceSystemId,
        input.targetSystemId,
        input.entityId,
        input.syncRunId,
        schedule?.enabled ?? null,
      );
    })();
  }

  public completeSyncBootstrap(report: SyncBootstrapReport): void {
    this.database.transaction(() => {
      const updated = this.database.prepare(`
        UPDATE sync_bootstrap_runs
        SET source_polling_run_id = ?,
            target_polling_run_id = ?,
            status = ?,
            report = ?,
            completed_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        report.sourcePollingRunId,
        report.targetPollingRunId,
        report.status === 'SUCCESS'
          ? 'AWAITING_ACTIVATION'
          : 'AWAITING_REVIEW',
        JSON.stringify(report),
        report.bootstrapRunId,
      );
      if (updated.changes !== 1) {
        throw new Error(
          `Sync Bootstrap run ${report.bootstrapRunId} was not found`,
        );
      }
      this.database.prepare(`
        DELETE FROM sync_bootstrap_outcomes
        WHERE bootstrap_run_id = ?
      `).run(report.bootstrapRunId);
      const priorReviews = this.database.prepare(`
        SELECT system_id, external_id, evidence, proposal, decision,
               approved_source_polling_run_id,
               approved_target_polling_run_id, approval_valid
        FROM sync_bootstrap_review_cases
        WHERE bootstrap_run_id = ?
      `).all(report.bootstrapRunId) as Array<{
        system_id: string;
        external_id: string;
        evidence: string;
        proposal: string;
        decision: string | null;
        approved_source_polling_run_id: string | null;
        approved_target_polling_run_id: string | null;
        approval_valid: number;
      }>;
      this.database.prepare(`
        UPDATE sync_bootstrap_review_cases
        SET required_for_activation = 0,
            snapshot_status = 'STALE',
            updated_at = CURRENT_TIMESTAMP
        WHERE bootstrap_run_id = ?
      `).run(report.bootstrapRunId);
      const insertOutcome = this.database.prepare(`
        INSERT INTO sync_bootstrap_outcomes (
          bootstrap_run_id, system_id, external_id, outcome,
          reason, candidate_ids, evidence, proposal
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertReviewCase = this.database.prepare(`
        INSERT INTO sync_bootstrap_review_cases (
          id, bootstrap_run_id, system_id, external_id,
          reason, candidate_ids, evidence, proposal, outcome,
          required_for_activation, snapshot_status, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'CURRENT', CURRENT_TIMESTAMP)
        ON CONFLICT(bootstrap_run_id, system_id, external_id) DO UPDATE SET
          reason = excluded.reason,
          candidate_ids = excluded.candidate_ids,
          evidence = excluded.evidence,
          proposal = json_set(
            CASE
              WHEN sync_bootstrap_review_cases.decision = 'APPROVE_MAPPING'
              THEN json_set(
                excluded.proposal,
                '$.approvedSourceSystemRecordId',
                json_extract(
                  sync_bootstrap_review_cases.proposal,
                  '$.approvedSourceSystemRecordId'
                ),
                '$.approvedTargetSystemRecordId',
                json_extract(
                  sync_bootstrap_review_cases.proposal,
                  '$.approvedTargetSystemRecordId'
                )
              )
              WHEN sync_bootstrap_review_cases.decision = 'REJECT_PAIRING'
              THEN json_set(
                excluded.proposal,
                '$.rejectedSourceSystemRecordId',
                json_extract(
                  sync_bootstrap_review_cases.proposal,
                  '$.rejectedSourceSystemRecordId'
                ),
                '$.rejectedTargetSystemRecordId',
                json_extract(
                  sync_bootstrap_review_cases.proposal,
                  '$.rejectedTargetSystemRecordId'
                )
              )
              WHEN json_extract(
                sync_bootstrap_review_cases.proposal,
                '$.kind'
              ) = 'CLASSIFY_TARGET'
                THEN json_set(
                excluded.proposal,
                '$.approvedClassification',
                json_extract(
                  sync_bootstrap_review_cases.proposal,
                  '$.approvedClassification'
                )
              )
              ELSE excluded.proposal
            END,
            '$.pairingDecisions',
            json_extract(
              sync_bootstrap_review_cases.proposal,
              '$.pairingDecisions'
            )
          ),
          outcome = excluded.outcome,
          required_for_activation = 1,
          snapshot_status = 'CURRENT',
          approval_valid = CASE
            WHEN sync_bootstrap_review_cases.approval_valid = 1
              AND sync_bootstrap_review_cases.approved_target_polling_run_id = ?
              AND (
                excluded.outcome = 'UNMANAGED'
                OR sync_bootstrap_review_cases
                  .approved_source_polling_run_id = ?
              )
              AND sync_bootstrap_review_cases.evidence = excluded.evidence
              AND json_remove(
                sync_bootstrap_review_cases.proposal,
                '$.approvedSourceSystemRecordId',
                '$.approvedTargetSystemRecordId',
                '$.rejectedSourceSystemRecordId',
                '$.rejectedTargetSystemRecordId',
                '$.approvedClassification',
                '$.reviewer',
                '$.reason',
                '$.reviewedAt',
                '$.pairingDecisions'
              ) = excluded.proposal
            THEN 1
            ELSE 0
          END,
          updated_at = CURRENT_TIMESTAMP
      `);
      const snapshotLogs = this.database.prepare(`
        SELECT id, system_id, external_id, identity_projection,
               transfer_projection, polling_run_id
        FROM sync_logs
        WHERE polling_run_id IN (?, ?)
      `).all(
        report.sourcePollingRunId,
        report.targetPollingRunId,
      ) as BootstrapEvidenceLog[];
      const logsByRecord = new Map(
        snapshotLogs.map((log) => [
          `${log.system_id}:${log.external_id}`,
          log,
        ]),
      );
      for (const record of report.records) {
        const evidence = buildBootstrapEvidence(record, logsByRecord);
        const proposal = buildBootstrapProposal(
          record,
          evidence,
          snapshotLogs,
          report.sourceSystemId,
          report.targetSystemId,
        );
        const evidenceJson = JSON.stringify(evidence);
        const proposalJson = JSON.stringify(proposal);
        const retained = retainedBootstrapOutcomeProposal(
          priorReviews.find((review) =>
            review.system_id === record.systemId &&
            review.external_id === record.externalId
          ),
          evidenceJson,
          proposal,
          report,
          record,
        );
        insertOutcome.run(
          report.bootstrapRunId,
          record.systemId,
          record.externalId,
          record.outcome,
          record.reason,
          JSON.stringify(record.candidateIds),
          evidenceJson,
          JSON.stringify(retained.proposal),
        );
        if (
          record.outcome === 'PENDING_MANUAL_REVIEW' ||
          record.outcome === 'UNMANAGED'
        ) {
          insertReviewCase.run(
            randomUUID(),
            report.bootstrapRunId,
            record.systemId,
            record.externalId,
            record.reason,
            JSON.stringify(record.candidateIds),
            evidenceJson,
            proposalJson,
            record.outcome,
            report.targetPollingRunId,
            report.sourcePollingRunId,
          );
        }
      }
      this.database.prepare(`
        UPDATE sync_bootstrap_review_cases
        SET proposal = json_remove(proposal, '$.pairingDecisions'),
            updated_at = CURRENT_TIMESTAMP
        WHERE bootstrap_run_id = ?
          AND required_for_activation = 1
          AND snapshot_status = 'CURRENT'
          AND approval_valid = 0
          AND (
            approved_source_polling_run_id IS NOT ?
            OR approved_target_polling_run_id IS NOT ?
          )
      `).run(
        report.bootstrapRunId,
        report.sourcePollingRunId,
        report.targetPollingRunId,
      );
      this.database.prepare(`
        UPDATE sync_bootstrap_review_cases
        SET state = CASE approval_valid
          WHEN 1 THEN 'RESOLVED'
          ELSE 'OPEN'
        END,
        updated_at = CURRENT_TIMESTAMP
        WHERE bootstrap_run_id = ?
          AND required_for_activation = 1
          AND snapshot_status = 'CURRENT'
      `).run(report.bootstrapRunId);
      this.advanceSyncBootstrapIfReady(report.bootstrapRunId);
    })();
  }

  public failSyncBootstrap(
    bootstrapRunId: string,
    message: string,
  ): void {
    this.database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'FAILED',
          error_message = ?,
          completed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(message, bootstrapRunId);
  }

  public getLatestSyncBootstrapRun(
    processName: string,
  ): PersistedSyncBootstrapRun | undefined {
    const row = this.database.prepare(`
      SELECT id, sync_run_id, status
      FROM sync_bootstrap_runs
      WHERE process_name = ?
      ORDER BY started_at DESC, rowid DESC
      LIMIT 1
    `).get(processName) as
      | { id: string; sync_run_id: string; status: PersistedSyncBootstrapRun['status'] }
      | undefined;
    return row === undefined
      ? undefined
      : {
          id: row.id,
          syncRunId: row.sync_run_id,
          status: row.status,
        };
  }

  public getSyncBootstrapSnapshots(
    bootstrapRunId: string,
  ): PersistedSyncBootstrapSnapshots | undefined {
    const row = this.database.prepare(`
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
    return row === undefined
      ? undefined
      : {
          sourcePollingRunId: row.source_polling_run_id,
          targetPollingRunId: row.target_polling_run_id,
        };
  }

  public isSyncBootstrapRequired(processName: string): boolean {
    const latest = this.getLatestSyncBootstrapRun(processName);
    const active = this.database.prepare(`
      SELECT 1
      FROM sync_bootstrap_runs
      WHERE process_name = ?
        AND status IN (
          'BOOTSTRAPPING',
          'AWAITING_REVIEW',
          'AWAITING_ACTIVATION'
        )
      LIMIT 1
    `).get(processName);
    const schedule = this.database.prepare(`
      SELECT bootstrap_policy
      FROM sync_schedules
      WHERE process_name = ?
    `).get(processName) as { bootstrap_policy: string } | undefined;
    if (latest?.status === 'AWAITING_START') {
      return schedule?.bootstrap_policy === 'required-once';
    }
    if (active !== undefined) return true;
    if (schedule?.bootstrap_policy !== 'required-once') return false;
    return this.database.prepare(`
      SELECT 1
      FROM sync_bootstrap_runs
      WHERE process_name = ?
        AND status = 'SUCCESS'
      LIMIT 1
    `).get(processName) === undefined;
  }

  public resolveSyncBootstrapPairing(
    input: ApproveBootstrapMappingInput,
    decision: 'APPROVE_MAPPING' | 'REJECT_PAIRING',
  ): BootstrapMappingDecisionResult {
    const reviewer = input.reviewer.trim();
    const reason = input.reason.trim();
    if (reviewer.length === 0 || reason.length === 0) {
      throw new Error('Bootstrap review requires a reviewer and reason');
    }

    return this.database.transaction(() => {
      const run = this.getReviewableBootstrapRun(input);
      const cases = this.database.prepare(`
        SELECT id, system_id, external_id, candidate_ids, proposal
        FROM sync_bootstrap_review_cases
        WHERE bootstrap_run_id = ?
          AND required_for_activation = 1
          AND snapshot_status = 'CURRENT'
      `).all(input.bootstrapRunId) as BootstrapPairingReviewCase[];
      const selectedPairingCases = cases.filter((reviewCase) => {
        const candidates = JSON.parse(reviewCase.candidate_ids) as string[];
        return (
          reviewCase.system_id === run.source_system_id &&
          reviewCase.external_id === input.sourceSystemRecordId &&
          candidates.includes(input.targetSystemRecordId)
        ) || (
          reviewCase.system_id === run.target_system_id &&
          reviewCase.external_id === input.targetSystemRecordId &&
          candidates.includes(input.sourceSystemRecordId)
        );
      });
      if (selectedPairingCases.length !== 2) {
        throw new Error(
          `Bootstrap mapping ${input.sourceSystemRecordId} -> ` +
            `${input.targetSystemRecordId} is not a current review pairing`,
        );
      }

      for (const reviewCase of selectedPairingCases) {
        const proposal = addBootstrapPairingDecision(
          reviewCase,
          {
            sourceSystemRecordId: input.sourceSystemRecordId,
            targetSystemRecordId: input.targetSystemRecordId,
            decision,
            reviewer,
            reason,
            sourcePollingRunId: run.source_polling_run_id,
            targetPollingRunId: run.target_polling_run_id,
            reviewedAt: new Date().toISOString(),
          },
          run,
        );
        this.database.prepare(`
          UPDATE sync_bootstrap_review_cases
          SET state = ?,
              decision = ?,
              decision_reason = ?,
              reviewer = ?,
              decided_at = CURRENT_TIMESTAMP,
              approved_source_polling_run_id = ?,
              approved_target_polling_run_id = ?,
              approval_valid = ?,
              proposal = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(
          proposal.state,
          proposal.decision,
          reason,
          reviewer,
          run.source_polling_run_id,
          run.target_polling_run_id,
          proposal.approvalValid ? 1 : 0,
          JSON.stringify(proposal.proposal),
          reviewCase.id,
        );
      }
      if (decision === 'APPROVE_MAPPING') {
        this.database.prepare(`
          UPDATE sync_bootstrap_outcomes
          SET proposal = json_set(
            proposal,
            '$.approvedMapping',
            json_object(
              'sourceSystemRecordId', ?,
              'targetSystemRecordId', ?,
              'mappingKey', 'System Record ID'
            )
          )
          WHERE bootstrap_run_id = ?
            AND (
              (system_id = ? AND external_id = ?)
              OR (system_id = ? AND external_id = ?)
            )
        `).run(
          input.sourceSystemRecordId,
          input.targetSystemRecordId,
          input.bootstrapRunId,
          run.source_system_id,
          input.sourceSystemRecordId,
          run.target_system_id,
          input.targetSystemRecordId,
        );
      } else {
        this.database.prepare(`
          UPDATE sync_bootstrap_outcomes
          SET proposal = json_remove(proposal, '$.approvedMapping')
          WHERE bootstrap_run_id = ?
            AND json_extract(
              proposal,
              '$.approvedMapping.targetSystemRecordId'
            ) = ?
            AND (
              (system_id = ? AND external_id = ?)
              OR (system_id = ? AND external_id = ?)
            )
        `).run(
          input.bootstrapRunId,
          input.targetSystemRecordId,
          run.source_system_id,
          input.sourceSystemRecordId,
          run.target_system_id,
          input.targetSystemRecordId,
        );
      }
      this.advanceSyncBootstrapIfReady(input.bootstrapRunId);
      const updatedCases = this.database.prepare(`
        SELECT system_id, external_id, candidate_ids, proposal
        FROM sync_bootstrap_review_cases
        WHERE bootstrap_run_id = ?
          AND required_for_activation = 1
          AND snapshot_status = 'CURRENT'
          AND state = 'OPEN'
      `).all(
        input.bootstrapRunId,
      ) as BootstrapPairingReviewCase[];
      const remainingPairings = new Map<string, {
        sourceSystemRecordId: string;
        targetSystemRecordId: string;
      }>();
      for (const reviewCase of updatedCases) {
        const proposal = JSON.parse(
          reviewCase.proposal,
        ) as Record<string, unknown>;
        const decisions = currentBootstrapPairingDecisions(proposal, run);
        for (const candidateId of
          JSON.parse(reviewCase.candidate_ids) as string[]) {
          const pairing = pairingForCandidate(reviewCase, candidateId, run);
          const decided = decisions.some((entry) =>
            entry.sourceSystemRecordId === pairing.sourceSystemRecordId &&
            entry.targetSystemRecordId === pairing.targetSystemRecordId
          );
          if (!decided) {
            remainingPairings.set(
              `${pairing.sourceSystemRecordId}\0${pairing.targetSystemRecordId}`,
              pairing,
            );
          }
        }
      }
      return {
        resolvedCaseCount: selectedPairingCases.length,
        sourceSystemRecordId: input.sourceSystemRecordId,
        targetSystemRecordId: input.targetSystemRecordId,
        remainingPairings: [...remainingPairings.values()],
      };
    })();
  }

  public classifySyncBootstrapTargetOnly(
    input: ClassifyBootstrapTargetOnlyInput,
  ): void {
    const reviewer = input.reviewer.trim();
    const reason = input.reason.trim();
    if (reviewer.length === 0 || reason.length === 0) {
      throw new Error('Bootstrap review requires a reviewer and reason');
    }
    if (input.classification !== 'UNMANAGED') {
      throw new Error(
        'Bootstrap target-only classification requires UNMANAGED',
      );
    }

    this.database.transaction(() => {
      const run = this.getReviewableBootstrapRun(input);
      const reviewCase = this.database.prepare(`
        SELECT id, proposal
        FROM sync_bootstrap_review_cases
        WHERE bootstrap_run_id = ?
          AND system_id = ?
          AND external_id = ?
          AND outcome = 'UNMANAGED'
          AND required_for_activation = 1
          AND snapshot_status = 'CURRENT'
      `).get(
        input.bootstrapRunId,
        run.target_system_id,
        input.targetSystemRecordId,
      ) as { id: string; proposal: string } | undefined;
      if (reviewCase === undefined) {
        throw new Error(
          `Target-only record ${input.targetSystemRecordId} ` +
            'is not a current bootstrap review case',
        );
      }
      const proposal = JSON.parse(
        reviewCase.proposal,
      ) as Record<string, unknown>;
      this.database.prepare(`
        UPDATE sync_bootstrap_review_cases
        SET state = 'RESOLVED',
            decision = 'CLASSIFY_TARGET_ONLY',
            decision_reason = ?,
            reviewer = ?,
            decided_at = CURRENT_TIMESTAMP,
            approved_source_polling_run_id = ?,
            approved_target_polling_run_id = ?,
            approval_valid = 1,
            proposal = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        reason,
        reviewer,
        run.source_polling_run_id,
        run.target_polling_run_id,
        JSON.stringify({
          ...proposal,
          approvedClassification: input.classification,
          reviewer,
          reason,
          reviewedAt: new Date().toISOString(),
        }),
        reviewCase.id,
      );
      this.database.prepare(`
        UPDATE sync_bootstrap_outcomes
        SET proposal = json_set(
          proposal,
          '$.approvedClassification',
          ?
        )
        WHERE bootstrap_run_id = ?
          AND system_id = ?
          AND external_id = ?
      `).run(
        input.classification,
        input.bootstrapRunId,
        run.target_system_id,
        input.targetSystemRecordId,
      );
      this.advanceSyncBootstrapIfReady(input.bootstrapRunId);
    })();
  }

  public activateSyncBootstrapReview(
    input: ActivateBootstrapReviewInput,
  ): ActivatedBootstrapReview {
    const reviewer = input.reviewer.trim();
    const reason = input.reason.trim();
    const now = input.now ?? new Date();
    if (
      reviewer.length === 0 ||
      reason.length === 0 ||
      !Number.isFinite(input.maximumSnapshotAgeMs) ||
      input.maximumSnapshotAgeMs < 0 ||
      !Number.isFinite(now.getTime())
    ) {
      throw new Error(
        'Bootstrap activation requires a reviewer, reason, valid time, ' +
          'and non-negative maximum age',
      );
    }

    return this.database.transaction(() => {
      const run = this.database.prepare(`
        SELECT process_name, source_polling_run_id, target_polling_run_id
        FROM sync_bootstrap_runs
        WHERE id = ?
          AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
      `).get(input.bootstrapRunId) as
        | {
            process_name: string;
            source_polling_run_id: string | null;
            target_polling_run_id: string | null;
          }
        | undefined;
      if (
        run === undefined ||
        run.source_polling_run_id !== input.expectedSourcePollingRunId ||
        run.target_polling_run_id !== input.expectedTargetPollingRunId
      ) {
        throw new Error('Bootstrap activation snapshot versions do not match');
      }
      const latest = this.getLatestSyncBootstrapRun(run.process_name);
      if (latest?.id !== input.bootstrapRunId) {
        throw new Error('Bootstrap activation run is not the current run');
      }
      if (this.syncBootstrapNeedsReview(
        input.bootstrapRunId,
        run.source_polling_run_id,
        run.target_polling_run_id,
      )) {
        throw new Error(
          'Bootstrap activation has unresolved bootstrap review cases',
        );
      }
      const pollingRuns = this.database.prepare(`
        SELECT id, completed_at
        FROM polling_runs
        WHERE id IN (?, ?)
          AND status = 'SUCCESS'
      `).all(
        run.source_polling_run_id,
        run.target_polling_run_id,
      ) as Array<{ id: string; completed_at: string }>;
      if (
        pollingRuns.length !== 2 ||
        pollingRuns.some(({ completed_at }) =>
          now.getTime() - parseSqlTimestamp(completed_at).getTime() >
            input.maximumSnapshotAgeMs
        )
      ) {
        throw new BootstrapActivationEvidenceAgeError(
          'Bootstrap activation exceeds the snapshot maximum age',
        );
      }

      const updated = this.database.prepare(`
        UPDATE sync_bootstrap_runs
        SET status = 'SUCCESS',
            activated_by = ?,
            activation_reason = ?,
            activated_source_polling_run_id = source_polling_run_id,
            activated_target_polling_run_id = target_polling_run_id,
            maximum_snapshot_age_ms = ?,
            activated_at = CURRENT_TIMESTAMP,
            completed_at = CURRENT_TIMESTAMP
        WHERE id = ?
          AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
      `).run(
        reviewer,
        reason,
        input.maximumSnapshotAgeMs,
        input.bootstrapRunId,
      );
      if (updated.changes !== 1) {
        throw new Error('Sync Bootstrap run is not awaiting activation');
      }
      this.database.prepare(`
        UPDATE sync_schedules
        SET enabled = COALESCE(
              bootstrap_was_enabled,
              (
                SELECT sync_bootstrap_runs.schedule_was_enabled
                FROM sync_bootstrap_runs
                WHERE sync_bootstrap_runs.id = ?
              ),
              enabled
            ),
            bootstrap_was_enabled = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `).run(input.bootstrapRunId, run.process_name);

      return {
        bootstrapRunId: input.bootstrapRunId,
        status: 'SUCCESS' as const,
        sourcePollingRunId: run.source_polling_run_id,
        targetPollingRunId: run.target_polling_run_id,
      };
    })();
  }

  public getSyncBootstrapActivationPlan(
    bootstrapRunId: string,
  ): SyncBootstrapActivationPlan {
    const run = this.database.prepare(`
      SELECT source_system_id, target_system_id, entity_id,
             source_polling_run_id, target_polling_run_id
      FROM sync_bootstrap_runs
      WHERE id = ?
        AND status = 'SUCCESS'
    `).get(bootstrapRunId) as
      | {
          source_system_id: string;
          target_system_id: string;
          entity_id: string;
          source_polling_run_id: string;
          target_polling_run_id: string;
        }
      | undefined;
    if (run === undefined) {
      throw new Error(
        `Sync Bootstrap run ${bootstrapRunId} is not activated`,
      );
    }
    const logs = this.listSyncLogsForPollingRun(
      run.source_polling_run_id,
      run.source_system_id,
      run.entity_id,
    );
    const sourceOutcomes = this.database.prepare(`
      SELECT external_id, outcome, proposal
      FROM sync_bootstrap_outcomes
      WHERE bootstrap_run_id = ?
        AND system_id = ?
    `).all(bootstrapRunId, run.source_system_id) as Array<{
      external_id: string;
      outcome: SyncBootstrapReport['records'][number]['outcome'];
      proposal: string;
    }>;
    const targetLogs = this.listSyncLogsForPollingRun(
      run.target_polling_run_id,
      run.target_system_id,
      run.entity_id,
    );
    const targetLogsByExternalId = new Map(
      targetLogs.map((log) => [log.external_id, log]),
    );
    return {
      sourceSystemId: run.source_system_id,
      targetSystemId: run.target_system_id,
      entityId: run.entity_id,
      records: sourceOutcomes.flatMap((outcome) => {
        const sourceLog = logs.find(
          ({ external_id }) => external_id === outcome.external_id,
        );
        if (sourceLog === undefined) return [];
        const proposal = JSON.parse(outcome.proposal) as Record<
          string,
          unknown
        >;
        const approvedMapping =
          proposal.approvedMapping as Record<string, unknown> | undefined;
        const targetSystemRecordId =
          typeof approvedMapping?.targetSystemRecordId === 'string'
            ? approvedMapping.targetSystemRecordId
            : typeof proposal.targetSystemRecordId === 'string'
              ? proposal.targetSystemRecordId
              : undefined;
        if (
          outcome.outcome !== 'PLANNED_CREATE' &&
          outcome.outcome !== 'AUTO_MATCH' &&
          targetSystemRecordId === undefined
        ) {
          return [];
        }
        const targetLog = targetSystemRecordId === undefined
          ? undefined
          : targetLogsByExternalId.get(targetSystemRecordId);
        if (
          targetSystemRecordId !== undefined &&
          targetLog === undefined
        ) {
          throw new Error(
            `Approved Target System Record ${targetSystemRecordId} ` +
              'was not found in the Canonical Entity snapshot',
          );
        }
        return [{
          sourceSystemRecordId: sourceLog.external_id,
          sourcePayload: JSON.parse(sourceLog.payload) as Record<
            string,
            unknown
          >,
          desiredProjection: JSON.parse(
            sourceLog.transfer_projection,
          ) as Record<string, unknown>,
          ...(targetLog === undefined
            ? {}
            : {
                targetSystemRecordId: targetLog.external_id,
                deliveredProjection: JSON.parse(
                  targetLog.transfer_projection,
                ) as Record<string, unknown>,
              }),
          sourcePollingRunId: run.source_polling_run_id,
          targetPollingRunId: run.target_polling_run_id,
        }];
      }),
    };
  }

  public recordSyncBootstrapActivation(
    input: RecordSyncBootstrapActivationInput,
  ): SyncBootstrapActivationRecordResult {
    this.tar.logTrigger(
      input.transactionId,
      input.sourceSystem,
      input.eventType,
      input.sourceId,
      input.payload,
    );
    this.tar.logActionSet(
      input.transactionId,
      input.actions.map((action) => ({
        ...action,
      })),
    );
    const deliveryStatus = input.actions.length === 0 ? 'SUCCESS' : 'PENDING';
    this.database.prepare(`
      UPDATE sync_bootstrap_runs
      SET delivery_status = ?,
          delivery_error = NULL
      WHERE id = ?
    `).run(deliveryStatus, input.transactionId);
    this.tar.updateTriggerStatus(input.transactionId, 'processed');
    return {
      triggerId: input.transactionId,
      actionCount: input.actions.length,
      deliveryStatus,
    };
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
    const run = this.database.prepare(`
      SELECT id
      FROM sync_runs
      WHERE trigger_id = ?
        AND completed_at IS NULL
    `).get(input.transactionId) as { id: string } | undefined;
    if (run === undefined) return;
    const review = this.database.prepare(`
      SELECT EXISTS (
        SELECT 1
        FROM sync_logs
        WHERE sync_run_id = ?
          AND reconciliation_state = 'PENDING_MANUAL_REVIEW'
      ) AS pending
    `).get(run.id) as { pending: number };
    const action = this.database.prepare(`
      SELECT COUNT(*) AS count
      FROM actions
      WHERE transaction_id = ?
        AND status != 'SUCCESS'
    `).get(input.transactionId) as { count: number };
    const status = review.pending !== 0 ||
      action.count !== 0
      ? 'PARTIAL'
      : 'COMPLETE';
    const completed = this.database.prepare(`
      UPDATE sync_runs
      SET phase = ?,
          error_message = NULL,
          completed_at = CURRENT_TIMESTAMP,
          lease_owner = NULL,
          lease_expires_at = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND lease_owner IS NOT NULL
    `).run(status, run.id);
    if (completed.changes !== 1) {
      throw new Error(
        `Sync Run ${run.id} is no longer actively leased`,
      );
    }
    const released = this.database.prepare(`
      UPDATE sync_schedules
      SET active_run_id = NULL,
          lease_owner = NULL,
          lease_expires_at = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE active_run_id = ?
    `).run(run.id);
    if (released.changes !== 1) {
      throw new Error(
        `Schedule did not release active Sync Run ${run.id}`,
      );
    }
  }

  public updateSyncProcessDeliveryStatus(transactionId: string): void {
    const row = this.database.prepare(`
      SELECT sync_runs.id, sync_runs.phase
      FROM sync_runs
      WHERE sync_runs.trigger_id = ?
    `).get(transactionId) as
      | { id: string; phase: 'COMPLETE' | 'PARTIAL' }
      | undefined;
    if (row === undefined) return;
    const aggregate = this.database.prepare(`
      SELECT
        EXISTS (
          SELECT 1
          FROM sync_logs
          WHERE sync_run_id = ?
            AND reconciliation_state = 'PENDING_MANUAL_REVIEW'
        ) AS has_review,
        EXISTS (
          SELECT 1
          FROM actions
          WHERE transaction_id = ?
            AND status != 'SUCCESS'
        ) AS has_incomplete_action
    `).get(row.id, transactionId) as {
      has_review: number;
      has_incomplete_action: number;
    };
    const phase = aggregate.has_review !== 0 ||
      aggregate.has_incomplete_action !== 0
      ? 'PARTIAL'
      : 'COMPLETE';
    this.database.prepare(`
      UPDATE sync_runs
      SET phase = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(phase, row.id);
  }

  public setSyncProcessPhase(
    input: {
      syncRunId: string;
      leaseOwner: string;
      leaseFenceAt?: string;
      phase: 'POLLING' | 'RECONCILING' | 'ACTIONS_READY';
    },
  ): void {
    const run = this.database.prepare(`
      SELECT id
      FROM sync_runs
      WHERE id = ? AND completed_at IS NULL
    `).get(input.syncRunId);
    if (run === undefined) return;
    const updated = this.database.prepare(`
      UPDATE sync_runs
      SET phase = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND lease_owner = ?
        AND completed_at IS NULL
        AND (? IS NULL OR lease_expires_at > ?)
    `).run(
      input.phase,
      input.syncRunId,
      input.leaseOwner,
      input.leaseFenceAt ?? null,
      input.leaseFenceAt ?? null,
    );
    if (updated.changes !== 1) {
      throw new SyncPersistenceCommandError(
        input.leaseFenceAt === undefined ? 'INVALID_PHASE' : 'LEASE_LOST',
        `Sync Run ${input.syncRunId} lease is no longer active`,
      );
    }
  }

  public updateSyncBootstrapDeliveryStatus(transactionId: string): void {
    const result = this.database.prepare(`
      SELECT
        CASE
          WHEN COUNT(*) FILTER (WHERE status = 'FAILED') > 0 THEN 'FAILED'
          WHEN COUNT(*) FILTER (
            WHERE status IN ('PENDING', 'PROCESSING')
          ) > 0 THEN 'PENDING'
          ELSE 'SUCCESS'
        END AS status,
        COALESCE(
          MAX(CASE WHEN status = 'FAILED' THEN delivery_error END),
          NULL
        ) AS delivery_error
      FROM actions
      WHERE transaction_id = ?
    `).get(transactionId) as
      | { status: 'PENDING' | 'SUCCESS' | 'FAILED'; delivery_error: string | null }
      | undefined;
    if (result === undefined) return;
    this.database.prepare(`
      UPDATE sync_bootstrap_runs
      SET delivery_status = ?,
          delivery_error = ?
      WHERE id = ?
    `).run(result.status, result.delivery_error, transactionId);
  }

  private getReviewableBootstrapRun(
    input: Pick<
      ApproveBootstrapMappingInput,
      | 'bootstrapRunId'
      | 'expectedSourcePollingRunId'
      | 'expectedTargetPollingRunId'
    >,
  ): ReviewableBootstrapRun {
    const run = this.database.prepare(`
      SELECT process_name, source_system_id, target_system_id,
             source_polling_run_id, target_polling_run_id
      FROM sync_bootstrap_runs
      WHERE id = ?
        AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
    `).get(input.bootstrapRunId) as
      | {
          process_name: string;
          source_system_id: string;
          target_system_id: string;
          source_polling_run_id: string | null;
          target_polling_run_id: string | null;
        }
      | undefined;
    if (
      run === undefined ||
      run.source_polling_run_id === null ||
      run.target_polling_run_id === null
    ) {
      throw new Error(
        `Sync Bootstrap run ${input.bootstrapRunId} is not reviewable`,
      );
    }
    const latest = this.getLatestSyncBootstrapRun(run.process_name);
    if (latest?.id !== input.bootstrapRunId) {
      throw new Error(
        `Sync Bootstrap run ${input.bootstrapRunId} is not the current run`,
      );
    }
    if (
      run.source_polling_run_id !== input.expectedSourcePollingRunId ||
      run.target_polling_run_id !== input.expectedTargetPollingRunId
    ) {
      throw new Error('Bootstrap review snapshot versions do not match');
    }
    return {
      ...run,
      source_polling_run_id: run.source_polling_run_id,
      target_polling_run_id: run.target_polling_run_id,
    };
  }

  private syncBootstrapNeedsReview(
    bootstrapRunId: string,
    sourcePollingRunId: string,
    targetPollingRunId: string,
  ): boolean {
    return this.database.prepare(`
      SELECT id
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND required_for_activation = 1
        AND snapshot_status = 'CURRENT'
        AND (
          state <> 'RESOLVED'
          OR approval_valid <> 1
          OR approved_target_polling_run_id <> ?
          OR (
            outcome <> 'UNMANAGED'
            AND approved_source_polling_run_id <> ?
          )
        )
      LIMIT 1
    `).get(
      bootstrapRunId,
      targetPollingRunId,
      sourcePollingRunId,
    ) !== undefined;
  }

  private advanceSyncBootstrapIfReady(bootstrapRunId: string): void {
    const run = this.database.prepare(`
      SELECT source_polling_run_id, target_polling_run_id
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(bootstrapRunId) as
      | {
          source_polling_run_id: string | null;
          target_polling_run_id: string | null;
        }
      | undefined;
    if (
      run === undefined ||
      run.source_polling_run_id === null ||
      run.target_polling_run_id === null
    ) {
      return;
    }
    const needsReview = this.syncBootstrapNeedsReview(
      bootstrapRunId,
      run.source_polling_run_id,
      run.target_polling_run_id,
    );
    this.database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = ?
      WHERE id = ?
        AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
    `).run(
      needsReview ? 'AWAITING_REVIEW' : 'AWAITING_ACTIVATION',
      bootstrapRunId,
    );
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
  ): void {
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
      return;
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
        return;
      }
      this.database.prepare(`
        UPDATE mappings
        SET state = ?, identifier = ?, archived_at = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(state, log.identifier, reusable.id);
      return;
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
        delivered_projection = COALESCE(
          excluded.delivered_projection,
          desired_projections.delivered_projection
        ),
        delivered_at = COALESCE(
          excluded.delivered_at,
          desired_projections.delivered_at
        ),
        source_present = excluded.source_present,
        polling_run_id = excluded.polling_run_id,
        source_version_kind = excluded.source_version_kind,
        source_version = excluded.source_version,
        desire_generation = excluded.desire_generation,
        updated_at = CURRENT_TIMESTAMP
    `).run(
      entityId,
      desired.internalId,
      log.system_id,
      log.external_id,
      desired.targetSystemId,
      JSON.stringify(desired.projection),
      desired.sourcePresent ? 1 : 0,
      log.polling_run_id,
      desired.deliveredProjection === undefined
        ? null
        : JSON.stringify(desired.deliveredProjection),
      desired.deliveredProjection === undefined ? null : new Date().toISOString(),
      sourceVersion?.kind ?? null,
      sourceVersion?.value ?? null,
      observed?.generation ?? 1,
    );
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
  ): void {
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
    if (current === undefined) return;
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
    const updated = this.database.prepare(`
      UPDATE desired_projections
      SET delivered_projection = ?,
          delivered_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ?
        AND internal_id = ?
        AND target_system_id = ?
    `).run(JSON.stringify(projection), entityId, internalId, targetSystem);
    if (updated.changes !== 1) {
      throw new Error(
        `No desired projection exists for ${entityId}:${internalId} ` +
          `and ${targetSystem}`,
      );
    }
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
  ): void {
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
      for (const mapping of superseded) {
        if (
          outcomes.get(log.id) === undefined ||
          !desiredActive.has(mapping.internal_id)
        ) {
          archive.run(mapping.id);
        }
      }
    }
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

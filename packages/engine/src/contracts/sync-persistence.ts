// SPDX-License-Identifier: Apache-2.0
import type { PollingPersistence } from './polling-persistence.js';
import type {
  PersistedSyncLog,
  ReconciliationPersistence,
} from './reconciliation-persistence.js';
import type { MappingIntent } from './process-reaction.js';
import type {
  DesireGenerationPersistence,
} from './desire-generation.js';

export class SyncBootstrapInspectionError extends Error {
  public override readonly name = 'SyncBootstrapInspectionError';
}

export type SyncBootstrapOutcome =
  | 'AUTO_MATCH'
  | 'PLANNED_CREATE'
  | 'UNMANAGED'
  | 'PENDING_MANUAL_REVIEW';

export interface SyncBootstrapRecordOutcome {
  systemId: string;
  externalId: string;
  outcome: SyncBootstrapOutcome;
  reason: string;
  candidateIds: string[];
}

export interface SyncBootstrapCounts {
  total: number;
  autoMatches: number;
  plannedCreates: number;
  unmanaged: number;
  pendingManualReview: number;
}

export type SyncBootstrapReviewDecision =
  | 'APPROVE_MAPPING'
  | 'REJECT_PAIRING'
  | 'CLASSIFY_TARGET_ONLY';

export interface SyncBootstrapReviewContext {
  bootstrapRunId: string;
  expectedSourcePollingRunId: string;
  expectedTargetPollingRunId: string;
  reviewer: string;
  reason: string;
}

export interface SyncBootstrapPairing {
  sourceSystemRecordId: string;
  targetSystemRecordId: string;
}

export interface ApproveBootstrapMappingInput
  extends SyncBootstrapReviewContext, SyncBootstrapPairing {}

export interface ClassifyBootstrapTargetOnlyInput
  extends SyncBootstrapReviewContext {
  targetSystemRecordId: string;
  classification: 'UNMANAGED';
}

export interface ActivateBootstrapReviewInput {
  bootstrapRunId: string;
  expectedSourcePollingRunId: string;
  expectedTargetPollingRunId: string;
  maximumSnapshotAgeMs: number;
  reviewer: string;
  reason: string;
  now?: Date;
}

export interface ActivatedBootstrapReview {
  bootstrapRunId: string;
  status: 'SUCCESS';
  sourcePollingRunId: string;
  targetPollingRunId: string;
}

export type SyncBootstrapDeliveryStatus = 'PENDING' | 'SUCCESS' | 'FAILED';

export interface SyncBootstrapActivationRecordResult {
  triggerId: string;
  actionCount: number;
  deliveryStatus: SyncBootstrapDeliveryStatus;
}

export interface SyncBootstrapActivationResult
  extends ActivatedBootstrapReview, SyncBootstrapActivationRecordResult {}

export interface SyncBootstrapActivationProcess {
  processName: string;
  activate(input: ActivateBootstrapReviewInput): SyncBootstrapActivationResult;
}

export interface SyncBootstrapActivationRecord {
  sourceSystemRecordId: string;
  sourcePayload: Record<string, unknown>;
  desiredProjection: Record<string, unknown>;
  targetSystemRecordId?: string;
  deliveredProjection?: Record<string, unknown>;
  sourcePollingRunId: string;
  targetPollingRunId: string;
}

export interface SyncBootstrapActivationPlan {
  sourceSystemId: string;
  targetSystemId: string;
  entityId: string;
  records: SyncBootstrapActivationRecord[];
}

export interface SyncBootstrapActivationAction {
  actionIndex: number;
  targetSystem: string;
  transformedPayload: unknown;
  operation: string;
  targetId?: string;
  mappingIntent?: MappingIntent;
  dependencyActionIndexes?: readonly number[];
}

export interface RecordSyncBootstrapActivationInput {
  transactionId: string;
  actions: readonly SyncBootstrapActivationAction[];
  payload: unknown;
}

export interface SyncBootstrapReport {
  bootstrapRunId: string;
  processName: string;
  sourceSystemId: string;
  targetSystemId: string;
  syncRunId: string;
  sourcePollingRunId: string;
  targetPollingRunId: string;
  status: 'SUCCESS' | 'PARTIAL';
  records: SyncBootstrapRecordOutcome[];
  counts: SyncBootstrapCounts;
}

export interface SyncBootstrapRefreshInput {
  bootstrapRunId: string;
  snapshot: 'source' | 'target';
}

export interface SyncBootstrapRefreshProcess {
  processName: string;
  refresh(input: SyncBootstrapRefreshInput): Promise<SyncBootstrapReport>;
}

export interface PersistedSyncBootstrapRun {
  id: string;
  syncRunId: string;
  status:
    | 'BOOTSTRAPPING'
    | 'AWAITING_REVIEW'
    | 'AWAITING_ACTIVATION'
    | 'SUCCESS'
    | 'FAILED';
}

export interface PersistedSyncBootstrapSnapshots {
  sourcePollingRunId: string;
  targetPollingRunId: string;
}

export interface SyncBootstrapInspectionRun {
  id: string;
  processName: string;
  status:
    | 'BOOTSTRAPPING'
    | 'AWAITING_REVIEW'
    | 'AWAITING_ACTIVATION'
    | 'SUCCESS'
    | 'FAILED';
  syncRunId: string;
  startedAt: string;
  completedAt: string | undefined;
  errorMessage: string | undefined;
  sourceSystemId: string;
  targetSystemId: string;
  sourceSnapshotId: string | undefined;
  targetSnapshotId: string | undefined;
  scheduleWasEnabled: boolean | undefined;
  deliveryStatus?: SyncBootstrapDeliveryStatus;
}

export interface SyncBootstrapInspectionReviewCounts {
  current: number;
  open: number;
  resolved: number;
}

export interface SyncBootstrapInspectionReviewCase {
  caseId: string;
  bootstrapRunId: string;
  systemId: string;
  externalId: string;
  reason: string;
  outcome: string | undefined;
  state: 'OPEN' | 'RESOLVED';
  candidateRecordIds: string[];
  snapshotStatus: 'CURRENT';
  proposalKind: string;
}

export interface SyncBootstrapInspectionSchedule {
  enabled: boolean;
  nextDueAt: string;
}

export interface SyncBootstrapInspectionPersistence {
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

export interface BeginSyncBootstrapInput {
  bootstrapRunId: string;
  processName: string;
  sourceSystemId: string;
  targetSystemId: string;
  entityId: string;
  syncRunId: string;
}

export interface SyncBootstrapPersistence
  extends PollingPersistence, ReconciliationPersistence {
  resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): string | undefined;
  replaceMapping(
    entityId: string,
    internalId: string,
    systemId: string,
    externalId: string,
  ): void;
  listSyncLogsForPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[];
  beginSyncBootstrap(input: BeginSyncBootstrapInput): void;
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
}

export interface RecordSyncProcessInput {
  transactionId: string;
  sourceSystem: string;
  eventType: string;
  sourceId: string;
  payload: unknown;
  createTrigger: boolean;
}

export interface CompleteSyncProcessInput {
  transactionId: string;
}

export interface SyncProcessPersistence
  extends SyncBootstrapPersistence, DesireGenerationPersistence {
  setSyncProcessPhase(
    input: {
      syncRunId: string;
      leaseOwner: string;
      phase: 'POLLING' | 'RECONCILING' | 'ACTIONS_READY';
    },
  ): void;
  getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): {
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined;
  recordSyncProcess(input: RecordSyncProcessInput): void;
  completeSyncProcess(input: CompleteSyncProcessInput): void;
}

export interface BootstrapMappingDecisionResult
  extends SyncBootstrapPairing {
  resolvedCaseCount: number;
  remainingPairings: SyncBootstrapPairing[];
}

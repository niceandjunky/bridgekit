// SPDX-License-Identifier: Apache-2.0
import type { PollingPersistence } from './polling-persistence.js';
import type {
  PersistedSyncLog,
  ReconciliationPersistence,
} from './reconciliation-persistence.js';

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
  | 'CLASSIFY_LEARNING_ONLY';

export interface ApproveBootstrapMappingInput {
  bootstrapRunId: string;
  sourceSystemRecordId: string;
  targetSystemRecordId: string;
  reviewer: string;
  reason: string;
}

export interface ClassifyBootstrapLearningOnlyInput {
  bootstrapRunId: string;
  targetSystemRecordId: string;
  classification: 'UNMANAGED';
  reviewer: string;
  reason: string;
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
  classifySyncBootstrapLearningOnly(
    input: ClassifyBootstrapLearningOnlyInput,
  ): void;
  activateSyncBootstrapReview(
    input: ActivateBootstrapReviewInput,
  ): ActivatedBootstrapReview;
}

export interface BootstrapMappingDecisionResult {
  resolvedCaseCount: number;
  sourceSystemRecordId: string;
  targetSystemRecordId: string;
}

// SPDX-License-Identifier: Apache-2.0
import type {
  AcquirePollingInput,
  ManualSyncRunRequest,
  PollingRecord,
  RecordSyncBootstrapActivationInput,
  ResolvedSyncBootstrapOperatorCommand,
  ReconciliationContributionEvidence,
  SyncBootstrapActivationContribution,
  SyncBootstrapActivationPlan,
  SyncPersistenceBootstrapCommand,
  SyncBootstrapReport,
  SyncPersistenceBootstrapInspection,
  SyncPersistenceContributionOutcome,
  SyncBootstrapOutcome,
  SyncBootstrapReviewDecision,
  SyncPersistenceModule,
  SyncPersistencePollingResult,
  SyncProcessContributionEvidence,
  RequestManualSyncRunInput,
} from '../contracts/sync-persistence.js';
import { validateActionDependencies } from '../contracts/action-dependency.js';
import type {
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
  AsyncPersistenceModule,
  CompleteSyncClaimCommand,
  SetSyncProcessPhaseCommand,
} from './app-persistence-contract.js';
import { SyncPersistenceCommandError } from '../contracts/sync-persistence.js';
import {
  bootstrapProposalRecordKey,
  planBootstrapProposalAcceptance,
  type BootstrapProposalRecord,
  type BootstrapProposalAcceptanceContext,
  type BootstrapProposalAcceptancePlan,
  type BootstrapProposalReviewEvidence,
} from '../sync/bootstrap-proposal-acceptance.js';

type SyncBootstrapPhase = SyncPersistenceBootstrapInspection['phase'];
type ManualRunRejectionReason =
  Extract<ManualSyncRunRequest, { accepted: false }>['reason'];

export interface EngineSyncHistoryFacts {
  readonly current?: boolean;
  readonly failedRecoverable?: boolean;
  readonly historical?: boolean;
  readonly activeReview?: boolean;
  readonly activating?: boolean;
  readonly successful?: boolean;
}

export type EngineSyncHistoryClassification =
  | 'CURRENT'
  | 'FAILED_RECOVERABLE'
  | 'HISTORICAL'
  | 'ACTIVE_REVIEW'
  | 'ACTIVATING'
  | 'SUCCESSFUL';

export interface EngineSyncHistorySemantics {
  readonly classification: EngineSyncHistoryClassification;
  readonly protected: boolean;
}

export function engineSyncHistoryFact(
  row: Readonly<Record<string, unknown>>,
  key: string,
): boolean {
  const value = row[key] ?? row[key.toLowerCase()];
  return value === true || value === 1 || value === '1' || value === 'true';
}

export function classifyEngineSyncHistory(
  facts: EngineSyncHistoryFacts,
): EngineSyncHistorySemantics {
  if (facts.activeReview) {
    return { classification: 'ACTIVE_REVIEW', protected: true };
  }
  if (facts.activating) {
    return { classification: 'ACTIVATING', protected: true };
  }
  if (facts.failedRecoverable) {
    return { classification: 'FAILED_RECOVERABLE', protected: true };
  }
  if (facts.current) {
    return { classification: 'CURRENT', protected: true };
  }
  if (facts.successful) {
    return { classification: 'SUCCESSFUL', protected: true };
  }
  return { classification: 'HISTORICAL', protected: false };
}

export function classifyEngineTarSyncHistory(
  row: Readonly<Record<string, unknown>>,
): EngineSyncHistorySemantics {
  return classifyEngineSyncHistory({
    current:
      engineSyncHistoryFact(row, 'hasActiveRun') ||
      engineSyncHistoryFact(row, 'hasSnapshot'),
    failedRecoverable:
      engineSyncHistoryFact(row, 'hasPendingDelivery') ||
      engineSyncHistoryFact(row, 'hasFailedBootstrap'),
    activeReview:
      engineSyncHistoryFact(row, 'hasActiveBootstrapReview'),
    activating:
      engineSyncHistoryFact(row, 'hasBootstrapEvidence') &&
      !engineSyncHistoryFact(row, 'hasFailedBootstrap') &&
      !engineSyncHistoryFact(row, 'hasActiveBootstrapReview') &&
      !engineSyncHistoryFact(row, 'hasSuccessfulBootstrap'),
    successful:
      engineSyncHistoryFact(row, 'hasSuccessfulBootstrap'),
    historical:
      !engineSyncHistoryFact(row, 'hasActiveRun') &&
      !engineSyncHistoryFact(row, 'hasSnapshot') &&
      !engineSyncHistoryFact(row, 'hasBootstrapEvidence'),
  });
}

export function classifyEngineSyncSnapshotHistory(
  row: Readonly<Record<string, unknown>>,
): EngineSyncHistorySemantics {
  return classifyEngineSyncHistory({
    current:
      engineSyncHistoryFact(row, 'isRunning') ||
      engineSyncHistoryFact(row, 'hasActiveRun') ||
      engineSyncHistoryFact(row, 'hasActiveSchedule') ||
      engineSyncHistoryFact(row, 'hasDesiredProjectionReference'),
    failedRecoverable:
      engineSyncHistoryFact(row, 'hasPendingDelivery') ||
      engineSyncHistoryFact(row, 'hasFailedBootstrap'),
    activeReview:
      engineSyncHistoryFact(row, 'hasOpenReview') ||
      engineSyncHistoryFact(row, 'hasOpenBootstrapReview') ||
      engineSyncHistoryFact(row, 'hasActiveBootstrapReview'),
    activating:
      engineSyncHistoryFact(row, 'hasBootstrapEvidence') &&
      !engineSyncHistoryFact(row, 'hasFailedBootstrap') &&
      !engineSyncHistoryFact(row, 'hasActiveBootstrapReview') &&
      !engineSyncHistoryFact(row, 'hasSuccessfulBootstrap'),
    successful:
      engineSyncHistoryFact(row, 'hasSuccessfulBootstrap'),
    historical:
      engineSyncHistoryFact(row, 'hasNewerSuccessfulSnapshot'),
  });
}

export function classifyEngineSyncRunHistory(
  row: Readonly<Record<string, unknown>>,
): EngineSyncHistorySemantics {
  const hasBootstrapEvidence =
    engineSyncHistoryFact(row, 'hasBootstrapEvidence');
  return classifyEngineSyncHistory({
    current:
      engineSyncHistoryFact(row, 'hasActiveSchedule') ||
      engineSyncHistoryFact(row, 'hasSnapshot'),
    failedRecoverable:
      engineSyncHistoryFact(row, 'hasPendingDelivery') ||
      engineSyncHistoryFact(row, 'hasFailedBootstrap'),
    activeReview:
      engineSyncHistoryFact(row, 'hasActiveBootstrapReview'),
    activating:
      hasBootstrapEvidence &&
      !engineSyncHistoryFact(row, 'hasFailedBootstrap') &&
      !engineSyncHistoryFact(row, 'hasActiveBootstrapReview') &&
      !engineSyncHistoryFact(row, 'hasSuccessfulBootstrap'),
    successful:
      engineSyncHistoryFact(row, 'hasSuccessfulBootstrap'),
    historical:
      !engineSyncHistoryFact(row, 'hasActiveSchedule') &&
      !engineSyncHistoryFact(row, 'hasSnapshot') &&
      !engineSyncHistoryFact(row, 'hasPendingDelivery') &&
      !hasBootstrapEvidence,
  });
}

export type EngineSyncScheduleAdmission =
  | 'ADMITTED'
  | 'SCHEDULE_NOT_REGISTERED'
  | 'BOOTSTRAP_REQUIRED'
  | 'SCHEDULE_DISABLED'
  | 'ACTIVE_RUN'
  | 'OCCURRENCE_EXISTS';

export interface EngineSyncBootstrapReviewAttribution {
  readonly reviewer: string;
  readonly reason: string;
}

export interface EngineSyncBootstrapSnapshotEvidence {
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
}

export interface EngineSyncScheduleIntent {
  readonly bootstrapWasEnabled: boolean | null;
  readonly enabled: boolean;
  readonly revisionIncrement: 0 | 1;
}

export interface EngineSyncOccurrenceIdentity {
  readonly sourceId: string;
  readonly rawPayload: {
    readonly processName: string;
    readonly scheduledOccurrenceAt: string;
    readonly manual?: true;
  };
}

export function resolveEngineSyncBootstrapOperatorCommand(
  command: ResolvedSyncBootstrapOperatorCommand,
): SyncPersistenceBootstrapCommand {
  switch (command.kind) {
    case 'START':
      return {
        ...command,
        kind: 'START_BOOTSTRAP',
      };
    case 'REFRESH':
      return {
        ...command,
        kind: 'REFRESH_BOOTSTRAP',
      };
    case 'REVIEW': {
      const { decision, ...review } = command;
      if (decision === 'CLASSIFY') {
        return {
          ...review,
          kind: 'CLASSIFY_BOOTSTRAP_TARGET_ONLY',
        };
      }
      return {
        ...review,
        kind: decision === 'APPROVE'
          ? 'APPROVE_BOOTSTRAP_PAIRING'
          : 'REJECT_BOOTSTRAP_PAIRING',
      };
    }
    case 'APPROVE_ALL':
      return {
        ...command,
        kind: 'ACCEPT_BOOTSTRAP_PROPOSALS',
      };
    case 'ACTIVATE':
      return {
        ...command,
        kind: 'ACTIVATE_BOOTSTRAP',
      };
  }
}

export function planEngineSyncScheduleIntent(input: {
  readonly bootstrapRequired: boolean;
  readonly currentEnabled: boolean;
  readonly storedBootstrapIntent: boolean | null;
  readonly requestedEnabled: boolean;
}): EngineSyncScheduleIntent {
  const previousIntent =
    input.storedBootstrapIntent ?? input.currentEnabled;
  return {
    bootstrapWasEnabled: input.bootstrapRequired
      ? input.requestedEnabled
      : null,
    enabled: input.bootstrapRequired ? false : input.requestedEnabled,
    revisionIncrement: previousIntent === input.requestedEnabled ? 0 : 1,
  };
}

export function resolveEngineSyncBootstrapScheduleRestoration(input: {
  readonly storedBootstrapIntent: boolean | null;
  readonly scheduleWasEnabledBeforeBootstrap: boolean | undefined;
  readonly currentEnabled: boolean;
}): boolean {
  return input.storedBootstrapIntent ??
    input.scheduleWasEnabledBeforeBootstrap ??
    input.currentEnabled;
}

export function engineSyncBootstrapRequired(input: {
  readonly policy: 'none' | 'required-once' | undefined;
  readonly latestStatus: SyncBootstrapPhase | undefined;
  readonly hasActiveRun: boolean;
  readonly hasSuccessfulRun: boolean;
}): boolean {
  if (input.latestStatus === 'AWAITING_START') {
    return input.policy === 'required-once';
  }
  if (input.hasActiveRun) return true;
  if (input.policy !== 'required-once') return false;
  return !input.hasSuccessfulRun;
}

export function shouldEngineAwaitSyncBootstrapStart(input: {
  readonly policy: 'none' | 'required-once';
  readonly latestBootstrapRunId: string | undefined;
}): boolean {
  return input.policy === 'required-once' &&
    input.latestBootstrapRunId === undefined;
}

export function planEngineSyncOccurrenceIdentity(input: {
  readonly processName: string;
  readonly scheduledOccurrenceAt: string;
  readonly sourceKind: 'schedule' | 'manual';
}): EngineSyncOccurrenceIdentity {
  const manual = input.sourceKind === 'manual';
  return {
    sourceId:
      `${input.sourceKind}:${input.processName}:` +
      input.scheduledOccurrenceAt,
    rawPayload: {
      processName: input.processName,
      scheduledOccurrenceAt: input.scheduledOccurrenceAt,
      ...(manual ? { manual: true } : {}),
    },
  };
}

export function engineManualSyncRunOccurrenceAt(
  input: RequestManualSyncRunInput,
): string {
  return (input.requestedAt ?? new Date()).toISOString();
}

export function engineManualSyncRunRejection(input: {
  readonly scheduleRegistered: boolean;
  readonly bootstrapRequired: boolean;
  readonly enabled: boolean;
  readonly activeRunId: string | undefined;
  readonly existingRunId: string | undefined;
}): ManualRunRejectionReason | undefined {
  const admission = evaluateEngineSyncScheduleAdmission(input);
  return admission === 'ADMITTED' ? undefined : admission;
}

export function evaluateEngineSyncScheduleAdmission(input: {
  readonly scheduleRegistered: boolean;
  readonly bootstrapRequired: boolean;
  readonly enabled: boolean;
  readonly activeRunId?: string;
  readonly existingRunId?: string;
}): EngineSyncScheduleAdmission {
  if (!input.scheduleRegistered) return 'SCHEDULE_NOT_REGISTERED';
  if (input.bootstrapRequired) return 'BOOTSTRAP_REQUIRED';
  if (!input.enabled) return 'SCHEDULE_DISABLED';
  if (input.activeRunId !== undefined) return 'ACTIVE_RUN';
  if (input.existingRunId !== undefined) return 'OCCURRENCE_EXISTS';
  return 'ADMITTED';
}

export type EngineSyncOccurrenceRecoveryPlan =
  | {
      readonly kind: 'CREATE';
      readonly occurrence: {
        readonly occurrenceAt: string;
        readonly owner: string;
        readonly leaseExpiresAt: string;
        readonly nextDueAt: string;
      };
    }
  | {
      readonly kind: 'PRESERVE';
      readonly schedule: {
        readonly processName: string;
        readonly nextDueAt: string;
      };
    }
  | {
      readonly kind: 'RESUME';
      readonly attachment: {
        readonly processName: string;
        readonly runId: string;
      };
      readonly lease: {
        readonly runId: string;
        readonly owner: string;
        readonly now: Date;
        readonly expiresAt: string;
        readonly processName: string;
      };
    };

export function planEngineSyncOccurrenceRecovery(input: {
  readonly existingRunId: string | undefined;
  readonly completedAt: string | null | undefined;
  readonly processName: string;
  readonly occurrenceAt: string;
  readonly owner: string;
  readonly now: Date;
  readonly leaseExpiresAt: string;
  readonly nextDueAt: string;
}): EngineSyncOccurrenceRecoveryPlan {
  if (input.existingRunId === undefined) {
    return {
      kind: 'CREATE',
      occurrence: {
        occurrenceAt: input.occurrenceAt,
        owner: input.owner,
        leaseExpiresAt: input.leaseExpiresAt,
        nextDueAt: input.nextDueAt,
      },
    };
  }
  if (input.completedAt !== null) {
    return {
      kind: 'PRESERVE',
      schedule: {
        processName: input.processName,
        nextDueAt: input.nextDueAt,
      },
    };
  }
  return {
    kind: 'RESUME',
    attachment: {
      processName: input.processName,
      runId: input.existingRunId,
    },
    lease: {
      runId: input.existingRunId,
      owner: input.owner,
      now: input.now,
      expiresAt: input.leaseExpiresAt,
      processName: input.processName,
    },
  };
}

export interface EngineSyncOccurrenceRecoveryEffects<Result> {
  create(
    occurrence: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'CREATE' }
    >['occurrence'],
  ): Result;
  preserve(
    schedule: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'PRESERVE' }
    >['schedule'],
  ): void;
  attach(
    attachment: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['attachment'],
  ): void;
  resume(
    lease: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['lease'],
  ): Result;
}

export function executeSyncEngineOccurrenceRecovery<Result>(
  plan: EngineSyncOccurrenceRecoveryPlan,
  effects: EngineSyncOccurrenceRecoveryEffects<Result>,
): Result | undefined {
  switch (plan.kind) {
    case 'CREATE':
      return effects.create(plan.occurrence);
    case 'PRESERVE':
      effects.preserve(plan.schedule);
      return undefined;
    case 'RESUME':
      effects.attach(plan.attachment);
      return effects.resume(plan.lease);
  }
}

export interface AsyncEngineSyncOccurrenceRecoveryEffects<Result> {
  create(
    occurrence: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'CREATE' }
    >['occurrence'],
  ): Promise<Result>;
  preserve(
    schedule: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'PRESERVE' }
    >['schedule'],
  ): Promise<void>;
  attach(
    attachment: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['attachment'],
  ): Promise<void>;
  resume(
    lease: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['lease'],
  ): Promise<Result>;
}

export async function executeAsyncEngineSyncOccurrenceRecovery<Result>(
  plan: EngineSyncOccurrenceRecoveryPlan,
  effects: AsyncEngineSyncOccurrenceRecoveryEffects<Result>,
): Promise<Result | undefined> {
  switch (plan.kind) {
    case 'CREATE':
      return effects.create(plan.occurrence);
    case 'PRESERVE':
      await effects.preserve(plan.schedule);
      return undefined;
    case 'RESUME':
      await effects.attach(plan.attachment);
      return effects.resume(plan.lease);
  }
}

export function assertEngineSyncRunLease(input: {
  readonly syncRunId: string;
  readonly phase: string | undefined;
  readonly leaseOwner: string | null | undefined;
  readonly leaseExpiresAt: string | Date | null | undefined;
  readonly completedAt: string | Date | null | undefined;
  readonly expectedLeaseOwner: string;
  readonly leaseFenceAt?: string;
}): asserts input is
  typeof input & { phase: string } {
  const leaseActive =
    input.phase !== undefined &&
    input.completedAt === null &&
    input.leaseOwner === input.expectedLeaseOwner &&
    (
      input.leaseFenceAt === undefined ||
      (
        input.leaseExpiresAt !== null &&
        input.leaseExpiresAt !== undefined &&
        new Date(input.leaseExpiresAt).getTime() >
          new Date(input.leaseFenceAt).getTime()
      )
    );
  if (!leaseActive) {
    throw new SyncPersistenceCommandError(
      input.leaseFenceAt === undefined ? 'INVALID_PHASE' : 'LEASE_LOST',
      `Sync Run ${input.syncRunId} has no active lease for ` +
        input.expectedLeaseOwner,
    );
  }
}

export function assertEngineSyncBootstrapStart(
  inspection: SyncPersistenceBootstrapInspection,
  latestBootstrapRunId: string | undefined,
  expectedRevision: string,
): void {
  assertEngineSyncBootstrapRevision(inspection, expectedRevision);
  assertEngineSyncBootstrapCurrent(inspection, latestBootstrapRunId);
  assertEngineSyncBootstrapPhase(
    inspection,
    ['AWAITING_START'],
    'start',
  );
}

export function assertEngineSyncBootstrapRevision(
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

export function assertEngineSyncBootstrapPhase(
  inspection: SyncPersistenceBootstrapInspection,
  allowedPhases: readonly SyncBootstrapPhase[],
  action: string,
): void {
  if (!allowedPhases.includes(inspection.phase)) {
    throw new SyncPersistenceCommandError(
      'INVALID_PHASE',
      `Sync Bootstrap run ${inspection.bootstrapRunId} has phase ` +
        `${inspection.phase} and cannot be ${action}`,
    );
  }
}

export function assertEngineSyncBootstrapEvidence(
  inspection: SyncPersistenceBootstrapInspection,
  evidence: EngineSyncBootstrapSnapshotEvidence,
): void {
  if (
    inspection.sourceSnapshotId !== evidence.sourcePollingRunId ||
    inspection.targetSnapshotId !== evidence.targetPollingRunId
  ) {
    throw new SyncPersistenceCommandError(
      'STALE_EVIDENCE',
      `Sync Bootstrap run ${inspection.bootstrapRunId} does not match ` +
        'the submitted Poll Run evidence',
    );
  }
}

export function assertEngineSyncBootstrapCurrent(
  inspection: SyncPersistenceBootstrapInspection,
  latestBootstrapRunId: string | undefined,
): void {
  if (latestBootstrapRunId !== inspection.bootstrapRunId) {
    throw new SyncPersistenceCommandError(
      'STALE_EVIDENCE',
      `Sync Bootstrap run ${inspection.bootstrapRunId} is not the latest run`,
    );
  }
}

export function assertEngineSyncBootstrapReviewable(
  inspection: SyncPersistenceBootstrapInspection,
  evidence: EngineSyncBootstrapSnapshotEvidence,
): void {
  assertEngineSyncBootstrapPhase(
    inspection,
    ['AWAITING_REVIEW', 'AWAITING_ACTIVATION'],
    'reviewed',
  );
  assertEngineSyncBootstrapEvidence(inspection, evidence);
}

export function assertEngineSyncBootstrapReport(
  report: SyncBootstrapReport,
  command: {
    bootstrapRunId: string;
    processName: string;
  },
  inspection: SyncPersistenceBootstrapInspection,
): void {
  if (
    report.bootstrapRunId !== command.bootstrapRunId ||
    report.processName !== command.processName ||
    report.syncRunId !== inspection.syncRunId ||
    report.sourceSystemId !== inspection.sourceSystemId ||
    report.targetSystemId !== inspection.targetSystemId
  ) {
    throw new SyncPersistenceCommandError(
      'CONTRIBUTION_FAILED',
      'Bootstrap completion contribution returned mismatched ' +
        'authoritative identities',
    );
  }
}

export function assertEngineSyncBootstrapRefreshEvidence(
  report: SyncBootstrapReport,
  command: {
    snapshot: 'source' | 'target';
  },
  inspection: SyncPersistenceBootstrapInspection,
): void {
  if (
    command.snapshot === 'source' &&
    report.targetPollingRunId !== inspection.targetSnapshotId
  ) {
    throw new SyncPersistenceCommandError(
      'STALE_EVIDENCE',
      'Bootstrap source refresh changed the retained target snapshot',
    );
  }
  if (
    command.snapshot === 'target' &&
    report.sourcePollingRunId !== inspection.sourceSnapshotId
  ) {
    throw new SyncPersistenceCommandError(
      'STALE_EVIDENCE',
      'Bootstrap target refresh changed the retained source snapshot',
    );
  }
}

export function normalizeEngineSyncBootstrapReview(
  attribution: EngineSyncBootstrapReviewAttribution,
): EngineSyncBootstrapReviewAttribution {
  const normalizedReviewer = attribution.reviewer.trim();
  const normalizedReason = attribution.reason.trim();
  if (normalizedReviewer.length === 0 || normalizedReason.length === 0) {
    throw new Error('Bootstrap review requires a reviewer and reason');
  }
  return {
    reviewer: normalizedReviewer,
    reason: normalizedReason,
  };
}

export interface EngineSyncBootstrapReviewCaseEffect {
  readonly identity: BootstrapProposalRecord['identity'];
  readonly state: 'OPEN' | 'RESOLVED';
  readonly decision: SyncBootstrapReviewDecision;
  readonly reason: string;
  readonly reviewer: string;
  readonly reviewedAt: string;
  readonly reviewedDate: Date;
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
  readonly approvalValid: boolean;
  readonly proposal: Record<string, unknown>;
}

export interface EngineSyncBootstrapOutcomeEffect {
  readonly identity: BootstrapProposalRecord['identity'];
  readonly proposal: Record<string, unknown>;
}

export interface EngineSyncBootstrapPairingReviewPlan {
  readonly reviewCases: readonly EngineSyncBootstrapReviewCaseEffect[];
  readonly outcomes: readonly EngineSyncBootstrapOutcomeEffect[];
}

export interface EngineSyncBootstrapReviewInput {
  readonly proposals: readonly BootstrapProposalRecord[];
  readonly reviewCases: readonly BootstrapProposalReviewEvidence[];
  readonly sourceSystemId: string;
  readonly targetSystemId: string;
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
  readonly reviewer: string;
  readonly reason: string;
  readonly now?: Date;
}

function assertEngineSyncBootstrapReviewCaseCurrent(input: {
  readonly proposal: BootstrapProposalRecord;
  readonly reviewCase: BootstrapProposalReviewEvidence;
}): void {
  const { proposal, reviewCase } = input;
  if (
    (reviewCase.outcome !== null &&
      reviewCase.outcome !== proposal.outcome) ||
    reviewCase.reason !== proposal.reason ||
    stableJson(reviewCase.candidateRecordIds) !==
      stableJson(proposal.candidateRecordIds) ||
    !engineBootstrapReviewEvidenceMatches(
      reviewCase.evidence,
      proposal.evidence,
      reviewCase.proposal,
      proposal.proposal,
    )
  ) {
    throw new SyncPersistenceCommandError(
      'CORRUPT_STATE',
      'Bootstrap review case evidence does not match its current proposal',
    );
  }
}

function bootstrapPairingForRecord(
  record: BootstrapProposalRecord | BootstrapProposalReviewEvidence,
  candidateId: string,
  sourceSystemId: string,
  targetSystemId: string,
): {
  sourceSystemRecordId: string;
  targetSystemRecordId: string;
} {
  if (record.identity.systemId === sourceSystemId) {
    return {
      sourceSystemRecordId: record.identity.externalId,
      targetSystemRecordId: candidateId,
    };
  }
  if (record.identity.systemId === targetSystemId) {
    return {
      sourceSystemRecordId: candidateId,
      targetSystemRecordId: record.identity.externalId,
    };
  }
  throw new SyncPersistenceCommandError(
    'CORRUPT_STATE',
    `Bootstrap review case ${record.identity.systemId}:` +
      `${record.identity.externalId} belongs to an unknown system`,
  );
}

export function engineSyncBootstrapCurrentPairingDecisions(
  proposal: Readonly<Record<string, unknown>>,
  sourcePollingRunId: string,
  targetPollingRunId: string,
): Array<Record<string, unknown>> {
  const decisions = proposal.pairingDecisions;
  if (decisions === undefined) return [];
  if (!Array.isArray(decisions)) {
    throw new SyncPersistenceCommandError(
      'CORRUPT_STATE',
      'Bootstrap pairing decisions must be an array',
    );
  }
  return decisions.filter((entry): entry is Record<string, unknown> =>
    typeof entry === 'object' &&
    entry !== null &&
    !Array.isArray(entry) &&
    entry.sourcePollingRunId === sourcePollingRunId &&
    entry.targetPollingRunId === targetPollingRunId
  ).map((entry) => ({ ...entry }));
}

export function planEngineSyncBootstrapPairingReview(input:
  & EngineSyncBootstrapReviewInput
  & {
    readonly sourceSystemRecordId: string;
    readonly targetSystemRecordId: string;
    readonly decision: 'APPROVE_MAPPING' | 'REJECT_PAIRING';
  },
): EngineSyncBootstrapPairingReviewPlan {
  const { reviewer, reason } = normalizeEngineSyncBootstrapReview(input);
  const reviewedDate = input.now ?? new Date();
  if (!Number.isFinite(reviewedDate.getTime())) {
    throw new Error('Bootstrap review requires a valid time');
  }
  const reviewedAt = reviewedDate.toISOString();
  const outcomesByIdentity = new Map(
    input.proposals.map((proposal) => [
      bootstrapProposalRecordKey(proposal.identity),
      proposal,
    ]),
  );
  const selectedCases = input.reviewCases.filter((reviewCase) =>
    (
      reviewCase.identity.systemId === input.sourceSystemId &&
      reviewCase.identity.externalId === input.sourceSystemRecordId &&
      reviewCase.candidateRecordIds.includes(input.targetSystemRecordId)
    ) || (
      reviewCase.identity.systemId === input.targetSystemId &&
      reviewCase.identity.externalId === input.targetSystemRecordId &&
      reviewCase.candidateRecordIds.includes(input.sourceSystemRecordId)
    )
  );
  if (selectedCases.length !== 2) {
    throw new Error(
      `Bootstrap mapping ${input.sourceSystemRecordId} -> ` +
        `${input.targetSystemRecordId} is not a current review pairing`,
    );
  }
  for (const reviewCase of selectedCases) {
    const proposal = outcomesByIdentity.get(
        bootstrapProposalRecordKey(reviewCase.identity),
    );
    if (proposal === undefined) {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          'Bootstrap review case has no current proposal outcome',
        );
    }
    assertEngineSyncBootstrapReviewCaseCurrent({ proposal, reviewCase });
  }
  const alreadyReviewed = selectedCases.every((reviewCase) =>
    engineSyncBootstrapCurrentPairingDecisions(
        reviewCase.proposal,
        input.sourcePollingRunId,
        input.targetPollingRunId,
    ).some((entry) =>
        entry.sourceSystemRecordId === input.sourceSystemRecordId &&
        entry.targetSystemRecordId === input.targetSystemRecordId &&
        entry.decision === input.decision
    )
  );
  if (alreadyReviewed) {
    return { reviewCases: [], outcomes: [] };
  }
  const decision = {
    sourceSystemRecordId: input.sourceSystemRecordId,
    targetSystemRecordId: input.targetSystemRecordId,
    decision: input.decision,
    reviewer,
    reason,
    sourcePollingRunId: input.sourcePollingRunId,
    targetPollingRunId: input.targetPollingRunId,
    reviewedAt,
  };
  const reviewCases = selectedCases.map((reviewCase) => {
    const caseProposal = structuredClone(
      reviewCase.proposal,
    ) as Record<string, unknown>;
    const pairingDecisions = engineSyncBootstrapCurrentPairingDecisions(
      caseProposal,
      input.sourcePollingRunId,
      input.targetPollingRunId,
    );
    const otherApproval = pairingDecisions.find((entry) =>
      entry.decision === 'APPROVE_MAPPING' &&
      (
        entry.sourceSystemRecordId !== input.sourceSystemRecordId ||
        entry.targetSystemRecordId !== input.targetSystemRecordId
      )
    );
    if (input.decision === 'APPROVE_MAPPING' && otherApproval !== undefined) {
      throw new Error(
        'Bootstrap record already has a different approved generated-ID mapping',
      );
    }
    const updatedDecisions = [
      ...pairingDecisions.filter((entry) =>
        entry.sourceSystemRecordId !== input.sourceSystemRecordId ||
        entry.targetSystemRecordId !== input.targetSystemRecordId
      ),
      decision,
    ];
    const approvals = updatedDecisions.filter((entry) =>
      entry.decision === 'APPROVE_MAPPING'
    );
    const allCandidatesResolved = reviewCase.candidateRecordIds.length > 0 &&
      reviewCase.candidateRecordIds.every((candidateId) => {
        const pairing = bootstrapPairingForRecord(
          reviewCase,
          candidateId,
          input.sourceSystemId,
          input.targetSystemId,
        );
        return updatedDecisions.some((entry) =>
          entry.sourceSystemRecordId === pairing.sourceSystemRecordId &&
          entry.targetSystemRecordId === pairing.targetSystemRecordId
        );
      });
    const state = allCandidatesResolved && approvals.length <= 1
      ? 'RESOLVED' as const
      : 'OPEN' as const;
    const approval = approvals[0];
    caseProposal.pairingDecisions = updatedDecisions;
    if (approval === undefined) {
      delete caseProposal.approvedSourceSystemRecordId;
      delete caseProposal.approvedTargetSystemRecordId;
      caseProposal.rejectedSourceSystemRecordId =
        input.sourceSystemRecordId;
      caseProposal.rejectedTargetSystemRecordId =
        input.targetSystemRecordId;
    } else {
      caseProposal.approvedSourceSystemRecordId =
        approval.sourceSystemRecordId;
      caseProposal.approvedTargetSystemRecordId =
        approval.targetSystemRecordId;
    }
    caseProposal.reviewer = reviewer;
    caseProposal.reason = reason;
    caseProposal.reviewedAt = reviewedAt;
    return {
      identity: reviewCase.identity,
      state,
      decision: approval === undefined
        ? 'REJECT_PAIRING' as const
        : 'APPROVE_MAPPING' as const,
      reason,
      reviewer,
      reviewedAt,
      reviewedDate,
      sourcePollingRunId: input.sourcePollingRunId,
      targetPollingRunId: input.targetPollingRunId,
      approvalValid: state === 'RESOLVED',
      proposal: caseProposal,
    };
  });
  const outcomes = [
    outcomesByIdentity.get(bootstrapProposalRecordKey({
      systemId: input.sourceSystemId,
      externalId: input.sourceSystemRecordId,
    })),
    outcomesByIdentity.get(bootstrapProposalRecordKey({
      systemId: input.targetSystemId,
      externalId: input.targetSystemRecordId,
    })),
  ].flatMap((outcome) => {
    if (outcome === undefined) return [];
    const proposal = structuredClone(
      outcome.proposal,
    ) as Record<string, unknown>;
    if (input.decision === 'APPROVE_MAPPING') {
      proposal.approvedMapping = {
        sourceSystemRecordId: input.sourceSystemRecordId,
        targetSystemRecordId: input.targetSystemRecordId,
        mappingKey: 'System Record ID',
      };
    } else {
      const approved = proposal.approvedMapping;
      if (
        typeof approved === 'object' &&
        approved !== null &&
        !Array.isArray(approved) &&
        approved.sourceSystemRecordId === input.sourceSystemRecordId &&
        approved.targetSystemRecordId === input.targetSystemRecordId
      ) {
        delete proposal.approvedMapping;
      }
    }
    return [{ identity: outcome.identity, proposal }];
  });
  return { reviewCases, outcomes };
}

export function planEngineSyncBootstrapTargetClassification(input:
  & EngineSyncBootstrapReviewInput
  & {
    readonly targetSystemRecordId: string;
    readonly classification: 'UNMANAGED';
  },
): {
  readonly reviewCase?: EngineSyncBootstrapReviewCaseEffect;
  readonly outcome?: EngineSyncBootstrapOutcomeEffect;
} {
  const { reviewer, reason } = normalizeEngineSyncBootstrapReview(input);
  const reviewedDate = input.now ?? new Date();
  if (!Number.isFinite(reviewedDate.getTime())) {
    throw new Error('Bootstrap classification requires a valid time');
  }
  const reviewedAt = reviewedDate.toISOString();
  const identity = {
    systemId: input.targetSystemId,
    externalId: input.targetSystemRecordId,
  };
  const key = bootstrapProposalRecordKey(identity);
  const outcome = input.proposals.find((proposal) =>
    bootstrapProposalRecordKey(proposal.identity) === key
  );
  const reviewCase = input.reviewCases.find((candidate) =>
    bootstrapProposalRecordKey(candidate.identity) === key
  );
  if (outcome === undefined || reviewCase === undefined) {
    throw new Error(
      `Target-only record ${input.targetSystemRecordId} is not a current ` +
        'bootstrap review case',
    );
  }
  if (outcome.outcome !== 'UNMANAGED') {
    throw new Error(
      'Bootstrap target-only classification requires an UNMANAGED proposal',
    );
  }
  assertEngineSyncBootstrapReviewCaseCurrent({ proposal: outcome, reviewCase });
  const previousDecision = reviewCase.operatorDecision;
  if (
    previousDecision !== undefined &&
    reviewCase.state === 'RESOLVED' &&
    previousDecision.decision === 'CLASSIFY_TARGET_ONLY' &&
    previousDecision.approvalValid &&
    previousDecision.targetPollingRunId === input.targetPollingRunId &&
    reviewCase.proposal.approvedClassification === input.classification
  ) {
    return {};
  }
  const reviewProposal = structuredClone(
    reviewCase.proposal,
  ) as Record<string, unknown>;
  reviewProposal.approvedClassification = input.classification;
  reviewProposal.reviewer = reviewer;
  reviewProposal.reason = reason;
  reviewProposal.reviewedAt = reviewedAt;
  const outcomeProposal = structuredClone(
    outcome.proposal,
  ) as Record<string, unknown>;
  outcomeProposal.approvedClassification = input.classification;
  return {
    reviewCase: {
      identity,
      state: 'RESOLVED',
      decision: 'CLASSIFY_TARGET_ONLY',
      reason,
      reviewer,
      reviewedAt,
      reviewedDate,
      sourcePollingRunId: input.sourcePollingRunId,
      targetPollingRunId: input.targetPollingRunId,
      approvalValid: true,
      proposal: reviewProposal,
    },
    outcome: { identity, proposal: outcomeProposal },
  };
}

export interface EngineSyncBootstrapPreviousReview {
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly proposal: Readonly<Record<string, unknown>>;
  readonly decision: SyncBootstrapReviewDecision | null;
  readonly decisionReason: string | null;
  readonly reviewer: string | null;
  readonly decidedAt: string | null;
  readonly sourcePollingRunId: string | null;
  readonly targetPollingRunId: string | null;
  readonly approvalValid: boolean;
}

export interface EngineSyncBootstrapReviewHandoffPlan {
  readonly outcomeProposal: Record<string, unknown>;
  readonly reviewCase: {
    readonly state: 'OPEN' | 'RESOLVED';
    readonly requiredForActivation: boolean;
    readonly proposal: Record<string, unknown>;
    readonly decision: SyncBootstrapReviewDecision | null;
    readonly decisionReason: string | null;
    readonly reviewer: string | null;
    readonly decidedAt: string | null;
    readonly sourcePollingRunId: string | null;
    readonly targetPollingRunId: string | null;
    readonly approvalValid: boolean;
  } | undefined;
}

export function planEngineSyncBootstrapReviewHandoff(input: {
  readonly previous: EngineSyncBootstrapPreviousReview | undefined;
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly proposal: Readonly<Record<string, unknown>>;
  readonly outcome: SyncBootstrapOutcome;
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
}): EngineSyncBootstrapReviewHandoffPlan {
  const outcomeProposal = structuredClone(
    input.proposal,
  ) as Record<string, unknown>;
  const requiredForActivation =
    input.outcome === 'PENDING_MANUAL_REVIEW' ||
    input.outcome === 'UNMANAGED';
  const previous = input.previous;
  if (previous === undefined) {
    return {
      outcomeProposal,
      reviewCase: requiredForActivation ? {
        state: 'OPEN',
        requiredForActivation: true,
        proposal: structuredClone(input.proposal) as Record<string, unknown>,
        decision: null,
        decisionReason: null,
        reviewer: null,
        decidedAt: null,
        sourcePollingRunId: null,
        targetPollingRunId: null,
        approvalValid: false,
      } : undefined,
    };
  }
  const previousHistory = previous.proposal.decisionHistory;
  if (previousHistory !== undefined && !Array.isArray(previousHistory)) {
    throw new SyncPersistenceCommandError(
      'CORRUPT_STATE',
      'Bootstrap review case decision history must be an array',
    );
  }
  const history = previousHistory === undefined
    ? []
    : structuredClone(previousHistory);
  if (previous.approvalValid && previous.decision === null) {
    throw new SyncPersistenceCommandError(
      'CORRUPT_STATE',
      'Bootstrap review case approval is missing its decision',
    );
  }
  const sourceMatches =
    input.outcome === 'UNMANAGED' ||
    previous.sourcePollingRunId === input.sourcePollingRunId;
  const valid =
    previous.approvalValid &&
    sourceMatches &&
    previous.targetPollingRunId === input.targetPollingRunId &&
    engineBootstrapReviewEvidenceMatches(
      previous.evidence as Record<string, unknown>,
      input.evidence as Record<string, unknown>,
      previous.proposal as Record<string, unknown>,
      input.proposal as Record<string, unknown>,
    );
  if (!valid) {
    if (previous.approvalValid && previous.decision !== null) {
      history.push({
        decision: previous.decision,
        reason: previous.decisionReason,
        reviewer: previous.reviewer,
        decidedAt: previous.decidedAt,
        sourcePollingRunId: previous.sourcePollingRunId,
        targetPollingRunId: previous.targetPollingRunId,
      });
    }
    const proposal = structuredClone(
      input.proposal,
    ) as Record<string, unknown>;
    for (const field of [
      'approvedSourceSystemRecordId',
      'approvedTargetSystemRecordId',
      'rejectedSourceSystemRecordId',
      'rejectedTargetSystemRecordId',
      'approvedClassification',
    ] as const) {
      if (previous.proposal[field] !== undefined) {
        proposal[field] = structuredClone(previous.proposal[field]);
      }
    }
    if (history.length > 0) proposal.decisionHistory = history;
    return {
      outcomeProposal,
      reviewCase: requiredForActivation ? {
        state: 'OPEN',
        requiredForActivation: true,
        proposal,
        decision: previous.decision,
        decisionReason: previous.decisionReason,
        reviewer: previous.reviewer,
        decidedAt: previous.decidedAt,
        sourcePollingRunId: previous.sourcePollingRunId,
        targetPollingRunId: previous.targetPollingRunId,
        approvalValid: false,
      } : undefined,
    };
  }
  const reviewProposal = structuredClone(
    input.proposal,
  ) as Record<string, unknown>;
  for (const field of BOOTSTRAP_REVIEW_FIELDS) {
    if (previous.proposal[field] !== undefined) {
      reviewProposal[field] = structuredClone(previous.proposal[field]);
    }
  }
  if (
    previous.decision === 'APPROVE_MAPPING' &&
    typeof previous.proposal.approvedSourceSystemRecordId === 'string' &&
    typeof previous.proposal.approvedTargetSystemRecordId === 'string'
  ) {
    outcomeProposal.approvedMapping = {
      sourceSystemRecordId:
        previous.proposal.approvedSourceSystemRecordId,
      targetSystemRecordId:
        previous.proposal.approvedTargetSystemRecordId,
      mappingKey: 'System Record ID',
    };
  } else if (previous.decision === 'CLASSIFY_TARGET_ONLY') {
    outcomeProposal.approvedClassification = 'UNMANAGED';
  } else if (previous.decision === 'ACCEPT_PROPOSAL') {
    outcomeProposal.accepted = true;
  }
  return {
    outcomeProposal,
    reviewCase: {
      state: 'RESOLVED',
      requiredForActivation,
      proposal: reviewProposal,
      decision: previous.decision,
      decisionReason: previous.decisionReason,
      reviewer: previous.reviewer,
      decidedAt: previous.decidedAt,
      sourcePollingRunId: previous.sourcePollingRunId,
      targetPollingRunId: previous.targetPollingRunId,
      approvalValid: true,
    },
  };
}

export function evaluateEngineSyncBootstrapActivation(input:
  & EngineSyncBootstrapReviewAttribution
  & EngineSyncBootstrapSnapshotEvidence
  & {
    readonly inspection: SyncPersistenceBootstrapInspection;
    readonly maximumSnapshotAgeMs: number;
    readonly now?: Date;
    readonly latestBootstrapRunId: string | undefined;
    readonly pollingCompletedAt: readonly (string | Date | null)[];
  },
): {
  readonly reviewer: string;
  readonly reason: string;
  readonly now: Date;
} {
  assertEngineSyncBootstrapPhase(
    input.inspection,
    ['AWAITING_REVIEW', 'AWAITING_ACTIVATION'],
    'activated',
  );
  assertEngineSyncBootstrapEvidence(input.inspection, input);
  if (input.inspection.reviewCounts.open !== 0) {
    throw new SyncPersistenceCommandError(
      'UNRESOLVED_REVIEW',
      `Sync Bootstrap run ${input.inspection.bootstrapRunId} has ` +
        `${input.inspection.reviewCounts.open} unresolved review cases`,
    );
  }
  return evaluateEngineSyncBootstrapActivationFreshness({
    bootstrapRunId: input.inspection.bootstrapRunId,
    reviewer: input.reviewer,
    reason: input.reason,
    maximumSnapshotAgeMs: input.maximumSnapshotAgeMs,
    now: input.now,
    latestBootstrapRunId: input.latestBootstrapRunId,
    pollingCompletedAt: input.pollingCompletedAt,
  });
}

export interface EngineSyncBootstrapActivationReviewCase {
  readonly state: string;
  readonly snapshotStatus: string;
  readonly decision: string | null;
  readonly approvalValid: boolean;
  readonly sourcePollingRunId: string | null;
  readonly targetPollingRunId: string | null;
}

export function assertEngineSyncBootstrapActivationReviewState(input: {
  readonly bootstrapRunId: string;
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
  readonly cases: readonly EngineSyncBootstrapActivationReviewCase[];
}): void {
  for (const reviewCase of input.cases) {
    if (
      reviewCase.snapshotStatus !== 'CURRENT' ||
      reviewCase.sourcePollingRunId !== input.sourcePollingRunId ||
      reviewCase.targetPollingRunId !== input.targetPollingRunId
    ) {
      throw new SyncPersistenceCommandError(
        'STALE_EVIDENCE',
        `Sync Bootstrap run ${input.bootstrapRunId} has review evidence ` +
          'for a stale snapshot',
      );
    }
    if (
      reviewCase.state !== 'RESOLVED' ||
      reviewCase.decision === null ||
      !reviewCase.approvalValid
    ) {
      throw new SyncPersistenceCommandError(
        'UNRESOLVED_REVIEW',
        `Sync Bootstrap run ${input.bootstrapRunId} has unresolved review ` +
          'approval evidence',
      );
    }
  }
}

export function evaluateEngineSyncBootstrapActivationFreshness(input:
  & EngineSyncBootstrapReviewAttribution
  & {
    readonly bootstrapRunId: string;
    readonly maximumSnapshotAgeMs: number;
    readonly now?: Date;
    readonly latestBootstrapRunId: string | undefined;
    readonly pollingCompletedAt: readonly (string | Date | null)[];
  },
): {
  readonly reviewer: string;
  readonly reason: string;
  readonly now: Date;
} {
  const review = normalizeEngineSyncBootstrapReview(input);
  const now = input.now ?? new Date();
  if (
    !Number.isFinite(input.maximumSnapshotAgeMs) ||
    input.maximumSnapshotAgeMs < 0 ||
    !Number.isFinite(now.getTime())
  ) {
    throw new Error(
      'Bootstrap activation requires a reviewer, reason, valid time, ' +
        'and non-negative maximum age',
    );
  }
  if (input.latestBootstrapRunId !== input.bootstrapRunId) {
    throw new SyncPersistenceCommandError(
      'STALE_EVIDENCE',
      'Bootstrap activation run is not the current run',
    );
  }
  if (
    input.pollingCompletedAt.length !== 2 ||
    input.pollingCompletedAt.some((completedAt) =>
      completedAt === null ||
      now.getTime() - new Date(completedAt).getTime() >
        input.maximumSnapshotAgeMs
    )
  ) {
    throw new SyncPersistenceCommandError(
      'OVER_AGE_EVIDENCE',
      'Bootstrap activation exceeds the snapshot maximum age',
    );
  }
  return { ...review, now };
}

export function engineSyncBootstrapActivationFailureMessage(
  error: unknown,
): string | undefined {
  if (error instanceof SyncPersistenceCommandError) {
    if (
      error.code === 'STALE_REVISION' ||
      error.code === 'INVALID_PHASE' ||
      error.code === 'STALE_EVIDENCE' ||
      error.code === 'OVER_AGE_EVIDENCE' ||
      error.code === 'UNRESOLVED_REVIEW'
    ) {
      return undefined;
    }
  }
  return error instanceof Error ? error.message : String(error);
}

export interface EngineSyncBootstrapActivationCompletion
  extends EngineSyncBootstrapReviewAttribution {
  readonly bootstrapRunId: string;
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
  readonly maximumSnapshotAgeMs: number;
  readonly activatedAt: Date;
}

export interface EngineSyncBootstrapActivationOutcome {
  readonly systemId: string;
  readonly externalId: string;
  readonly outcome: SyncBootstrapOutcome;
  readonly proposal: Readonly<Record<string, unknown>>;
}

export interface EngineSyncBootstrapActivationSnapshotRecord {
  readonly externalId: string;
  readonly payload?: Record<string, unknown>;
  readonly transferProjection: Record<string, unknown>;
}

export function planEngineSyncBootstrapActivation(input: {
  readonly sourceSystemId: string;
  readonly targetSystemId: string;
  readonly entityId: string;
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
  readonly sourceRecordCount: number;
  readonly targetRecordCount: number;
  readonly outcomes: readonly EngineSyncBootstrapActivationOutcome[];
  readonly sourceRecords: readonly EngineSyncBootstrapActivationSnapshotRecord[];
  readonly targetRecords: readonly EngineSyncBootstrapActivationSnapshotRecord[];
}): SyncBootstrapActivationPlan {
  const sourceRecords = new Map(input.sourceRecords.map((record) => [
    record.externalId,
    record,
  ]));
  const targetRecords = new Map(input.targetRecords.map((record) => [
    record.externalId,
    record,
  ]));
  const records = input.outcomes.flatMap((outcome) => {
    if (outcome.systemId !== input.sourceSystemId) return [];
    const approvedMapping =
      typeof outcome.proposal.approvedMapping === 'object' &&
      outcome.proposal.approvedMapping !== null &&
      !Array.isArray(outcome.proposal.approvedMapping)
        ? outcome.proposal.approvedMapping as Readonly<Record<string, unknown>>
        : undefined;
    const targetSystemRecordId =
      typeof approvedMapping?.targetSystemRecordId === 'string'
        ? approvedMapping.targetSystemRecordId
        : typeof outcome.proposal.approvedTargetSystemRecordId === 'string'
          ? outcome.proposal.approvedTargetSystemRecordId
          : typeof outcome.proposal.targetSystemRecordId === 'string'
            ? outcome.proposal.targetSystemRecordId
            : undefined;
    const activationRequired =
      outcome.outcome === 'PLANNED_CREATE' ||
      outcome.outcome === 'AUTO_MATCH' ||
      targetSystemRecordId !== undefined;
    if (!activationRequired) return [];
    if (
      outcome.outcome === 'AUTO_MATCH' &&
      targetSystemRecordId === undefined
    ) {
      throw new Error(
        `Approved Source System Record ${outcome.externalId} is missing ` +
          'its Target System Record evidence',
      );
    }
    const sourceRecord = sourceRecords.get(outcome.externalId);
    if (sourceRecord?.payload === undefined) {
      throw new Error(
        `Approved Source System Record ${outcome.externalId} was not found ` +
          'in the Canonical Entity snapshot',
      );
    }
    const targetRecord = targetSystemRecordId === undefined
      ? undefined
      : targetRecords.get(targetSystemRecordId);
    if (
      targetSystemRecordId !== undefined &&
      targetRecord === undefined
    ) {
      throw new Error(
        `Approved Target System Record ${targetSystemRecordId} was not found ` +
          'in the Canonical Entity snapshot',
      );
    }
    return [{
      sourceSystemRecordId: sourceRecord.externalId,
      sourcePayload: sourceRecord.payload,
      desiredProjection: sourceRecord.transferProjection,
      ...(targetRecord === undefined
        ? {}
        : {
            targetSystemRecordId: targetRecord.externalId,
            deliveredProjection: targetRecord.transferProjection,
          }),
      sourcePollingRunId: input.sourcePollingRunId,
      targetPollingRunId: input.targetPollingRunId,
    }];
  });
  const outcomeRecordIds = new Set(input.outcomes
    .filter(({ systemId }) => systemId === input.sourceSystemId)
    .map(({ externalId }) => externalId));
  if (
    sourceRecords.size !== input.sourceRecordCount ||
    outcomeRecordIds.size !== input.sourceRecordCount ||
    [...sourceRecords.keys()].some((externalId) =>
      !outcomeRecordIds.has(externalId)
    )
  ) {
    throw new Error('Bootstrap activation lacks complete Source evidence');
  }
  if (targetRecords.size !== input.targetRecordCount) {
    throw new Error('Bootstrap activation lacks complete Target evidence');
  }
  return {
    sourceSystemId: input.sourceSystemId,
    targetSystemId: input.targetSystemId,
    entityId: input.entityId,
    records,
  };
}

type EngineSyncBootstrapActivationMethod<Result> = Result | Promise<Result>;

export interface EngineSyncBootstrapActivationEffects<Result> {
  activationPlan(): EngineSyncBootstrapActivationMethod<
    SyncBootstrapActivationPlan
  >;
  applyMapping(
    mapping: NonNullable<
      Awaited<ReturnType<SyncBootstrapActivationContribution['contribute']>>[
        'mappingEffects'
      ]
    >[number],
  ): EngineSyncBootstrapActivationMethod<void>;
  applyDesiredProjection(
    desired: NonNullable<
      Awaited<ReturnType<SyncBootstrapActivationContribution['contribute']>>[
        'desiredProjectionEffects'
      ]
    >[number],
  ): EngineSyncBootstrapActivationMethod<void>;
  recordActivation(
    input: RecordSyncBootstrapActivationInput,
  ): EngineSyncBootstrapActivationMethod<void>;
  completeLifecycle(
    input: EngineSyncBootstrapActivationCompletion,
  ): EngineSyncBootstrapActivationMethod<void>;
  restoreSchedule(
    input: EngineSyncBootstrapActivationCompletion,
  ): EngineSyncBootstrapActivationMethod<void>;
  result(): EngineSyncBootstrapActivationMethod<Result>;
}

export async function executeEngineSyncBootstrapActivation<Result>(
  input: EngineSyncBootstrapActivationCompletion & {
    readonly contribution: SyncBootstrapActivationContribution;
  },
  effects: EngineSyncBootstrapActivationEffects<Result>,
): Promise<Result> {
  const plan = await effects.activationPlan();
  let activation: Awaited<
    ReturnType<SyncBootstrapActivationContribution['contribute']>
  >;
  try {
    activation = await input.contribution.contribute(plan, {
      bootstrapRunId: input.bootstrapRunId,
      sourcePollingRunId: input.sourcePollingRunId,
      targetPollingRunId: input.targetPollingRunId,
    });
  } catch (error) {
    throw new SyncPersistenceCommandError(
      'CONTRIBUTION_FAILED',
      `Bootstrap activation contribution failed for ` +
        input.contribution.processName,
      { cause: error },
    );
  }
  validateActionDependencies(activation.actions);
  for (const mapping of activation.mappingEffects ?? []) {
    await effects.applyMapping(mapping);
  }
  for (const desired of activation.desiredProjectionEffects ?? []) {
    await effects.applyDesiredProjection(desired);
  }
  await effects.recordActivation({
    transactionId: input.bootstrapRunId,
    sourceSystem: activation.sourceSystem,
    eventType: activation.eventType,
    sourceId: activation.sourceId,
    payload: activation.payload,
    actions: activation.actions,
  });
  await effects.completeLifecycle(input);
  await effects.restoreSchedule(input);
  return effects.result();
}

export function planEngineSyncBootstrapProposalAcceptance(input:
  & Omit<
    BootstrapProposalAcceptanceContext,
    'reviewer' | 'reason' | 'acceptedAt'
  >
  & EngineSyncBootstrapReviewAttribution
  & { readonly now?: Date }
): {
  readonly plan: BootstrapProposalAcceptancePlan;
  readonly reviewer: string;
  readonly reason: string;
  readonly acceptedAt: string;
  readonly acceptedDate: Date;
} {
  const attribution = normalizeEngineSyncBootstrapReview(input);
  const proposalsByIdentity = new Map(
    input.proposals.map((proposal) => [
      bootstrapProposalRecordKey(proposal.identity),
      proposal,
    ]),
  );
  for (const reviewCase of input.reviewCases) {
    const proposal = proposalsByIdentity.get(
      bootstrapProposalRecordKey(reviewCase.identity),
    );
    if (proposal !== undefined) {
      assertEngineSyncBootstrapReviewCaseCurrent({ proposal, reviewCase });
    }
  }
  const acceptedDate = input.now ?? new Date();
  const acceptedAt = acceptedDate.toISOString();
  return {
    plan: planBootstrapProposalAcceptance({
      ...input,
      ...attribution,
      acceptedAt,
    }),
    ...attribution,
    acceptedAt,
    acceptedDate,
  };
}

export function assertEngineSyncOccurrenceTransition(input: {
  readonly syncRunId: string;
  readonly currentPhase: string;
  readonly requestedPhase: SetSyncProcessPhaseCommand['phase'];
  readonly pollingComplete: boolean;
  readonly reconciliationComplete: boolean;
}): void {
  const allowedPreviousPhases: Readonly<Record<
    SetSyncProcessPhaseCommand['phase'],
    readonly string[]
  >> = {
    POLLING: ['PENDING_POLL', 'POLLING'],
    RECONCILING: ['POLLING', 'RECONCILING'],
    ACTIONS_READY: ['RECONCILING', 'ACTIONS_READY'],
  };
  if (!allowedPreviousPhases[input.requestedPhase].includes(
    input.currentPhase,
  )) {
    throw new SyncPersistenceCommandError(
      'INVALID_PHASE',
      `Sync Run ${input.syncRunId} cannot advance from ` +
        `${input.currentPhase} to ${input.requestedPhase}`,
    );
  }
  if (input.requestedPhase === 'RECONCILING' && !input.pollingComplete) {
    throw new SyncPersistenceCommandError(
      'INVALID_PHASE',
      `Sync Run ${input.syncRunId} cannot reconcile before a Poll Run ` +
        'completes',
    );
  }
  if (
    input.requestedPhase === 'ACTIONS_READY' &&
    !input.reconciliationComplete
  ) {
    throw new SyncPersistenceCommandError(
      'INVALID_PHASE',
      `Sync Run ${input.syncRunId} requires a completed Reconciliation ` +
        'Run before Actions are ready',
    );
  }
}

export interface EngineSyncReconciliationHandoffRun {
  readonly phase: string;
  readonly lease_owner: string | null;
  readonly lease_expires_at: string | null;
  readonly completed_at: string | null;
}

export interface EngineSyncReconciliationHandoffPollingRun {
  readonly id: string;
  readonly status: string;
  readonly record_count: number;
  readonly sync_run_id: string | null;
  readonly system_id: string;
  readonly entity_id: string;
}

export interface EngineSyncReconciliationHandoffSnapshot {
  readonly run: EngineSyncReconciliationHandoffRun | undefined;
  readonly currentPollingRunId: string | undefined;
  readonly polling: EngineSyncReconciliationHandoffPollingRun | undefined;
  readonly pollingEvidence: readonly EnginePollingEvidenceRecord[];
}

export type EngineSyncReconciliationHandoffStep =
  | {
      readonly kind: 'ADVANCE';
      readonly input: Omit<SetSyncProcessPhaseCommand, 'kind'>;
    }
  | {
      readonly kind: 'BEGIN_RECONCILIATION';
      readonly input: Omit<CompleteSyncClaimCommand, 'kind' |
        'result'>;
    }
  | {
      readonly kind: 'COMPLETE_RECONCILIATION';
      readonly reconciliationRunId: string;
      readonly result: CompleteSyncClaimCommand['result'];
    }
  | {
      readonly kind: 'VERIFY_RECONCILIATION';
      readonly reconciliationRunId: string;
      readonly result: CompleteSyncClaimCommand['result'];
    }
  | {
      readonly kind: 'VERIFY_POLLING_REVISION';
      readonly pollingRunId: string;
      readonly expectedRevision: string;
    };

export interface EngineSyncReconciliationHandoffEffects<Result> {
  advanceSyncProcess(
    input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
  ): Result;
  beginReconciliation(
    input: Extract<
      EngineSyncReconciliationHandoffStep,
      { readonly kind: 'BEGIN_RECONCILIATION' }
    >['input'],
  ): void;
  completeReconciliation(input: {
    readonly reconciliationRunId: string;
    readonly result: CompleteSyncClaimCommand['result'];
  }): void;
  reconciliationEvidence(
    reconciliationRunId: string,
  ): ReconciliationContributionEvidence;
  pollingEvidenceRevision(pollingRunId: string): string;
}

type EngineSyncReconciliationHandoffDispatcherEffects<Result> = {
  advanceSyncProcess(
    input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
  ): Result | Promise<Result>;
  beginReconciliation(
    input: Extract<
      EngineSyncReconciliationHandoffStep,
      { readonly kind: 'BEGIN_RECONCILIATION' }
    >['input'],
  ): void | Promise<void>;
  completeReconciliation(input: {
    readonly reconciliationRunId: string;
    readonly result: CompleteSyncClaimCommand['result'];
  }): void | Promise<void>;
  reconciliationEvidence(
    reconciliationRunId: string,
  ):
    | ReconciliationContributionEvidence
    | Promise<ReconciliationContributionEvidence>;
  pollingEvidenceRevision(pollingRunId: string): string | Promise<string>;
};

export function planEngineSyncReconciliationHandoff(
  input: Omit<CompleteSyncClaimCommand, 'kind'>,
  snapshot: EngineSyncReconciliationHandoffSnapshot,
): readonly EngineSyncReconciliationHandoffStep[] {
  assertEngineSyncRunLease({
    syncRunId: input.syncRunId,
    phase: snapshot.run?.phase,
    leaseOwner: snapshot.run?.lease_owner,
    leaseExpiresAt: snapshot.run?.lease_expires_at,
    completedAt: snapshot.run?.completed_at,
    expectedLeaseOwner: input.leaseOwner,
    ...(input.leaseFenceAt === undefined
      ? {}
      : { leaseFenceAt: input.leaseFenceAt }),
  });
  assertEngineSyncOccurrenceTransition({
    syncRunId: input.syncRunId,
    currentPhase: snapshot.run!.phase,
    requestedPhase: 'RECONCILING',
    pollingComplete: true,
    reconciliationComplete: false,
  });
  if (
    snapshot.currentPollingRunId !== input.pollingRunId ||
    snapshot.polling === undefined ||
    snapshot.polling.id !== input.pollingRunId ||
    snapshot.polling.sync_run_id !== input.syncRunId ||
    snapshot.polling.system_id !== input.sourceSystemId ||
    snapshot.polling.entity_id !== input.entityId ||
    snapshot.polling.status !== 'SUCCESS'
  ) {
    throw new SyncPersistenceCommandError(
      'INVALID_PHASE',
      `Reconciliation requires current complete source snapshot ` +
        input.pollingRunId,
    );
  }
  assertEnginePersistedPollingEvidence({
    pollingRunId: input.pollingRunId,
    systemId: input.sourceSystemId,
    entityId: input.entityId,
    syncRunId: input.syncRunId,
    recordCount: snapshot.polling.record_count,
    persisted: snapshot.pollingEvidence,
  });
  const pollingRevision =
    engineSyncReconciliationPollingEvidenceRevision(snapshot);
  return [
    {
      kind: 'ADVANCE',
      input: {
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        ...(input.leaseFenceAt === undefined
          ? {}
          : { leaseFenceAt: input.leaseFenceAt }),
        phase: 'RECONCILING',
        pollingRunId: input.pollingRunId,
      },
    },
    {
      kind: 'BEGIN_RECONCILIATION',
      input: {
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        ...(input.leaseFenceAt === undefined
          ? {}
          : { leaseFenceAt: input.leaseFenceAt }),
        pollingRunId: input.pollingRunId,
        reconciliationRunId: input.reconciliationRunId,
        sourceSystemId: input.sourceSystemId,
        targetSystemId: input.targetSystemId,
        entityId: input.entityId,
      },
    },
    {
      kind: 'COMPLETE_RECONCILIATION',
      reconciliationRunId: input.reconciliationRunId,
      result: input.result,
    },
    {
      kind: 'VERIFY_RECONCILIATION',
      reconciliationRunId: input.reconciliationRunId,
      result: input.result,
    },
    {
      kind: 'VERIFY_POLLING_REVISION',
      pollingRunId: input.pollingRunId,
      expectedRevision: pollingRevision,
    },
    {
      kind: 'ADVANCE',
      input: {
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        ...(input.leaseFenceAt === undefined
          ? {}
          : { leaseFenceAt: input.leaseFenceAt }),
        phase: 'ACTIONS_READY',
        pollingRunId: input.pollingRunId,
        reconciliationRunId: input.reconciliationRunId,
      },
    },
  ];
}

export function executeEngineSyncReconciliationHandoff<Result>(
  steps: readonly EngineSyncReconciliationHandoffStep[],
  effects: EngineSyncReconciliationHandoffEffects<Result>,
): Result {
  let result: Result | undefined;
  for (const step of steps) {
    const effect = dispatchEngineSyncReconciliationHandoffStep(
      step,
      effects,
    );
    if (effect instanceof Promise) {
      throw new SyncPersistenceCommandError(
        'CONTRIBUTION_FAILED',
        'Synchronous Sync reconciliation handoff returned asynchronous work',
      );
    }
    if (step.kind === 'ADVANCE') {
      result = effect as Result;
    }
  }
  if (result === undefined) {
    throw new SyncPersistenceCommandError(
      'CONTRIBUTION_FAILED',
      'Sync reconciliation handoff did not publish a Sync Run result',
    );
  }
  return result;
}

export async function executeAsyncEngineSyncReconciliationHandoff<Result>(
  steps: readonly EngineSyncReconciliationHandoffStep[],
  effects: {
    advanceSyncProcess(
      input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
    ): Promise<Result>;
    beginReconciliation(
      input: Extract<
        EngineSyncReconciliationHandoffStep,
        { readonly kind: 'BEGIN_RECONCILIATION' }
      >['input'],
    ): Promise<void>;
    completeReconciliation(input: {
      readonly reconciliationRunId: string;
      readonly result: CompleteSyncClaimCommand['result'];
    }): Promise<void>;
    reconciliationEvidence(
      reconciliationRunId: string,
    ): Promise<ReconciliationContributionEvidence>;
    pollingEvidenceRevision(pollingRunId: string): Promise<string>;
  },
): Promise<Result> {
  let result: Result | undefined;
  for (const step of steps) {
    const effect = await dispatchEngineSyncReconciliationHandoffStep(
      step,
      effects,
    );
    if (step.kind === 'ADVANCE') {
      result = effect as Result;
    }
  }
  if (result === undefined) {
    throw new SyncPersistenceCommandError(
      'CONTRIBUTION_FAILED',
      'Sync reconciliation handoff did not publish a Sync Run result',
    );
  }
  return result;
}

function dispatchEngineSyncReconciliationHandoffStep<Result>(
  step: EngineSyncReconciliationHandoffStep,
  effects: EngineSyncReconciliationHandoffDispatcherEffects<Result>,
): Result | void | Promise<Result | void> {
  switch (step.kind) {
    case 'ADVANCE':
      return effects.advanceSyncProcess(step.input);
    case 'BEGIN_RECONCILIATION':
      return effects.beginReconciliation(step.input);
    case 'COMPLETE_RECONCILIATION':
      return effects.completeReconciliation({
        reconciliationRunId: step.reconciliationRunId,
        result: step.result,
      });
    case 'VERIFY_RECONCILIATION': {
      const evidence = effects.reconciliationEvidence(
        step.reconciliationRunId,
      );
      return evidence instanceof Promise
        ? evidence.then((resolved) =>
            assertEngineSyncReconciliationHandoffEvidence({
              result: step.result,
              evidence: resolved,
            }))
        : assertEngineSyncReconciliationHandoffEvidence({
            result: step.result,
            evidence,
          });
    }
    case 'VERIFY_POLLING_REVISION': {
      const revision = effects.pollingEvidenceRevision(step.pollingRunId);
      return revision instanceof Promise
        ? revision.then((resolved) =>
            assertEngineSyncReconciliationPollingRevision({
              pollingRunId: step.pollingRunId,
              expectedRevision: step.expectedRevision,
              actualRevision: resolved,
            }))
        : assertEngineSyncReconciliationPollingRevision({
            pollingRunId: step.pollingRunId,
            expectedRevision: step.expectedRevision,
            actualRevision: revision,
          });
    }
  }
}

export function assertEngineSyncReconciliationHandoffEvidence(input: {
  readonly result: CompleteSyncClaimCommand['result'];
  readonly evidence: ReconciliationContributionEvidence;
}): void {
  if (
    input.evidence.state !== input.result.status ||
    input.evidence.matchedCount !== input.result.matchedCount ||
    input.evidence.unmappedCount !== input.result.unmappedCount ||
    input.evidence.pendingManualReviewCount !==
      input.result.pendingManualReviewCount ||
    input.evidence.policySatisfied !== input.result.policySatisfied
  ) {
    throw new SyncPersistenceCommandError(
      'CONTRIBUTION_FAILED',
      'Sync reconciliation handoff did not retain its complete result',
    );
  }
}

export function engineSyncReconciliationPollingEvidenceRevision(input: Pick<
  EngineSyncReconciliationHandoffSnapshot,
  'polling' | 'pollingEvidence'
>): string {
  return stableJson({
    polling: input.polling,
    evidence: [...input.pollingEvidence]
      .sort((left, right) => left.id.localeCompare(right.id)),
  });
}

export function assertEngineSyncReconciliationPollingRevision(input: {
  readonly pollingRunId: string;
  readonly expectedRevision: string;
  readonly actualRevision: string;
}): void {
  if (input.actualRevision !== input.expectedRevision) {
    throw new SyncPersistenceCommandError(
      'STALE_EVIDENCE',
      `Poll Run ${input.pollingRunId} evidence changed during reconciliation`,
    );
  }
}

export function planEngineSyncReconciliationHandoffFailure(input: {
  readonly command: Omit<CompleteSyncClaimCommand, 'kind'>;
  readonly snapshot: EngineSyncReconciliationHandoffSnapshot;
  readonly error: unknown;
}): {
  readonly message: string;
  readonly pollingRunId: string | undefined;
} | undefined {
  try {
    assertEngineSyncRunLease({
      syncRunId: input.command.syncRunId,
      phase: input.snapshot.run?.phase,
      leaseOwner: input.snapshot.run?.lease_owner,
      leaseExpiresAt: input.snapshot.run?.lease_expires_at,
      completedAt: input.snapshot.run?.completed_at,
      expectedLeaseOwner: input.command.leaseOwner,
      ...(input.command.leaseFenceAt === undefined
        ? {}
        : { leaseFenceAt: input.command.leaseFenceAt }),
    });
    assertEngineSyncOccurrenceTransition({
      syncRunId: input.command.syncRunId,
      currentPhase: input.snapshot.run!.phase,
      requestedPhase: 'RECONCILING',
      pollingComplete: true,
      reconciliationComplete: false,
    });
  } catch {
    return undefined;
  }
  if (input.snapshot.polling === undefined) return undefined;
  return {
    message: input.error instanceof Error
      ? input.error.message
      : String(input.error),
    pollingRunId:
      input.error instanceof SyncPersistenceCommandError &&
      input.error.code === 'CORRUPT_STATE' &&
      input.snapshot.polling.id === input.command.pollingRunId
        ? input.command.pollingRunId
        : undefined,
  };
}

export interface EnginePollingEvidenceRecord {
  readonly id: string;
  readonly system_id: string;
  readonly entity_id: string;
  readonly external_id: string;
  readonly sync_run_id: string;
  readonly polling_run_id: string;
}

export function assertEnginePollingEvidence(input: {
  readonly pollingRunId: string;
  readonly systemId: string;
  readonly entityId: string;
  readonly syncRunId: string;
  readonly records: readonly PollingRecord[];
  readonly persisted: readonly EnginePollingEvidenceRecord[];
}): void {
  const expected = new Map(
    input.records.map((record) => [record.id, record.externalId]),
  );
  const complete = input.persisted.length === expected.size &&
    input.persisted.every((record) =>
      record.polling_run_id === input.pollingRunId &&
      record.system_id === input.systemId &&
      record.entity_id === input.entityId &&
      record.sync_run_id === input.syncRunId &&
      expected.get(record.id) === record.external_id);
  if (!complete) {
    throw new SyncPersistenceCommandError(
      'CORRUPT_STATE',
      `Poll Run ${input.pollingRunId} lacks complete snapshot evidence`,
    );
  }
}

export function assertEnginePersistedPollingEvidence(input: {
  readonly pollingRunId: string;
  readonly systemId: string;
  readonly entityId: string;
  readonly syncRunId: string;
  readonly recordCount: number;
  readonly persisted: readonly EnginePollingEvidenceRecord[];
}): void {
  const recordIds = new Set<string>();
  const externalIds = new Set<string>();
  const complete = input.persisted.length === input.recordCount &&
    input.persisted.every((record) => {
      const unique = !recordIds.has(record.id) &&
        !externalIds.has(record.external_id);
      recordIds.add(record.id);
      externalIds.add(record.external_id);
      return unique &&
        record.polling_run_id === input.pollingRunId &&
        record.system_id === input.systemId &&
        record.entity_id === input.entityId &&
        record.sync_run_id === input.syncRunId;
    });
  if (!complete) {
    throw new SyncPersistenceCommandError(
      'CORRUPT_STATE',
      `Poll Run ${input.pollingRunId} lacks complete snapshot evidence`,
    );
  }
}

type EnginePollingPersistenceMethod<Result> =
  Result | Promise<Result>;

export interface EnginePollingPersistenceEffects {
  getCompletedPollingRun(
    systemId: string,
    entityId: string,
    syncRunId: string,
  ): EnginePollingPersistenceMethod<
    { pollingRunId: string; recordCount: number } | undefined
  >;
  listPollingEvidence(
    pollingRunId: string,
  ): EnginePollingPersistenceMethod<
    readonly EnginePollingEvidenceRecord[]
  >;
  ensurePollingEntities(
    system: AcquirePollingInput['system'],
    entity: AcquirePollingInput['entity'],
  ): EnginePollingPersistenceMethod<void>;
  beginPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): EnginePollingPersistenceMethod<void>;
  completePollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
    syncRunId: string,
    records: readonly PollingRecord[],
    options?: { preserveMappings?: boolean },
  ): EnginePollingPersistenceMethod<string>;
  failPollingRun(
    pollingRunId: string,
    message: string,
  ): EnginePollingPersistenceMethod<void>;
  pollingResult(
    kind: SyncPersistencePollingResult['kind'],
    pollingRunId: string,
  ): EnginePollingPersistenceMethod<SyncPersistencePollingResult>;
}

export async function acquireEnginePolling(
  input: AcquirePollingInput,
  effects: EnginePollingPersistenceEffects,
): Promise<SyncPersistencePollingResult> {
  let pollingRunIdToFail: string | undefined;
  try {
    const completed = await effects.getCompletedPollingRun(
      input.system.id,
      input.entity.id,
      input.syncRunId,
    );
    if (completed !== undefined) {
      pollingRunIdToFail = completed.pollingRunId;
      const persisted = await effects.listPollingEvidence(
        completed.pollingRunId,
      );
      assertEnginePersistedPollingEvidence({
        pollingRunId: completed.pollingRunId,
        systemId: input.system.id,
        entityId: input.entity.id,
        syncRunId: input.syncRunId,
        recordCount: completed.recordCount,
        persisted,
      });
      const result = await effects.pollingResult(
        'COMPLETE_POLLING',
        completed.pollingRunId,
      );
      if (
        result.occurrenceId !== completed.pollingRunId ||
        result.state !== 'SUCCESS' ||
        result.recordCount !== completed.recordCount
      ) {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Poll Run ${completed.pollingRunId} did not retain ` +
            'complete evidence',
        );
      }
      pollingRunIdToFail = undefined;
      return result;
    }

    await effects.ensurePollingEntities(input.system, input.entity);
    await effects.beginPollingRun(
      input.pollingRunId,
      input.system.id,
      input.entity.id,
    );
    pollingRunIdToFail = input.pollingRunId;
    const records = await input.loadRecords();
    assertEnginePollingRecords(input, records);
    const pollingRunId = await effects.completePollingRun(
      input.pollingRunId,
      input.system.id,
      input.entity.id,
      input.syncRunId,
      records,
      input.preserveMappings === undefined
        ? undefined
        : { preserveMappings: input.preserveMappings },
    );
    const result = await effects.pollingResult(
      'COMPLETE_POLLING',
      pollingRunId,
    );
    if (pollingRunId !== input.pollingRunId) {
      await effects.failPollingRun(
        input.pollingRunId,
        `${input.failureName}: Sync Run ${input.syncRunId} already ` +
          `published Poll Run ${pollingRunId}`,
      );
      return result;
    }
    if (
      result.occurrenceId !== input.pollingRunId ||
      result.state !== 'SUCCESS' ||
      result.recordCount !== records.length
    ) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Poll Run ${input.pollingRunId} did not publish complete evidence`,
      );
    }
    pollingRunIdToFail = undefined;
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failure = `${input.failureName}: ${message}`;
    if (pollingRunIdToFail !== undefined) {
      try {
        await effects.failPollingRun(pollingRunIdToFail, failure);
      } catch (loggingError) {
        const loggingMessage = loggingError instanceof Error
          ? loggingError.message
          : String(loggingError);
        throw new Error(
          `${failure}; polling failure logging failed: ${loggingMessage}`,
          { cause: loggingError },
        );
      }
    }
    throw new Error(failure, { cause: error });
  }
}

function assertEnginePollingRecords(
  input: AcquirePollingInput,
  records: readonly PollingRecord[],
): void {
  if (records.length === 0 && input.allowEmptySnapshot !== true) {
    throw new Error(input.emptySnapshotMessage);
  }
  const externalIds = new Set<string>();
  const recordIds = new Set<string>();
  for (const record of records) {
    if (externalIds.has(record.externalId)) {
      throw new Error(`Duplicate source external ID: ${record.externalId}`);
    }
    if (recordIds.has(record.id)) {
      throw new Error(`Duplicate Sync Log evidence ID: ${record.id}`);
    }
    externalIds.add(record.externalId);
    recordIds.add(record.id);
  }
}

export function assertEngineSyncProcessContributionEvidence(input: {
  readonly outcome: SyncPersistenceContributionOutcome;
  readonly effect: NonNullable<
    SyncPersistenceContributionOutcome['effects']
  >['recordSyncProcess'];
  readonly evidence: SyncProcessContributionEvidence;
  readonly payload: Record<string, unknown>;
}): void {
  if (input.effect === undefined) return;
  const invariant = input.outcome.invariant as Record<string, unknown>;
  if (
    input.evidence.transactionId !== input.effect.transactionId ||
    typeof input.payload.processName !== 'string' ||
    input.evidence.processName !== input.payload.processName ||
    input.evidence.state !== input.outcome.state ||
    input.evidence.syncRunId !== input.payload.syncRunId ||
    input.evidence.recordCount !== input.payload.recordCount ||
    input.evidence.reviewCount !== input.payload.reviewCount ||
    input.evidence.recordCount !== invariant.recordCount ||
    input.evidence.reviewCount !== invariant.reviewCount
  ) {
    throw new SyncPersistenceCommandError(
      'CONTRIBUTION_FAILED',
      'Sync contribution failed to persist its process effect',
    );
  }
}

export function assertEngineReconciliationContributionEvidence(input: {
  readonly outcome: SyncPersistenceContributionOutcome;
  readonly effect: NonNullable<
    SyncPersistenceContributionOutcome['effects']
  >['completeReconciliation'] & {};
  readonly evidence: ReconciliationContributionEvidence;
}): void {
  const invariant = input.outcome.invariant as Record<string, unknown>;
  if (
    input.evidence.reconciliationRunId !==
      input.effect.reconciliationRunId ||
    input.evidence.state !== input.outcome.state ||
    input.evidence.matchedCount !== input.effect.result.matchedCount ||
    input.evidence.unmappedCount !== input.effect.result.unmappedCount ||
    input.evidence.pendingManualReviewCount !==
      input.effect.result.pendingManualReviewCount ||
    input.evidence.policySatisfied !== input.effect.result.policySatisfied ||
    input.evidence.matchedCount !== invariant.matchedCount ||
    input.evidence.unmappedCount !== invariant.unmappedCount ||
    input.evidence.pendingManualReviewCount !==
      invariant.pendingManualReviewCount ||
    input.evidence.policySatisfied !== invariant.policySatisfied
  ) {
    throw new SyncPersistenceCommandError(
      'CONTRIBUTION_FAILED',
      'Sync contribution failed to persist its reconciliation effect',
    );
  }
}

const BOOTSTRAP_REVIEW_FIELDS = [
  'approvedSourceSystemRecordId',
  'approvedTargetSystemRecordId',
  'rejectedSourceSystemRecordId',
  'rejectedTargetSystemRecordId',
  'approvedClassification',
  'approvedMapping',
  'reviewer',
  'reason',
  'reviewedAt',
  'pairingDecisions',
  'decisionHistory',
  'acceptedProposal',
  'accepted',
] as const;

export function engineBootstrapReviewEvidenceMatches(
  previousEvidence: Record<string, unknown>,
  evidence: Record<string, unknown>,
  previousProposal: Record<string, unknown>,
  proposal: Record<string, unknown>,
): boolean {
  return stableJson(previousEvidence) === stableJson(evidence) &&
    stableJson(withoutReviewFields(previousProposal)) ===
      stableJson(withoutReviewFields(proposal));
}

function withoutReviewFields(
  proposal: Record<string, unknown>,
): Record<string, unknown> {
  const base = { ...proposal };
  for (const field of BOOTSTRAP_REVIEW_FIELDS) {
    delete base[field];
  }
  return base;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  if (typeof value !== 'object' || value === null) {
    return JSON.stringify(value) ?? 'undefined';
  }
  return `{${
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) =>
        `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(',')
  }}`;
}


const SYNC_SCHEDULE_POLICY_METHODS = [
  'inspectSyncSchedule',
  'enableSyncSchedule',
  'disableSyncSchedule',
  'updateSyncScheduleRecurrence',
  'requestManualSyncRun',
] as const;

const SYNC_BOOTSTRAP_LIFECYCLE_METHODS = [
  'inspectBootstrap',
  'beginBootstrap',
  'executeBootstrapOperatorCommand',
  'completeBootstrap',
  'failBootstrap',
] as const;

const SYNC_OCCURRENCE_LIFECYCLE_METHODS = [
  'acquirePolling',
  'applyReconciliationContribution',
  'applyProcessContribution',
  'applyFinalizationContribution',
  'observeDesire',
  'completeTriggerProcessing',
] as const;

const SYNC_EVIDENCE_POLICY_METHODS = [
  'getSyncProcessContributionEvidence',
  'getReconciliationContributionEvidence',
] as const;

const ENGINE_SYNC_LIFECYCLE_METHODS = [
  ...SYNC_SCHEDULE_POLICY_METHODS,
  ...SYNC_BOOTSTRAP_LIFECYCLE_METHODS,
  ...SYNC_OCCURRENCE_LIFECYCLE_METHODS,
  ...SYNC_EVIDENCE_POLICY_METHODS,
] as const satisfies readonly (keyof SyncPersistenceModule)[];

type EngineSyncLifecycleMethod =
  typeof ENGINE_SYNC_LIFECYCLE_METHODS[number];

const ENGINE_SYNC_LIFECYCLE_READ_METHODS = [
  'inspectSyncSchedule',
  'inspectBootstrap',
  'getSyncProcessContributionEvidence',
  'getReconciliationContributionEvidence',
] as const satisfies readonly EngineSyncLifecycleMethod[];

type EngineSyncLifecycleReadMethod =
  typeof ENGINE_SYNC_LIFECYCLE_READ_METHODS[number];

type EngineSyncLifecycleWriteMethod =
  Exclude<EngineSyncLifecycleMethod, EngineSyncLifecycleReadMethod>;

type EngineSyncLifecyclePersistenceMode = 'sync' | 'async';

type EngineSyncLifecyclePersistenceModule<
  Mode extends EngineSyncLifecyclePersistenceMode,
> = Mode extends 'async'
  ? AsyncPersistenceModule<SyncPersistenceModule>
  : SyncPersistenceModule;

type EngineSyncLifecyclePersistenceOperation<
  Module extends object,
  Method extends keyof Module,
> = {
  readonly kind: Method;
  readonly parameters: Module[Method] extends (...parameters: infer Parameters)
    => unknown
    ? Parameters
    : never;
};

type EngineSyncLifecyclePersistenceOperations<
  Module extends object,
  Method extends keyof Module,
> = {
  [Operation in Method]:
    EngineSyncLifecyclePersistenceOperation<Module, Operation>;
}[Method];

type EngineSyncLifecyclePersistenceResult<
  Module extends object,
  Operation extends EngineSyncLifecyclePersistenceOperations<
    Module,
    Extract<keyof Module, keyof Module>
  >,
> = Operation['kind'] extends keyof Module
  ? Module[Operation['kind']] extends (
    ...parameters: never[]
  ) => infer Result
    ? Result
    : never
  : never;

export type EngineSyncSchedulePolicy =
  Pick<
    SyncPersistenceModule,
    typeof SYNC_SCHEDULE_POLICY_METHODS[number]
  >;

export type EngineSyncBootstrapLifecycle =
  Pick<
    SyncPersistenceModule,
    typeof SYNC_BOOTSTRAP_LIFECYCLE_METHODS[number]
  >;

export type EngineSyncOccurrenceLifecycle =
  Pick<
    SyncPersistenceModule,
    typeof SYNC_OCCURRENCE_LIFECYCLE_METHODS[number]
  >;

export type EngineSyncEvidencePolicy =
  Pick<
    SyncPersistenceModule,
    typeof SYNC_EVIDENCE_POLICY_METHODS[number]
  >;

export type SyncEngineSyncLifecycle =
  EngineSyncSchedulePolicy
  & EngineSyncBootstrapLifecycle
  & EngineSyncOccurrenceLifecycle
  & EngineSyncEvidencePolicy;

export type AsyncEngineSyncLifecycle =
  AsyncPersistenceModule<SyncEngineSyncLifecycle>;

export interface EngineSyncLifecyclePersistenceEffects<
  Mode extends EngineSyncLifecyclePersistenceMode,
> {
  read<
    Operation extends EngineSyncLifecyclePersistenceReadOperation<Mode>
  >(
    operation: Operation,
  ): EngineSyncLifecyclePersistenceResult<
    EngineSyncLifecyclePersistenceModule<Mode>,
    Operation
  >;
  write<
    Operation extends EngineSyncLifecyclePersistenceWriteOperation<Mode>
  >(
    operation: Operation,
  ): EngineSyncLifecyclePersistenceResult<
    EngineSyncLifecyclePersistenceModule<Mode>,
    Operation
  >;
}

export type SyncEngineSyncLifecyclePersistenceEffects =
  EngineSyncLifecyclePersistenceEffects<'sync'>;

export type AsyncEngineSyncLifecyclePersistenceEffects =
  EngineSyncLifecyclePersistenceEffects<'async'>;

type EngineSyncLifecyclePersistenceReadOperation<
  Mode extends EngineSyncLifecyclePersistenceMode,
> =
  EngineSyncLifecyclePersistenceOperations<
    EngineSyncLifecyclePersistenceModule<Mode>,
    EngineSyncLifecycleReadMethod
  >;

type EngineSyncLifecyclePersistenceWriteOperation<
  Mode extends EngineSyncLifecyclePersistenceMode,
> =
  EngineSyncLifecyclePersistenceOperations<
    EngineSyncLifecyclePersistenceModule<Mode>,
    EngineSyncLifecycleWriteMethod
  >;

export type SyncEngineSyncLifecyclePersistenceReadOperation =
  EngineSyncLifecyclePersistenceReadOperation<'sync'>;

export type SyncEngineSyncLifecyclePersistenceWriteOperation =
  EngineSyncLifecyclePersistenceWriteOperation<'sync'>;

export type AsyncEngineSyncLifecyclePersistenceReadOperation =
  EngineSyncLifecyclePersistenceReadOperation<'async'>;

export type AsyncEngineSyncLifecyclePersistenceWriteOperation =
  EngineSyncLifecyclePersistenceWriteOperation<'async'>;

export type SyncEngineSyncLifecycleEffectsAdapter =
  | SyncEngineSyncLifecyclePersistenceEffects
  | {
      readonly effects:
        | SyncEngineSyncLifecyclePersistenceEffects
        | (() => SyncEngineSyncLifecyclePersistenceEffects);
    };

export type AsyncEngineSyncLifecycleEffectsAdapter =
  | AsyncEngineSyncLifecyclePersistenceEffects
  | {
      readonly effects:
        | AsyncEngineSyncLifecyclePersistenceEffects
        | (() => AsyncEngineSyncLifecyclePersistenceEffects);
    };

type SyncEngineSyncLifecycleRegistrationAdapter =
  SyncEngineSyncLifecycleEffectsAdapter;

type AsyncEngineSyncLifecycleRegistrationAdapter =
  AsyncEngineSyncLifecycleEffectsAdapter;

const ENGINE_SYNC_LIFECYCLE_REGISTRATION = Symbol.for(
  '@niceandjunky/bridgekit/engine-sync-lifecycle-registration',
);

type EngineSyncLifecycleRegistration =
  | {
      readonly kind: 'sync';
      readonly adapter: SyncEngineSyncLifecycleRegistrationAdapter;
    }
  | {
      readonly kind: 'async';
      readonly adapter: AsyncEngineSyncLifecycleRegistrationAdapter;
    };

type EngineSyncLifecycleRegisteredHost = {
  [key: symbol]: EngineSyncLifecycleRegistration | undefined;
};

export function registerSyncEngineSyncLifecycle(
  host: object,
  adapter: SyncEngineSyncLifecycleRegistrationAdapter,
): void {
  registerEngineSyncLifecycle(host, { kind: 'sync', adapter });
}

export function registerAsyncEngineSyncLifecycle(
  host: object,
  adapter: AsyncEngineSyncLifecycleRegistrationAdapter,
): void {
  registerEngineSyncLifecycle(host, { kind: 'async', adapter });
}

export function getSyncEngineSyncLifecycle(
  host: AppPersistence,
): SyncEngineSyncLifecycle {
  const registration = getEngineSyncLifecycleRegistration(host);
  if (registration?.kind !== 'sync') {
    throw new Error('Synchronous Engine Sync lifecycle is not registered');
  }
  return createSyncEngineSyncLifecycle(registration.adapter);
}

export function getAsyncEngineSyncLifecycle(
  host: AsyncAppPersistence | AsyncAppPersistenceTransaction,
): AsyncEngineSyncLifecycle {
  const registration = getEngineSyncLifecycleRegistration(host);
  if (registration?.kind !== 'async') {
    throw new Error('Asynchronous Engine Sync lifecycle is not registered');
  }
  return createAsyncEngineSyncLifecycle(registration.adapter);
}

export function createSyncEngineSyncLifecycle(
  adapter: SyncEngineSyncLifecycleRegistrationAdapter,
): SyncEngineSyncLifecycle {
  return createEngineSyncLifecycleFacade(
    resolveEngineSyncLifecycleEffects(adapter),
  );
}

export function createAsyncEngineSyncLifecycle(
  adapter: AsyncEngineSyncLifecycleRegistrationAdapter,
): AsyncEngineSyncLifecycle {
  return createEngineSyncLifecycleFacade(
    resolveEngineSyncLifecycleEffects(adapter),
  );
}

export function createSyncEngineSyncLifecyclePersistenceEffects(
  module: SyncPersistenceModule,
): SyncEngineSyncLifecyclePersistenceEffects {
  return createEngineSyncLifecyclePersistenceEffects(module);
}

export function createAsyncEngineSyncLifecyclePersistenceEffects(
  module: AsyncPersistenceModule<SyncPersistenceModule>,
): AsyncEngineSyncLifecyclePersistenceEffects {
  return createEngineSyncLifecyclePersistenceEffects(module);
}

function createEngineSyncLifecyclePersistenceEffects(
  module: SyncPersistenceModule,
): SyncEngineSyncLifecyclePersistenceEffects;
function createEngineSyncLifecyclePersistenceEffects(
  module: AsyncPersistenceModule<SyncPersistenceModule>,
): AsyncEngineSyncLifecyclePersistenceEffects;
function createEngineSyncLifecyclePersistenceEffects(
  module:
    | SyncPersistenceModule
    | AsyncPersistenceModule<SyncPersistenceModule>,
):
  | SyncEngineSyncLifecyclePersistenceEffects
  | AsyncEngineSyncLifecyclePersistenceEffects {
  return {
    read: (operation) => dispatchEngineSyncLifecycleOperation(module, operation),
    write: (operation) =>
      dispatchEngineSyncLifecycleOperation(module, operation),
  } as SyncEngineSyncLifecyclePersistenceEffects
    & AsyncEngineSyncLifecyclePersistenceEffects;
}

function createEngineSyncLifecycleFacade(
  effects: SyncEngineSyncLifecyclePersistenceEffects,
): SyncEngineSyncLifecycle;
function createEngineSyncLifecycleFacade(
  effects: AsyncEngineSyncLifecyclePersistenceEffects,
): AsyncEngineSyncLifecycle;
function createEngineSyncLifecycleFacade(
  effects:
    | SyncEngineSyncLifecyclePersistenceEffects
    | AsyncEngineSyncLifecyclePersistenceEffects,
): SyncEngineSyncLifecycle | AsyncEngineSyncLifecycle {
  return Object.fromEntries(
    ENGINE_SYNC_LIFECYCLE_METHODS.map((method) => [
      method,
      (...parameters: never[]) => dispatchEngineSyncLifecycleEffect(
        effects,
        method,
        parameters,
      ),
    ]),
  ) as AsyncEngineSyncLifecycle;
}

function dispatchEngineSyncLifecycleEffect<
  Effects extends
    | SyncEngineSyncLifecyclePersistenceEffects
    | AsyncEngineSyncLifecyclePersistenceEffects,
>(
  effects: Effects,
  kind: EngineSyncLifecycleMethod,
  parameters: never[],
): unknown {
  const operation = { kind, parameters };
  if (ENGINE_SYNC_LIFECYCLE_READ_METHODS.includes(
    kind as EngineSyncLifecycleReadMethod,
  )) {
    return effects.read(
      operation as SyncEngineSyncLifecyclePersistenceReadOperation &
        AsyncEngineSyncLifecyclePersistenceReadOperation,
    );
  }
  return effects.write(
    operation as SyncEngineSyncLifecyclePersistenceWriteOperation &
      AsyncEngineSyncLifecyclePersistenceWriteOperation,
  );
}

function dispatchEngineSyncLifecycleOperation<
  Module extends
    | SyncPersistenceModule
    | AsyncPersistenceModule<SyncPersistenceModule>,
  Operation extends
    | SyncEngineSyncLifecyclePersistenceReadOperation
    | SyncEngineSyncLifecyclePersistenceWriteOperation
    | AsyncEngineSyncLifecyclePersistenceReadOperation
    | AsyncEngineSyncLifecyclePersistenceWriteOperation,
>(
  module: Module,
  operation: Operation,
): EngineSyncLifecyclePersistenceResult<
  Module,
  Operation
> {
  const method = module[operation.kind];
  return Reflect.apply(
    method,
    module,
    operation.parameters,
  ) as EngineSyncLifecyclePersistenceResult<Module, Operation>;
}

function resolveEngineSyncLifecycleEffects<Effects extends object>(
  adapter: Effects | { readonly effects: Effects | (() => Effects) },
): Effects {
  if ('effects' in adapter) {
    return typeof adapter.effects === 'function'
      ? adapter.effects()
      : adapter.effects;
  }
  return adapter;
}

function registerEngineSyncLifecycle(
  host: object,
  registration: EngineSyncLifecycleRegistration,
): void {
  Object.defineProperty(host, ENGINE_SYNC_LIFECYCLE_REGISTRATION, {
    configurable: true,
    value: registration,
  });
}

function getEngineSyncLifecycleRegistration(
  host: object,
): EngineSyncLifecycleRegistration | undefined {
  return (host as EngineSyncLifecycleRegisteredHost)[
    ENGINE_SYNC_LIFECYCLE_REGISTRATION
  ];
}

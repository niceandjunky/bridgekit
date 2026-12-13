// SPDX-License-Identifier: Apache-2.0

import {
  SyncPersistenceCommandError,
  type SyncBootstrapOutcome,
  type SyncBootstrapPairing,
  type SyncBootstrapProposalAcceptanceCounts,
  type SyncBootstrapReviewDecision,
} from '../contracts/sync-persistence.js';
import type {
  SyncClaimProcessResult,
  SyncRecurrence,
  SyncRunClaim,
  SyncScheduleAdvancementOptions,
  SyncScheduleAdvancementOutcome,
  SyncScheduleDefinition,
  SyncScheduleRegistration,
} from '../contracts/sync-schedule.js';

interface ZonedDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

export type { SyncRecurrence } from '../contracts/sync-schedule.js';

export interface SyncScheduleAdvancementRun {
  id: string;
  phase: SyncRunClaim['phase'];
  scheduledOccurrenceAt: string;
  triggerId: string;
}

export type SyncScheduleAdvancementResult<Result> = Result | Promise<Result>;

export interface SyncScheduleAdvancementAdapter {
  register(
    definition: SyncScheduleDefinition,
    now: Date,
  ): SyncScheduleAdvancementResult<unknown>;
  loadSchedule(
    processName: string,
  ): SyncScheduleAdvancementResult<SyncScheduleRegistration>;
  isBootstrapRequired(
    processName: string,
  ): SyncScheduleAdvancementResult<boolean>;
  loadActiveRun(
    runId: string,
    processName: string,
  ): SyncScheduleAdvancementResult<SyncScheduleAdvancementRun>;
  resumeActiveRun(
    runId: string,
    owner: string,
    now: Date,
    leaseExpiresAt: string,
    processName: string,
  ): SyncScheduleAdvancementResult<SyncRunClaim | undefined>;
  claimDue(
    processName: string,
    owner: string,
    now: Date,
    leaseDurationMs: number,
  ): SyncScheduleAdvancementResult<SyncRunClaim | undefined>;
  advanceToPolling(
    runId: string,
    owner: string,
    now: Date,
  ): SyncScheduleAdvancementResult<SyncRunClaim>;
  renewLease(
    runId: string,
    owner: string,
    now: Date,
    leaseDurationMs: number,
  ): SyncScheduleAdvancementResult<void>;
  completeClaim(
    runId: string,
    owner: string,
    processing: SyncClaimProcessResult,
    now: Date,
  ): SyncScheduleAdvancementResult<void>;
  releaseForRetry(
    runId: string,
    owner: string,
    error: unknown,
    now: Date,
  ): SyncScheduleAdvancementResult<boolean>;
}

export interface SyncScheduleClaimRun {
  phase: SyncRunClaim['phase'];
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
}

export interface SyncScheduleClaimAdapter {
  loadSchedule(
    processName: string,
  ): SyncScheduleAdvancementResult<SyncScheduleRegistration | undefined>;
  isBootstrapRequired(
    processName: string,
  ): SyncScheduleAdvancementResult<boolean>;
  loadRun(
    runId: string,
    processName: string,
  ): SyncScheduleAdvancementResult<SyncScheduleClaimRun>;
  loadClaim(
    runId: string,
  ): SyncScheduleAdvancementResult<SyncRunClaim>;
  claimExpiredRun(
    runId: string,
    owner: string,
    now: Date,
    leaseExpiresAt: string,
    processName: string,
  ): SyncScheduleAdvancementResult<boolean>;
  loadRunForOccurrence(
    processName: string,
    scheduledOccurrenceAt: string,
  ): SyncScheduleAdvancementResult<{
    id: string;
    completedAt: string | null;
  } | undefined>;
  createClaimedOccurrence(
    schedule: SyncScheduleRegistration,
    occurrence: {
      occurrenceAt: string;
      owner: string;
      leaseExpiresAt: string;
      nextDueAt: string;
    },
  ): SyncScheduleAdvancementResult<SyncRunClaim>;
  preserveOccurrence(
    processName: string,
    nextDueAt: string,
  ): SyncScheduleAdvancementResult<void>;
  attachOccurrence(
    processName: string,
    runId: string,
  ): SyncScheduleAdvancementResult<void>;
}

export interface SyncScheduleClaimOptions {
  processName: string;
  owner: string;
  now: Date;
  leaseDurationMs: number;
}

export type EngineSyncScheduleAdmission =
  | 'ADMITTED'
  | 'SCHEDULE_NOT_REGISTERED'
  | 'BOOTSTRAP_REQUIRED'
  | 'SCHEDULE_DISABLED'
  | 'ACTIVE_RUN'
  | 'OCCURRENCE_EXISTS';

type EngineSyncScheduleTransitionMethod<Result> = Result | Promise<Result>;

export interface EngineSyncScheduleAdmissionTransitionEffects<Result> {
  admit(): EngineSyncScheduleTransitionMethod<Result>;
  reject(
    admission: Exclude<EngineSyncScheduleAdmission, 'ADMITTED'>,
  ): EngineSyncScheduleTransitionMethod<Result>;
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

export function executeEngineSyncScheduleAdmissionTransition<Result>(
  input: Parameters<typeof evaluateEngineSyncScheduleAdmission>[0],
  effects: EngineSyncScheduleAdmissionTransitionEffects<Result>,
): EngineSyncScheduleTransitionMethod<Result> {
  const admission = evaluateEngineSyncScheduleAdmission(input);
  return admission === 'ADMITTED'
    ? effects.admit()
    : effects.reject(admission);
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

export interface EngineSyncOccurrenceRecoveryTransitionEffects<Result> {
  create(
    occurrence: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'CREATE' }
    >['occurrence'],
  ): EngineSyncScheduleTransitionMethod<Result>;
  preserve(
    schedule: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'PRESERVE' }
    >['schedule'],
  ): EngineSyncScheduleTransitionMethod<void>;
  attach(
    attachment: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['attachment'],
  ): EngineSyncScheduleTransitionMethod<void>;
  resume(
    lease: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['lease'],
  ): EngineSyncScheduleTransitionMethod<Result>;
}

export function executeEngineSyncOccurrenceRecoveryTransition<Result>(
  input: Parameters<typeof planEngineSyncOccurrenceRecovery>[0],
  effects: EngineSyncOccurrenceRecoveryTransitionEffects<Result>,
): EngineSyncScheduleTransitionMethod<Result | undefined> {
  const plan = planEngineSyncOccurrenceRecovery(input);
  if (plan.kind === 'CREATE') {
    return effects.create(plan.occurrence);
  }
  if (plan.kind === 'PRESERVE') {
    const preserved = effects.preserve(plan.schedule);
    return isSyncSchedulePromise(preserved)
      ? preserved.then(() => undefined)
      : undefined;
  }
  const attached = effects.attach(plan.attachment);
  return isSyncSchedulePromise(attached)
    ? attached.then(() => effects.resume(plan.lease))
    : effects.resume(plan.lease);
}

export function claimSyncSchedule(
  adapter: SyncScheduleClaimAdapter,
  options: SyncScheduleClaimOptions,
): SyncScheduleAdvancementResult<SyncRunClaim | undefined> {
  const leaseExpiresAt = new Date(
    options.now.getTime() + options.leaseDurationMs,
  ).toISOString();
  return flatMapSyncScheduleResult(
    adapter.loadSchedule(options.processName),
    (schedule) => {
      if (schedule === undefined) {
        return undefined;
      }
      return flatMapSyncScheduleResult(
        adapter.isBootstrapRequired(options.processName),
        (bootstrapRequired) =>
          executeEngineSyncScheduleAdmissionTransition({
            scheduleRegistered: true,
            bootstrapRequired,
            enabled: schedule.enabled,
          }, {
            reject: () => undefined,
            admit: () => {
              if (schedule.activeRunId !== undefined) {
                return resumeSyncScheduleClaim(
                  adapter,
                  schedule.activeRunId,
                  options.owner,
                  options.now,
                  leaseExpiresAt,
                  schedule.processName,
                );
              }
              if (schedule.nextDueAt > options.now.toISOString()) {
                return undefined;
              }

              const occurrenceAt = latestOccurrenceAtOrBefore(
                schedule.recurrence,
                schedule.timeZone,
                options.now,
              );
              const nextDueAt = nextOccurrence(
                schedule.recurrence,
                schedule.timeZone,
                occurrenceAt,
              ).toISOString();
              return flatMapSyncScheduleResult(
                adapter.loadRunForOccurrence(
                  schedule.processName,
                  occurrenceAt.toISOString(),
                ),
                (existing) =>
                  executeEngineSyncOccurrenceRecoveryTransition({
                    existingRunId: existing?.id,
                    completedAt: existing?.completedAt,
                    processName: schedule.processName,
                    occurrenceAt: occurrenceAt.toISOString(),
                    owner: options.owner,
                    now: options.now,
                    leaseExpiresAt,
                    nextDueAt,
                  }, {
                    create: (occurrence) =>
                      adapter.createClaimedOccurrence(
                        schedule,
                        occurrence,
                      ),
                    preserve: (state) =>
                      adapter.preserveOccurrence(
                        state.processName,
                        state.nextDueAt,
                      ),
                    attach: (attachment) =>
                      adapter.attachOccurrence(
                        attachment.processName,
                        attachment.runId,
                      ),
                    resume: (lease) =>
                      resumeSyncScheduleClaim(
                        adapter,
                        lease.runId,
                        lease.owner,
                        lease.now,
                        lease.expiresAt,
                        lease.processName,
                      ),
                  }),
              );
            },
          }),
      );
    },
  );
}

export function resumeSyncScheduleClaim(
  adapter: SyncScheduleClaimAdapter,
  runId: string,
  owner: string,
  now: Date,
  leaseExpiresAt: string,
  processName: string,
): SyncScheduleAdvancementResult<SyncRunClaim | undefined> {
  return flatMapSyncScheduleResult(
    adapter.loadRun(runId, processName),
    (run) => {
    if (run.phase === 'ACTIONS_READY') {
      return undefined;
    }
    if (
      run.leaseExpiresAt !== null
      && run.leaseExpiresAt > now.toISOString()
    ) {
      return run.leaseOwner === owner
        ? adapter.loadClaim(runId)
        : undefined;
    }
    return flatMapSyncScheduleResult(
      adapter.claimExpiredRun(
        runId,
        owner,
        now,
        leaseExpiresAt,
        processName,
      ),
      (claimed) => claimed ? adapter.loadClaim(runId) : undefined,
    );
    },
  );
}

export type {
  SyncScheduleAdvancementOptions,
  SyncScheduleAdvancementOutcome,
};

export interface BootstrapProposalRecord {
  identity: BootstrapProposalRecordIdentity;
  outcome: SyncBootstrapOutcome;
  reason: string;
  candidateRecordIds: string[];
  evidence: Readonly<Record<string, unknown>>;
  proposal: Readonly<Record<string, unknown>>;
}

export interface BootstrapProposalRecordIdentity {
  systemId: string;
  externalId: string;
}

export interface BootstrapReviewDecisionEvidence {
  decision: SyncBootstrapReviewDecision;
  reason: string | null;
  reviewer: string | null;
  decidedAt: string | null;
  sourcePollingRunId: string | null;
  targetPollingRunId: string | null;
  approvalValid: boolean;
}

export interface BootstrapProposalReviewEvidence {
  identity: BootstrapProposalRecordIdentity;
  outcome: SyncBootstrapOutcome | null;
  reason: string;
  candidateRecordIds: string[];
  evidence: Readonly<Record<string, unknown>>;
  proposal: Readonly<Record<string, unknown>>;
  state: 'OPEN' | 'RESOLVED';
  operatorDecision: BootstrapReviewDecisionEvidence | undefined;
}

export type BootstrapProposalGroupKind =
  | 'AUTO_MATCH'
  | 'PLANNED_CREATE'
  | 'ONE_CANDIDATE_MAPPING'
  | 'UNMANAGED';

export interface BootstrapProposalAcceptanceEffect {
  record: BootstrapProposalRecord;
  reviewCaseAction: 'CREATE' | 'UPDATE';
  reviewCaseProposal: Record<string, unknown>;
  outcomeProposal: Record<string, unknown>;
  decision: SyncBootstrapReviewDecision;
  requiredForActivation: boolean;
}

export interface AcceptedBootstrapProposalGroup {
  kind: BootstrapProposalGroupKind;
  effects: BootstrapProposalAcceptanceEffect[];
  pairing: SyncBootstrapPairing | undefined;
}

export interface BootstrapProposalAcceptancePlan {
  acceptedGroups: AcceptedBootstrapProposalGroup[];
  acceptedCounts: SyncBootstrapProposalAcceptanceCounts;
  userDecidedSkipCount: number;
  ambiguousSkipCount: number;
}

export interface BootstrapProposalAcceptanceContext {
  proposals: BootstrapProposalRecord[];
  reviewCases: BootstrapProposalReviewEvidence[];
  sourceSystemId: string;
  targetSystemId: string;
  sourcePollingRunId: string;
  targetPollingRunId: string;
  reviewer: string;
  reason: string;
  acceptedAt: string;
}

function corrupt(message: string, cause?: unknown): never {
  throw new SyncPersistenceCommandError(
    'CORRUPT_STATE',
    message,
    cause === undefined ? undefined : { cause },
  );
}

function identityKey(identity: BootstrapProposalRecordIdentity): string {
  return JSON.stringify([identity.systemId, identity.externalId]);
}

export function bootstrapProposalRecordKey(
  identity: BootstrapProposalRecordIdentity,
): string {
  return identityKey(identity);
}

function compareIdentity(
  left: BootstrapProposalRecordIdentity,
  right: BootstrapProposalRecordIdentity,
  sourceSystemId: string,
): number {
  const leftRank = left.systemId === sourceSystemId ? 0 : 1;
  const rightRank = right.systemId === sourceSystemId ? 0 : 1;
  return leftRank - rightRank ||
    left.systemId.localeCompare(right.systemId) ||
    left.externalId.localeCompare(right.externalId);
}

function copyProposal(
  proposal: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return structuredClone(proposal);
}

export interface BootstrapPairingCandidate {
  reviewCaseSystemId: string;
  reviewCaseSystemRecordId: string;
  candidateSystemRecordId: string;
  sourceSystemId: string;
}

export function resolveBootstrapPairing({
  reviewCaseSystemId,
  reviewCaseSystemRecordId,
  candidateSystemRecordId,
  sourceSystemId,
}: BootstrapPairingCandidate): SyncBootstrapPairing {
  return reviewCaseSystemId === sourceSystemId
    ? {
        sourceSystemRecordId: reviewCaseSystemRecordId,
        targetSystemRecordId: candidateSystemRecordId,
      }
    : {
        sourceSystemRecordId: candidateSystemRecordId,
        targetSystemRecordId: reviewCaseSystemRecordId,
      };
}

function pairingForRecord(
  record: BootstrapProposalRecord | BootstrapProposalReviewEvidence,
  candidateId: string,
  sourceSystemId: string,
  targetSystemId: string,
): SyncBootstrapPairing {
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
  return corrupt(
    `Bootstrap proposal ${record.identity.systemId}:` +
      `${record.identity.externalId} has an unknown system`,
  );
}

function candidateIdentityForRecord(
  record: BootstrapProposalRecord | BootstrapProposalReviewEvidence,
  candidateId: string,
  sourceSystemId: string,
  targetSystemId: string,
): BootstrapProposalRecordIdentity {
  if (record.identity.systemId === sourceSystemId) {
    return { systemId: targetSystemId, externalId: candidateId };
  }
  if (record.identity.systemId === targetSystemId) {
    return { systemId: sourceSystemId, externalId: candidateId };
  }
  return corrupt(
    `Bootstrap proposal ${record.identity.systemId}:` +
      `${record.identity.externalId} has an unknown system`,
  );
}

function hasCurrentOperatorDecision(
  reviewCase: BootstrapProposalReviewEvidence,
  sourcePollingRunId: string,
  targetPollingRunId: string,
): boolean {
  const operatorDecision = reviewCase.operatorDecision;
  if (operatorDecision === undefined) return false;
  const sourceMatches =
    reviewCase.outcome === 'UNMANAGED' ||
    operatorDecision.sourcePollingRunId === sourcePollingRunId;
  if (
    reviewCase.state === 'RESOLVED' &&
    operatorDecision.approvalValid &&
    sourceMatches &&
    operatorDecision.targetPollingRunId === targetPollingRunId
  ) {
    return true;
  }
  const pairingDecisions = reviewCase.proposal.pairingDecisions;
  if (!Array.isArray(pairingDecisions)) return false;
  return pairingDecisions.some((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return false;
    }
    const decision = entry as Record<string, unknown>;
    return (
      decision.decision === operatorDecision.decision &&
      (
        reviewCase.outcome === 'UNMANAGED' ||
        decision.sourcePollingRunId === sourcePollingRunId
      ) &&
      decision.targetPollingRunId === targetPollingRunId
    );
  });
}

function assertProposalCandidateShape(
  record: BootstrapProposalRecord | BootstrapProposalReviewEvidence,
): void {
  const candidateCount = record.candidateRecordIds.length;
  const outcome = record.outcome;
  if (
    (outcome === 'AUTO_MATCH' || outcome === 'PENDING_MANUAL_REVIEW') &&
    candidateCount === 0
  ) {
    return corrupt(
      `Bootstrap mapping proposal ` +
        `${record.identity.systemId}:${record.identity.externalId} ` +
        'has no candidates',
    );
  }
  if (
    outcome !== 'AUTO_MATCH' &&
    outcome !== 'PENDING_MANUAL_REVIEW' &&
    outcome !== null &&
    candidateCount !== 0
  ) {
    return corrupt(
      `Bootstrap ${outcome} proposal ` +
        `${record.identity.systemId}:${record.identity.externalId} ` +
        'cannot have candidates',
    );
  }
}

function acceptedReviewProposal(
  input: BootstrapProposalAcceptanceContext,
  group: AcceptedBootstrapProposalGroup,
  record: BootstrapProposalRecord,
  reviewCase: BootstrapProposalReviewEvidence | undefined,
): Record<string, unknown> {
  const proposal = copyProposal(
    reviewCase?.proposal ?? record.proposal,
  );
  proposal.reviewer = input.reviewer;
  proposal.reason = input.reason;
  proposal.reviewedAt = input.acceptedAt;
  if (
    reviewCase?.operatorDecision !== undefined &&
    !reviewCase.operatorDecision.approvalValid
  ) {
    const history = Array.isArray(proposal.decisionHistory)
      ? proposal.decisionHistory
      : [];
    const previous = reviewCase.operatorDecision;
    const historical = {
      decision: previous.decision,
      reason: previous.reason,
      reviewer: previous.reviewer,
      decidedAt: previous.decidedAt,
      sourcePollingRunId: previous.sourcePollingRunId,
      targetPollingRunId: previous.targetPollingRunId,
    };
    const alreadyRecorded = history.some((entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      !Array.isArray(entry) &&
      Object.entries(historical).every(([key, value]) =>
        (entry as Record<string, unknown>)[key] === value
      )
    );
    if (!alreadyRecorded) {
      proposal.decisionHistory = [...history, historical];
    }
  }
  if (
    group.kind === 'AUTO_MATCH' ||
    group.kind === 'ONE_CANDIDATE_MAPPING'
  ) {
    if (group.pairing === undefined) {
      return corrupt('Accepted mapping proposal is missing its pairing');
    }
    proposal.approvedSourceSystemRecordId =
      group.pairing.sourceSystemRecordId;
    proposal.approvedTargetSystemRecordId =
      group.pairing.targetSystemRecordId;
    proposal.pairingDecisions = [{
      ...group.pairing,
      decision: 'APPROVE_MAPPING',
      reviewer: input.reviewer,
      reason: input.reason,
      sourcePollingRunId: input.sourcePollingRunId,
      targetPollingRunId: input.targetPollingRunId,
      reviewedAt: input.acceptedAt,
    }];
  } else if (group.kind === 'UNMANAGED') {
    proposal.approvedClassification = 'UNMANAGED';
  } else {
    proposal.acceptedProposal = true;
  }
  return proposal;
}

function acceptedOutcomeProposal(
  group: AcceptedBootstrapProposalGroup,
  record: BootstrapProposalRecord,
): Record<string, unknown> {
  const proposal = copyProposal(record.proposal);
  if (
    group.kind === 'AUTO_MATCH' ||
    group.kind === 'ONE_CANDIDATE_MAPPING'
  ) {
    if (group.pairing === undefined) {
      return corrupt('Accepted mapping proposal is missing its pairing');
    }
    proposal.approvedMapping = {
      ...group.pairing,
      mappingKey: 'System Record ID',
    };
  } else if (group.kind === 'UNMANAGED') {
    proposal.approvedClassification = 'UNMANAGED';
  } else {
    proposal.accepted = true;
  }
  return proposal;
}

function reviewDecisionForGroup(
  kind: BootstrapProposalGroupKind,
): SyncBootstrapReviewDecision {
  if (kind === 'UNMANAGED') return 'CLASSIFY_TARGET_ONLY';
  if (kind === 'PLANNED_CREATE') return 'ACCEPT_PROPOSAL';
  return 'APPROVE_MAPPING';
}

function acceptanceEffect(
  input: BootstrapProposalAcceptanceContext,
  group: AcceptedBootstrapProposalGroup,
  record: BootstrapProposalRecord,
  reviewCase: BootstrapProposalReviewEvidence | undefined,
): BootstrapProposalAcceptanceEffect {
  return {
    record,
    reviewCaseAction: reviewCase === undefined ? 'CREATE' : 'UPDATE',
    reviewCaseProposal: acceptedReviewProposal(
      input,
      group,
      record,
      reviewCase,
    ),
    outcomeProposal: acceptedOutcomeProposal(group, record),
    decision: reviewDecisionForGroup(group.kind),
    requiredForActivation:
      group.kind !== 'AUTO_MATCH' && group.kind !== 'PLANNED_CREATE',
  };
}

export function planBootstrapProposalAcceptance(
  input: BootstrapProposalAcceptanceContext,
): BootstrapProposalAcceptancePlan {
  const proposalsByIdentity = new Map(
    input.proposals.map((proposal) => [
      identityKey(proposal.identity),
      proposal,
    ]),
  );
  if (proposalsByIdentity.size !== input.proposals.length) {
    return corrupt('Bootstrap outcomes contain duplicate record identities');
  }
  const reviewCasesByIdentity = new Map<string, BootstrapProposalReviewEvidence>();
  for (const reviewCase of input.reviewCases) {
    const key = identityKey(reviewCase.identity);
    if (reviewCasesByIdentity.has(key)) {
      return corrupt(
        `Bootstrap review case for ${reviewCase.identity.systemId}:` +
          `${reviewCase.identity.externalId} is duplicated`,
      );
    }
    reviewCasesByIdentity.set(key, reviewCase);
  }

  const parents = new Map<string, BootstrapProposalRecordIdentity>();
  const ensure = (identity: BootstrapProposalRecordIdentity): void => {
    const key = identityKey(identity);
    if (!parents.has(key)) parents.set(key, identity);
  };
  const find = (identity: BootstrapProposalRecordIdentity): string => {
    const key = identityKey(identity);
    const parent = parents.get(key);
    if (parent === undefined) {
      return corrupt(`Unknown Bootstrap proposal node ${key}`);
    }
    const parentKey = identityKey(parent);
    if (parentKey === key) return key;
    const root = find(parent);
    parents.set(key, parents.get(root) ?? corrupt(
      `Unknown Bootstrap proposal root ${root}`,
    ));
    return root;
  };
  const union = (
    left: BootstrapProposalRecordIdentity,
    right: BootstrapProposalRecordIdentity,
  ): void => {
    ensure(left);
    ensure(right);
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot === rightRoot) return;
    const leftIdentity = parents.get(leftRoot);
    const rightIdentity = parents.get(rightRoot);
    if (leftIdentity === undefined || rightIdentity === undefined) {
      return corrupt('Unknown Bootstrap proposal union root');
    }
    const [earlier, later] = compareIdentity(
      leftIdentity,
      rightIdentity,
      input.sourceSystemId,
    ) <= 0
      ? [leftIdentity, rightIdentity]
      : [rightIdentity, leftIdentity];
    parents.set(identityKey(later), earlier);
  };
  const pairingsByRecord = new Map<string, SyncBootstrapPairing[]>();

  for (const record of input.proposals) {
    const key = identityKey(record.identity);
    ensure(record.identity);
    assertProposalCandidateShape(record);
    const candidatePairings = new Map<string, SyncBootstrapPairing>();
    if (
      record.outcome === 'AUTO_MATCH' ||
      record.outcome === 'PENDING_MANUAL_REVIEW'
    ) {
      for (const candidateId of record.candidateRecordIds) {
        const pairing = pairingForRecord(
          record,
          candidateId,
          input.sourceSystemId,
          input.targetSystemId,
        );
        union(
          record.identity,
          candidateIdentityForRecord(
            record,
            candidateId,
            input.sourceSystemId,
            input.targetSystemId,
          ),
        );
        candidatePairings.set(JSON.stringify(pairing), pairing);
      }
    }
    pairingsByRecord.set(key, [...candidatePairings.values()]);
  }

  for (const reviewCase of input.reviewCases) {
    const key = identityKey(reviewCase.identity);
    const proposal = proposalsByIdentity.get(key);
    if (proposal === undefined) {
      return corrupt(
        `Bootstrap review case has no current outcome for ` +
          `${reviewCase.identity.systemId}:${reviewCase.identity.externalId}`,
      );
    }
    if (
      reviewCase.outcome !== null &&
      reviewCase.outcome !== proposal.outcome
    ) {
      return corrupt(
        `Bootstrap review case outcome disagrees with its proposal for ` +
          `${reviewCase.identity.systemId}:${reviewCase.identity.externalId}`,
      );
    }
    ensure(reviewCase.identity);
    assertProposalCandidateShape(reviewCase);
    if (
      reviewCase.outcome === 'AUTO_MATCH' ||
      reviewCase.outcome === 'PENDING_MANUAL_REVIEW' ||
      reviewCase.outcome === null
    ) {
      for (const candidateId of reviewCase.candidateRecordIds) {
        const pairing = pairingForRecord(
          reviewCase,
          candidateId,
          input.sourceSystemId,
          input.targetSystemId,
        );
        union(
          reviewCase.identity,
          candidateIdentityForRecord(
            reviewCase,
            candidateId,
            input.sourceSystemId,
            input.targetSystemId,
          ),
        );
        const existing = pairingsByRecord.get(key) ?? [];
        pairingsByRecord.set(key, [
          ...existing.filter((entry) =>
            entry.sourceSystemRecordId !== pairing.sourceSystemRecordId ||
            entry.targetSystemRecordId !== pairing.targetSystemRecordId
          ),
          pairing,
        ]);
      }
    }
  }

  const groupedProposals = new Map<string, BootstrapProposalRecord[]>();
  for (const proposal of input.proposals) {
    const root = find(proposal.identity);
    groupedProposals.set(root, [
      ...(groupedProposals.get(root) ?? []),
      proposal,
    ]);
  }
  const groupEntries = [...groupedProposals.entries()].sort(
    ([leftRoot, leftRecords], [rightRoot, rightRecords]) => {
      const left = [...leftRecords].sort((first, second) =>
        compareIdentity(
          first.identity,
          second.identity,
          input.sourceSystemId,
        )
      )[0];
      const right = [...rightRecords].sort((first, second) =>
        compareIdentity(
          first.identity,
          second.identity,
          input.sourceSystemId,
        )
      )[0];
      if (left === undefined || right === undefined) {
        return leftRoot.localeCompare(rightRoot);
      }
      return compareIdentity(
        left.identity,
        right.identity,
        input.sourceSystemId,
      );
    },
  );

  const acceptedGroups: AcceptedBootstrapProposalGroup[] = [];
  let userDecidedSkipCount = 0;
  let ambiguousSkipCount = 0;
  for (const [, unorderedRecords] of groupEntries) {
    const records = [...unorderedRecords].sort((left, right) =>
      compareIdentity(left.identity, right.identity, input.sourceSystemId)
    );
    const reviewCases = records.flatMap((record) => {
      const reviewCase = reviewCasesByIdentity.get(
        identityKey(record.identity),
      );
      return reviewCase === undefined ? [] : [reviewCase];
    });
    const outcomes = new Set(records.map(({ outcome }) => outcome));
    if (outcomes.size !== 1) {
      return corrupt('Linked Bootstrap outcomes contain mixed proposal kinds');
    }
    const outcome = records[0]?.outcome;
    if (outcome === undefined) continue;
    if (
      reviewCases.some((reviewCase) => hasCurrentOperatorDecision(
        reviewCase,
        input.sourcePollingRunId,
        input.targetPollingRunId,
      ))
    ) {
      userDecidedSkipCount += 1;
      continue;
    }
    const pairings = new Map<string, SyncBootstrapPairing>();
    for (const record of records) {
      for (const pairing of
        pairingsByRecord.get(identityKey(record.identity)) ?? []) {
        pairings.set(JSON.stringify(pairing), pairing);
      }
    }
    if (
      (outcome === 'AUTO_MATCH' ||
        outcome === 'PENDING_MANUAL_REVIEW') &&
      pairings.size !== 1
    ) {
      if (pairings.size > 1) {
        ambiguousSkipCount += 1;
        continue;
      }
      return corrupt('Bootstrap mapping proposal has no candidate pairing');
    }
    const group: AcceptedBootstrapProposalGroup = {
      kind: outcome === 'PENDING_MANUAL_REVIEW'
        ? 'ONE_CANDIDATE_MAPPING'
        : outcome,
      effects: [],
      pairing: [...pairings.values()][0],
    };
    group.effects = records.map((record) =>
      acceptanceEffect(
        input,
        group,
        record,
        reviewCasesByIdentity.get(identityKey(record.identity)),
      )
    );
    acceptedGroups.push(group);
  }

  const acceptedCounts: SyncBootstrapProposalAcceptanceCounts = {
    autoMatches: 0,
    plannedCreates: 0,
    oneCandidateMappings: 0,
    unmanaged: 0,
  };
  for (const group of acceptedGroups) {
    if (group.kind === 'AUTO_MATCH') acceptedCounts.autoMatches += 1;
    else if (group.kind === 'PLANNED_CREATE') {
      acceptedCounts.plannedCreates += 1;
    } else if (group.kind === 'ONE_CANDIDATE_MAPPING') {
      acceptedCounts.oneCandidateMappings += 1;
    } else acceptedCounts.unmanaged += 1;
  }
  return {
    acceptedGroups,
    acceptedCounts,
    userDecidedSkipCount,
    ambiguousSkipCount,
  };
}

export function nextOccurrence(
  recurrence: SyncRecurrence,
  timeZone: string,
  after: Date,
): Date {
  if (Number.isNaN(after.getTime())) {
    throw new Error('Schedule comparison time must be a valid date');
  }

  const localAfter = zonedDateTime(after, timeZone);
  if (recurrence.type === 'hourly') {
    for (let hours = 0; hours < 56; hours += 1) {
      const localHour = addWallClockHours(localAfter, hours);
      const candidate = resolveWallClockOccurrence(
        localHour,
        localHour.hour,
        recurrence.minute,
        timeZone,
      );
      if (candidate.getTime() > after.getTime()) {
        return candidate;
      }
    }
    throw new Error(
      `Could not calculate the next hourly ${timeZone} schedule occurrence`,
    );
  }

  for (let offset = 0; offset < 8; offset += 1) {
    const localDate = addCalendarDays(
      localAfter.year,
      localAfter.month,
      localAfter.day,
      offset,
    );
    const candidate = resolveDailyOccurrence(
      localDate,
      recurrence.localTime,
      timeZone,
    );
    if (candidate.getTime() > after.getTime()) {
      return candidate;
    }
  }

  throw new Error(
    `Could not calculate the next ${timeZone} schedule occurrence`,
  );
}

export function latestOccurrenceAtOrBefore(
  recurrence: SyncRecurrence,
  timeZone: string,
  now: Date,
): Date {
  if (recurrence.type === 'hourly') {
    const localNow = zonedDateTime(now, timeZone);
    for (let hours = 0; hours > -56; hours -= 1) {
      const localHour = addWallClockHours(localNow, hours);
      const candidate = resolveWallClockOccurrence(
        localHour,
        localHour.hour,
        recurrence.minute,
        timeZone,
      );
      if (candidate.getTime() <= now.getTime()) {
        return candidate;
      }
    }
    throw new Error(`Could not find a recent hourly occurrence in ${timeZone}`);
  }

  const localNow = zonedDateTime(now, timeZone);
  for (let offset = 0; offset > -3; offset -= 1) {
    const date = addCalendarDays(
      localNow.year,
      localNow.month,
      localNow.day,
      offset,
    );
    const candidate = resolveDailyOccurrence(
      date,
      recurrence.localTime,
      timeZone,
    );
    if (candidate.getTime() <= now.getTime()) {
      return candidate;
    }
  }
  throw new Error(`Could not find a recent daily occurrence in ${timeZone}`);
}

function resolveDailyOccurrence(
  date: Pick<ZonedDateTime, 'year' | 'month' | 'day'>,
  localTime: string,
  timeZone: string,
): Date {
  const [hour, minute] = localTime.split(':').map(Number);
  return resolveWallClockOccurrence(date, hour, minute, timeZone);
}

function resolveWallClockOccurrence(
  date: Pick<ZonedDateTime, 'year' | 'month' | 'day'>,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const targetAsUtc = Date.UTC(
    date.year,
    date.month - 1,
    date.day,
    hour,
    minute,
  );
  const offsets = sampleUtcOffsetsNearTarget(timeZone, targetAsUtc);
  const exact = offsets
    .map((offset) => new Date(targetAsUtc - offset))
    .filter((candidate) => {
      const local = zonedDateTime(candidate, timeZone);
      return local.year === date.year
        && local.month === date.month
        && local.day === date.day
        && local.hour === hour
        && local.minute === minute;
    })
    .sort((left, right) => left.getTime() - right.getTime());
  if (exact[0] !== undefined) {
    return exact[0];
  }

  const start = Math.min(...offsets.map((offset) => targetAsUtc - offset));
  for (let instant = start; instant <= start + 4 * 60 * 60_000;
    instant += 60_000
  ) {
    const candidate = new Date(instant);
    const local = zonedDateTime(candidate, timeZone);
    const targetValue = hour * 60 + minute;
    const localValue = local.hour * 60 + local.minute;
    if (
      local.year === date.year
      && local.month === date.month
      && local.day === date.day
      && localValue >= targetValue
    ) {
      return candidate;
    }
  }
  throw new Error(
    `Could not resolve ${date.year}-${date.month}-${date.day} `
      + `${String(hour).padStart(2, '0')}:${String(minute)
        .padStart(2, '0')} in ${timeZone}`,
  );
}

function sampleUtcOffsetsNearTarget(
  timeZone: string,
  instant: number,
): readonly number[] {
  const offsets = new Set<number>();
  for (const shift of [-36, -12, 0, 12, 36]) {
    const sample = instant + shift * 60 * 60_000;
    offsets.add(zonedOffset(new Date(sample), timeZone));
  }
  return [...offsets];
}

function zonedOffset(date: Date, timeZone: string): number {
  const local = zonedDateTime(date, timeZone);
  return Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    local.second,
  ) - date.getTime();
}

function zonedDateTime(date: Date, timeZone: string): ZonedDateTime {
  let formatter = formatterCache.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, formatter);
  }
  const parts = Object.fromEntries(
    formatter.formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

function addCalendarDays(
  year: number,
  month: number,
  day: number,
  days: number,
): Pick<ZonedDateTime, 'year' | 'month' | 'day'> {
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function addWallClockHours(
  date: ZonedDateTime,
  hours: number,
): Pick<ZonedDateTime, 'year' | 'month' | 'day' | 'hour'> {
  const shifted = new Date(Date.UTC(
    date.year,
    date.month - 1,
    date.day,
    date.hour + hours,
  ));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
  };
}

export function flatMapSyncScheduleResult<Result, Next>(
  result: SyncScheduleAdvancementResult<Result>,
  next: (value: Result) => SyncScheduleAdvancementResult<Next>,
): SyncScheduleAdvancementResult<Next> {
  return isSyncSchedulePromise(result) ? result.then(next) : next(result);
}

export function isSyncSchedulePromise<Result>(
  value: SyncScheduleAdvancementResult<Result>,
): value is Promise<Result> {
  return value !== null
    && (typeof value === 'object' || typeof value === 'function')
    && typeof (value as Promise<Result>).then === 'function';
}

// SPDX-License-Identifier: Apache-2.0
import type {
  AcceptSyncBootstrapProposalsCommand,
  ClassifySyncBootstrapTargetOnlyCommand,
  RefreshSyncBootstrapCommand,
  ResolvedSyncBootstrapOperatorCommand,
  ReviewSyncBootstrapPairingCommand,
  StartSyncBootstrapCommand,
  SyncBootstrapRefreshProcess,
  SyncBootstrapOutcome,
  SyncBootstrapReport,
  SyncBootstrapReviewDecision,
  SyncPersistenceBootstrapInspection,
  SyncPersistenceBootstrapRefreshInspection,
  SyncPersistenceBootstrapCommand,
} from '../contracts/sync-persistence.js';
import {
  SyncPersistenceCommandError,
  SyncPersistenceCommandError as SyncPersistenceError,
} from '../contracts/sync-persistence.js';
import {
  bootstrapProposalRecordKey,
  planBootstrapProposalAcceptance,
  type BootstrapProposalRecord,
  type BootstrapProposalAcceptanceContext,
  type BootstrapProposalAcceptancePlan,
  type BootstrapProposalReviewEvidence,
} from '../sync/bootstrap-proposal-acceptance.js';
import { engineSyncStableJson } from './engine-sync-stable-json.js';


type EngineSyncBootstrapTransitionMethod<Result> = Result | Promise<Result>;

function transitionResult<Result>(
  value: void | Promise<void>,
  next: () => EngineSyncBootstrapTransitionMethod<Result>,
): Result | Promise<Result> {
  return isPromiseLike(value) ? value.then(next) : next();
}

function isPromiseLike<Result>(
  value: Result | Promise<Result>,
): value is Promise<Result> {
  return typeof value === 'object' &&
    value !== null &&
    'then' in value;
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

export interface EngineSyncBootstrapStartTransitionEffects<Result> {
  start(): EngineSyncBootstrapTransitionMethod<void>;
  result(): EngineSyncBootstrapTransitionMethod<Result>;
}

export function executeEngineSyncBootstrapStartTransition<Result>(
  input: {
    readonly command: StartSyncBootstrapCommand;
    readonly inspection: SyncPersistenceBootstrapInspection;
    readonly latestBootstrapRunId: string | undefined;
  },
  effects: {
    start(): void;
    result(): Result;
  },
): Result;
export function executeEngineSyncBootstrapStartTransition<Result>(
  input: {
    readonly command: StartSyncBootstrapCommand;
    readonly inspection: SyncPersistenceBootstrapInspection;
    readonly latestBootstrapRunId: string | undefined;
  },
  effects: EngineSyncBootstrapStartTransitionEffects<Result>,
): Result | Promise<Result> {
  assertEngineSyncBootstrapStart(
    input.inspection,
    input.latestBootstrapRunId,
    input.command.expectedRevision,
  );
  return transitionResult(effects.start(), effects.result);
}

export interface EngineSyncBootstrapRefreshTransitionEffects<Result> {
  handoff(
    report: SyncBootstrapReport,
    complete: (
      effects: EngineSyncBootstrapRefreshHandoffEffects<Result>,
    ) => EngineSyncBootstrapTransitionMethod<Result>,
  ): EngineSyncBootstrapTransitionMethod<Result>;
}

export interface EngineSyncBootstrapRefreshHandoffEffects<Result> {
  inspection(): EngineSyncBootstrapTransitionMethod<
    SyncPersistenceBootstrapInspection
  >;
  latestBootstrapRunId(): EngineSyncBootstrapTransitionMethod<
    string | undefined
  >;
  complete(report: SyncBootstrapReport): EngineSyncBootstrapTransitionMethod<void>;
  result(
    report: SyncBootstrapReport,
  ): EngineSyncBootstrapTransitionMethod<Result>;
}

export async function executeEngineSyncBootstrapRefreshTransition<Result>(
  input: {
    readonly command: RefreshSyncBootstrapCommand;
    readonly inspection: SyncPersistenceBootstrapInspection;
    readonly latestBootstrapRunId: string | undefined;
    readonly contribution: SyncBootstrapRefreshProcess | undefined;
  },
  effects: EngineSyncBootstrapRefreshTransitionEffects<Result>,
): Promise<Result> {
  const { command, inspection } = input;
  assertEngineSyncBootstrapRevision(inspection, command.expectedRevision);
  assertEngineSyncBootstrapCurrent(
    inspection,
    input.latestBootstrapRunId,
  );
  assertEngineSyncBootstrapPhase(
    inspection,
    ['AWAITING_REVIEW', 'AWAITING_ACTIVATION'],
    'refreshed',
  );
  const contribution = input.contribution;
  if (
    contribution === undefined ||
    contribution.processName !== command.processName
  ) {
    throw new SyncPersistenceError(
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
    throw new SyncPersistenceError(
      'CONTRIBUTION_FAILED',
      `Bootstrap refresh contribution failed for ${command.processName}`,
      { cause: error },
    );
  }
  assertEngineSyncBootstrapReport(report, command, inspection);
  assertEngineSyncBootstrapRefreshEvidence(report, command, inspection);
  return await effects.handoff(report, (handoff) =>
    executeEngineSyncBootstrapRefreshHandoff(
      command,
      report,
      handoff,
    )
  );
}

function executeEngineSyncBootstrapRefreshHandoff<Result>(
  command: RefreshSyncBootstrapCommand,
  report: SyncBootstrapReport,
  effects: EngineSyncBootstrapRefreshHandoffEffects<Result>,
): Result | Promise<Result> {
  const inspect = (inspection: SyncPersistenceBootstrapInspection) => {
    assertEngineSyncBootstrapRevision(inspection, command.expectedRevision);
    return inspectCurrent(inspection, effects.latestBootstrapRunId());
  };
  const inspectCurrent = (
    inspection: SyncPersistenceBootstrapInspection,
    latestBootstrapRunId: string | undefined | Promise<string | undefined>,
  ): Result | Promise<Result> => {
    if (isPromiseLike(latestBootstrapRunId)) {
      return latestBootstrapRunId.then((latest) =>
        completeHandoff(inspection, latest, report, effects)
      );
    }
    return completeHandoff(
      inspection,
      latestBootstrapRunId,
      report,
      effects,
    );
  };
  const inspection = effects.inspection();
  return isPromiseLike(inspection)
    ? inspection.then(inspect)
    : inspect(inspection);
}

function completeHandoff<Result>(
  inspection: SyncPersistenceBootstrapInspection,
  latestBootstrapRunId: string | undefined,
  report: SyncBootstrapReport,
  effects: EngineSyncBootstrapRefreshHandoffEffects<Result>,
): Result | Promise<Result> {
  assertEngineSyncBootstrapCurrent(inspection, latestBootstrapRunId);
  return transitionResult(
    effects.complete(report),
    () => effects.result(report),
  );
}

interface EngineSyncBootstrapReviewTransitionInput {
  readonly inspection: SyncPersistenceBootstrapInspection;
  readonly latestBootstrapRunId: string | undefined;
  readonly proposals: readonly BootstrapProposalRecord[];
  readonly reviewCases: readonly BootstrapProposalReviewEvidence[];
}

function assertEngineSyncBootstrapReviewTransition(
  input: EngineSyncBootstrapReviewTransitionInput & {
    readonly command: {
      readonly expectedRevision: string;
      readonly expectedSourcePollingRunId: string;
      readonly expectedTargetPollingRunId: string;
    };
  },
): void {
  assertEngineSyncBootstrapRevision(
    input.inspection,
    input.command.expectedRevision,
  );
  assertEngineSyncBootstrapCurrent(
    input.inspection,
    input.latestBootstrapRunId,
  );
  assertEngineSyncBootstrapPhase(
    input.inspection,
    ['AWAITING_REVIEW', 'AWAITING_ACTIVATION'],
    'reviewed',
  );
  assertEngineSyncBootstrapEvidence(input.inspection, {
    sourcePollingRunId: input.command.expectedSourcePollingRunId,
    targetPollingRunId: input.command.expectedTargetPollingRunId,
  });
}

function engineSyncBootstrapReviewContext(
  input: EngineSyncBootstrapReviewTransitionInput & {
    readonly command: {
      readonly expectedSourcePollingRunId: string;
      readonly expectedTargetPollingRunId: string;
      readonly expectedRevision: string;
      readonly reviewer: string;
      readonly reason: string;
    };
  },
): {
  readonly proposals: readonly BootstrapProposalRecord[];
  readonly reviewCases: readonly BootstrapProposalReviewEvidence[];
  readonly sourceSystemId: string;
  readonly targetSystemId: string;
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
  readonly reviewer: string;
  readonly reason: string;
} {
  assertEngineSyncBootstrapReviewTransition(input);
  if (input.inspection.targetSystemId === undefined) {
    throw new SyncPersistenceError(
      'CORRUPT_STATE',
      `Sync Bootstrap run ${input.inspection.bootstrapRunId} ` +
        'has no target system',
    );
  }
  return {
    proposals: input.proposals,
    reviewCases: input.reviewCases,
    sourceSystemId: input.inspection.sourceSystemId,
    targetSystemId: input.inspection.targetSystemId,
    sourcePollingRunId: input.command.expectedSourcePollingRunId,
    targetPollingRunId: input.command.expectedTargetPollingRunId,
    reviewer: input.command.reviewer,
    reason: input.command.reason,
  };
}

export interface EngineSyncBootstrapPairingReviewTransitionEffects<Result> {
  apply(
    plan: EngineSyncBootstrapPairingReviewPlan,
  ): EngineSyncBootstrapTransitionMethod<Result>;
}

export function executeEngineSyncBootstrapPairingReviewTransition<Result>(
  input: EngineSyncBootstrapReviewTransitionInput & {
    readonly command: ReviewSyncBootstrapPairingCommand;
  },
  effects: {
    apply(plan: EngineSyncBootstrapPairingReviewPlan): Result;
  },
): Result;
export function executeEngineSyncBootstrapPairingReviewTransition<Result>(
  input: EngineSyncBootstrapReviewTransitionInput & {
    readonly command: ReviewSyncBootstrapPairingCommand;
  },
  effects: EngineSyncBootstrapPairingReviewTransitionEffects<Result>,
): Result | Promise<Result> {
  const context = engineSyncBootstrapReviewContext(input);
  return effects.apply(planEngineSyncBootstrapPairingReview({
    ...context,
    sourceSystemRecordId: input.command.sourceSystemRecordId,
    targetSystemRecordId: input.command.targetSystemRecordId,
    decision: input.command.kind === 'APPROVE_BOOTSTRAP_PAIRING'
      ? 'APPROVE_MAPPING'
      : 'REJECT_PAIRING',
  }));
}

export interface EngineSyncBootstrapTargetClassificationTransitionEffects<
  Result,
> {
  apply(
    plan: ReturnType<typeof planEngineSyncBootstrapTargetClassification>,
  ): EngineSyncBootstrapTransitionMethod<Result>;
}

export function executeEngineSyncBootstrapTargetClassificationTransition<
  Result,
>(
  input: EngineSyncBootstrapReviewTransitionInput & {
    readonly command: ClassifySyncBootstrapTargetOnlyCommand;
  },
  effects: {
    apply(
      plan: ReturnType<typeof planEngineSyncBootstrapTargetClassification>,
    ): Result;
  },
): Result;
export function executeEngineSyncBootstrapTargetClassificationTransition<
  Result,
>(
  input: EngineSyncBootstrapReviewTransitionInput & {
    readonly command: ClassifySyncBootstrapTargetOnlyCommand;
  },
  effects: EngineSyncBootstrapTargetClassificationTransitionEffects<Result>,
): Result | Promise<Result> {
  const context = engineSyncBootstrapReviewContext(input);
  return effects.apply(planEngineSyncBootstrapTargetClassification({
    ...context,
    targetSystemRecordId: input.command.targetSystemRecordId,
    classification: input.command.classification,
  }));
}

export interface EngineSyncBootstrapProposalAcceptanceTransitionEffects<
  Result,
> {
  apply(
    acceptance: ReturnType<
      typeof planEngineSyncBootstrapProposalAcceptance
    >,
  ): EngineSyncBootstrapTransitionMethod<Result>;
}

export function executeEngineSyncBootstrapProposalAcceptanceTransition<Result>(
  input: EngineSyncBootstrapReviewTransitionInput & {
    readonly command: AcceptSyncBootstrapProposalsCommand;
  },
  effects: {
    apply(
      acceptance: ReturnType<
        typeof planEngineSyncBootstrapProposalAcceptance
      >,
    ): Result;
  },
): Result;
export function executeEngineSyncBootstrapProposalAcceptanceTransition<Result>(
  input: EngineSyncBootstrapReviewTransitionInput & {
    readonly command: AcceptSyncBootstrapProposalsCommand;
  },
  effects: EngineSyncBootstrapProposalAcceptanceTransitionEffects<Result>,
): Result | Promise<Result> {
  const context = engineSyncBootstrapReviewContext(input);
  return effects.apply(planEngineSyncBootstrapProposalAcceptance({
    ...context,
    now: input.command.now,
  }));
}

export function bootstrapRefreshInspection(
  inspection: SyncPersistenceBootstrapInspection,
  command: RefreshSyncBootstrapCommand,
  report: SyncBootstrapReport,
): SyncPersistenceBootstrapRefreshInspection {
  return {
    ...inspection,
    refresh: {
      snapshot: command.snapshot,
      counts: report.counts,
    },
  };
}

export function resolveEngineSyncBootstrapReviewPhase(input: {
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
  readonly reviewCases: readonly {
    readonly outcome: SyncBootstrapOutcome | null;
    readonly state: 'OPEN' | 'RESOLVED';
    readonly snapshotStatus: 'CURRENT' | 'STALE';
    readonly approvalValid: boolean;
    readonly sourcePollingRunId: string | null;
    readonly targetPollingRunId: string | null;
  }[];
}): 'AWAITING_REVIEW' | 'AWAITING_ACTIVATION' {
  const unresolved = input.reviewCases.some((reviewCase) =>
    reviewCase.state !== 'RESOLVED' ||
    reviewCase.snapshotStatus !== 'CURRENT' ||
    !reviewCase.approvalValid ||
    reviewCase.targetPollingRunId !== input.targetPollingRunId ||
    (
      reviewCase.outcome !== 'UNMANAGED' &&
      reviewCase.sourcePollingRunId !== input.sourcePollingRunId
    )
  );
  return unresolved ? 'AWAITING_REVIEW' : 'AWAITING_ACTIVATION';
}



type SyncBootstrapPhase = SyncPersistenceBootstrapInspection['phase'];

export interface EngineSyncBootstrapReviewAttribution {
  readonly reviewer: string;
  readonly reason: string;
}

export interface EngineSyncBootstrapSnapshotEvidence {
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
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
    engineSyncStableJson(reviewCase.candidateRecordIds) !==
      engineSyncStableJson(proposal.candidateRecordIds) ||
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
  return engineSyncStableJson(previousEvidence) ===
      engineSyncStableJson(evidence) &&
    engineSyncStableJson(withoutReviewFields(previousProposal)) ===
      engineSyncStableJson(withoutReviewFields(proposal));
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

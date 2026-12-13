// SPDX-License-Identifier: Apache-2.0
import type {
  AcceptSyncBootstrapProposalsCommand,
  ClassifySyncBootstrapTargetOnlyCommand,
  RefreshSyncBootstrapCommand,
  ResolvedSyncBootstrapOperatorCommand,
  ReviewSyncBootstrapPairingCommand,
  StartSyncBootstrapCommand,
  SyncBootstrapRefreshProcess,
  SyncBootstrapReport,
  SyncPersistenceBootstrapInspection,
  SyncPersistenceBootstrapRefreshInspection,
  SyncPersistenceBootstrapCommand,
} from '../contracts/sync-persistence.js';
import { SyncPersistenceCommandError as SyncPersistenceError } from '../contracts/sync-persistence.js';
import type {
  BootstrapProposalRecord,
  BootstrapProposalReviewEvidence,
} from '../sync/bootstrap-proposal-acceptance.js';
import {
  assertEngineSyncBootstrapCurrent,
  assertEngineSyncBootstrapEvidence,
  assertEngineSyncBootstrapPhase,
  assertEngineSyncBootstrapRefreshEvidence,
  assertEngineSyncBootstrapReport,
  assertEngineSyncBootstrapRevision,
  assertEngineSyncBootstrapStart,
  planEngineSyncBootstrapPairingReview,
  planEngineSyncBootstrapProposalAcceptance,
  planEngineSyncBootstrapTargetClassification,
  type EngineSyncBootstrapPairingReviewPlan,
} from './engine-sync-lifecycle.js';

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
  assertEngineSyncBootstrapReviewTransition(input);
  if (input.inspection.targetSystemId === undefined) {
    throw new SyncPersistenceError(
      'CORRUPT_STATE',
      `Sync Bootstrap run ${input.inspection.bootstrapRunId} ` +
        'has no target system',
    );
  }
  return effects.apply(planEngineSyncBootstrapPairingReview({
    proposals: input.proposals,
    reviewCases: input.reviewCases,
    sourceSystemId: input.inspection.sourceSystemId,
    targetSystemId: input.inspection.targetSystemId,
    sourcePollingRunId: input.command.expectedSourcePollingRunId,
    targetPollingRunId: input.command.expectedTargetPollingRunId,
    sourceSystemRecordId: input.command.sourceSystemRecordId,
    targetSystemRecordId: input.command.targetSystemRecordId,
    decision: input.command.kind === 'APPROVE_BOOTSTRAP_PAIRING'
      ? 'APPROVE_MAPPING'
      : 'REJECT_PAIRING',
    reviewer: input.command.reviewer,
    reason: input.command.reason,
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
  assertEngineSyncBootstrapReviewTransition(input);
  if (input.inspection.targetSystemId === undefined) {
    throw new SyncPersistenceError(
      'CORRUPT_STATE',
      `Sync Bootstrap run ${input.inspection.bootstrapRunId} ` +
        'has no target system',
    );
  }
  return effects.apply(planEngineSyncBootstrapTargetClassification({
    proposals: input.proposals,
    reviewCases: input.reviewCases,
    sourceSystemId: input.inspection.sourceSystemId,
    targetSystemId: input.inspection.targetSystemId,
    sourcePollingRunId: input.command.expectedSourcePollingRunId,
    targetPollingRunId: input.command.expectedTargetPollingRunId,
    targetSystemRecordId: input.command.targetSystemRecordId,
    classification: input.command.classification,
    reviewer: input.command.reviewer,
    reason: input.command.reason,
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
  assertEngineSyncBootstrapReviewTransition(input);
  if (input.inspection.targetSystemId === undefined) {
    throw new SyncPersistenceError(
      'CORRUPT_STATE',
      `Sync Bootstrap run ${input.inspection.bootstrapRunId} ` +
        'has no target system',
    );
  }
  return effects.apply(planEngineSyncBootstrapProposalAcceptance({
    proposals: input.proposals,
    reviewCases: input.reviewCases,
    sourceSystemId: input.inspection.sourceSystemId,
    targetSystemId: input.inspection.targetSystemId,
    sourcePollingRunId: input.command.expectedSourcePollingRunId,
    targetPollingRunId: input.command.expectedTargetPollingRunId,
    reviewer: input.command.reviewer,
    reason: input.command.reason,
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


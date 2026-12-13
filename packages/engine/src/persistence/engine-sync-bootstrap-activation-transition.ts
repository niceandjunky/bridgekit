// SPDX-License-Identifier: Apache-2.0
import type {
  ActivateSyncBootstrapCommand,
  RecordSyncBootstrapActivationInput,
  SyncBootstrapActivationContribution,
  SyncBootstrapActivationPlan,
  SyncBootstrapOutcome,
  SyncPersistenceBootstrapInspection,
} from '../contracts/sync-persistence.js';
import { SyncPersistenceCommandError } from '../contracts/sync-persistence.js';
import { validateActionDependencies } from '../contracts/action-dependency.js';
import {
  assertEngineSyncBootstrapEvidence,
  assertEngineSyncBootstrapPhase,
  assertEngineSyncBootstrapRevision,
  normalizeEngineSyncBootstrapReview,
  type EngineSyncBootstrapReviewAttribution,
  type EngineSyncBootstrapSnapshotEvidence,
} from './engine-sync-bootstrap-review-transition.js';
import { SyncStorageOperationError } from './sync-storage-capabilities.js';
import type {
  SyncBootstrapActivationEvidenceStorageSnapshot,
} from './sync-storage-capabilities.js';

type EngineSyncBootstrapActivationMethod<Result> = Result | Promise<Result>;

export interface EngineSyncBootstrapActivationTransitionEffects<Result>
  extends EngineSyncBootstrapActivationEffects<Result> {
  activationReviewCases():
    EngineSyncBootstrapActivationMethod<
      readonly EngineSyncBootstrapActivationReviewCase[]
    >;
  latestBootstrapRunId():
    EngineSyncBootstrapActivationMethod<string | undefined>;
  pollingCompletedAt():
    EngineSyncBootstrapActivationMethod<
      readonly (string | Date | null)[]
    >;
}

export async function executeEngineSyncBootstrapActivationTransition<Result>(
  input: {
    readonly command: ActivateSyncBootstrapCommand;
    readonly inspection: SyncPersistenceBootstrapInspection;
    readonly contribution: SyncBootstrapActivationContribution | undefined;
  },
  effects: EngineSyncBootstrapActivationTransitionEffects<Result>,
): Promise<Result> {
  const { command, inspection } = input;
  assertEngineSyncBootstrapRevision(inspection, command.expectedRevision);
  assertEngineSyncBootstrapPhase(
    inspection,
    ['AWAITING_REVIEW', 'AWAITING_ACTIVATION'],
    'activated',
  );
  assertEngineSyncBootstrapEvidence(inspection, {
    sourcePollingRunId: command.expectedSourcePollingRunId,
    targetPollingRunId: command.expectedTargetPollingRunId,
  });
  if (inspection.reviewCounts.open !== 0) {
    throw new SyncPersistenceCommandError(
      'UNRESOLVED_REVIEW',
      `Sync Bootstrap run ${inspection.bootstrapRunId} has ` +
        `${inspection.reviewCounts.open} unresolved review cases`,
    );
  }
  assertEngineSyncBootstrapActivationReviewState({
    bootstrapRunId: command.bootstrapRunId,
    sourcePollingRunId: command.expectedSourcePollingRunId,
    targetPollingRunId: command.expectedTargetPollingRunId,
    cases: await effects.activationReviewCases(),
  });
  const contribution = input.contribution;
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
  const activation = evaluateEngineSyncBootstrapActivation({
    inspection,
    sourcePollingRunId: command.expectedSourcePollingRunId,
    targetPollingRunId: command.expectedTargetPollingRunId,
    reviewer: command.reviewer,
    reason: command.reason,
    maximumSnapshotAgeMs: command.maximumSnapshotAgeMs,
    now: command.now,
    latestBootstrapRunId: await effects.latestBootstrapRunId(),
    pollingCompletedAt: await effects.pollingCompletedAt(),
  });
  return executeEngineSyncBootstrapActivation({
    bootstrapRunId: command.bootstrapRunId,
    sourcePollingRunId: command.expectedSourcePollingRunId,
    targetPollingRunId: command.expectedTargetPollingRunId,
    reviewer: activation.reviewer,
    reason: activation.reason,
    maximumSnapshotAgeMs: command.maximumSnapshotAgeMs,
    activatedAt: activation.now,
    contribution,
  }, effects);
}

export interface EngineSyncBootstrapActivationCommandEffects<Result> {
  checkpoint(
    operation: () => Promise<Result>,
  ): Promise<
    | { readonly kind: 'COMPLETED'; readonly value: Result }
    | { readonly kind: 'ROLLED_BACK'; readonly error: unknown }
  >;
  activate(): Promise<Result>;
  recordFailure(message: string): Promise<void>;
}

export type EngineSyncBootstrapActivationCommandOutcome<Result> =
  | { readonly kind: 'COMPLETED'; readonly value: Result }
  | { readonly kind: 'FAILED'; readonly error: unknown };

export async function executeEngineSyncBootstrapActivationCommand<Result>(
  effects: EngineSyncBootstrapActivationCommandEffects<Result>,
): Promise<EngineSyncBootstrapActivationCommandOutcome<Result>> {
  const checkpoint = await effects.checkpoint(effects.activate);
  if (checkpoint.kind === 'COMPLETED') {
    return { kind: 'COMPLETED', value: checkpoint.value };
  }
  const failureMessage =
    engineSyncBootstrapActivationFailureMessage(checkpoint.error);
  if (failureMessage !== undefined) {
    await effects.recordFailure(failureMessage);
  }
  return { kind: 'FAILED', error: checkpoint.error };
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
  if (error instanceof SyncStorageOperationError) {
    return error.cause instanceof Error
      ? error.cause.message
      : String(error.cause ?? error);
  }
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

export function planEngineSyncBootstrapActivationEvidence(
  evidence: SyncBootstrapActivationEvidenceStorageSnapshot,
): SyncBootstrapActivationPlan {
  if (evidence.sourceRecordCount === null) {
    throw new Error('Bootstrap activation source snapshot is incomplete');
  }
  if (evidence.targetRecordCount === null) {
    throw new Error('Bootstrap activation target snapshot is incomplete');
  }
  return planEngineSyncBootstrapActivation({
    sourceSystemId: evidence.sourceSystemId,
    targetSystemId: evidence.targetSystemId,
    entityId: evidence.entityId,
    sourcePollingRunId: evidence.sourcePollingRunId,
    targetPollingRunId: evidence.targetPollingRunId,
    sourceRecordCount: evidence.sourceRecordCount,
    targetRecordCount: evidence.targetRecordCount,
    outcomes: evidence.outcomes.map((outcome) => ({
      systemId: outcome.identity.systemId,
      externalId: outcome.identity.externalId,
      outcome: outcome.outcome,
      proposal: outcome.proposal,
    })),
    sourceRecords: evidence.sourceRecords.map((record) => ({
      ...record,
      payload: { ...record.payload },
      transferProjection: { ...record.transferProjection },
    })),
    targetRecords: evidence.targetRecords.map((record) => ({
      ...record,
      transferProjection: { ...record.transferProjection },
    })),
  });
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

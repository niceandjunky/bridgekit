// SPDX-License-Identifier: Apache-2.0
import type {
  ActivateSyncBootstrapCommand,
  SyncBootstrapActivationContribution,
  SyncPersistenceBootstrapInspection,
} from '../contracts/sync-persistence.js';
import { SyncPersistenceCommandError } from '../contracts/sync-persistence.js';
import {
  assertEngineSyncBootstrapActivationReviewState,
  assertEngineSyncBootstrapEvidence,
  assertEngineSyncBootstrapPhase,
  assertEngineSyncBootstrapRevision,
  engineSyncBootstrapActivationFailureMessage,
  evaluateEngineSyncBootstrapActivation,
  executeEngineSyncBootstrapActivation,
  type EngineSyncBootstrapActivationEffects,
  type EngineSyncBootstrapActivationReviewCase,
} from './engine-sync-lifecycle.js';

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
  activate(): Promise<Result>;
  recordFailure(message: string): Promise<void>;
}

export async function executeEngineSyncBootstrapActivationCommand<Result>(
  effects: EngineSyncBootstrapActivationCommandEffects<Result>,
): Promise<Result> {
  try {
    return await effects.activate();
  } catch (error) {
    const failureMessage =
      engineSyncBootstrapActivationFailureMessage(error);
    if (failureMessage !== undefined) {
      await effects.recordFailure(failureMessage);
    }
    throw error;
  }
}

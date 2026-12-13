// SPDX-License-Identifier: Apache-2.0
import type {
  ReconciliationContributionEvidence,
} from '../contracts/sync-persistence.js';
import {
  SyncPersistenceCommandError,
} from '../contracts/sync-persistence.js';
import type {
  CompleteSyncClaimCommand,
  SetSyncProcessPhaseCommand,
} from './app-persistence-contract.js';
import {
  assertEngineSyncOccurrenceTransition,
  assertEngineSyncRunLease,
} from './engine-sync-occurrence-transition.js';
import {
  assertEnginePersistedPollingEvidence,
  type EnginePollingEvidenceRecord,
} from './engine-sync-polling-transition.js';
import {
  engineSyncStableJson,
} from './engine-sync-stable-json.js';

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

export interface EngineSyncReconciliationTransitionEffects<Result> {
  runInTransaction(
    apply: (
      snapshot: EngineSyncReconciliationHandoffSnapshot,
      effects: EngineSyncReconciliationHandoffEffects<Result>,
    ) => Result,
  ): Result;
  recordFailure(failure: EngineSyncReconciliationHandoffFailure): void;
}

export interface AsyncEngineSyncReconciliationTransitionEffects<Result> {
  runInTransaction(
    apply: (
      snapshot: EngineSyncReconciliationHandoffSnapshot,
      effects: AsyncEngineSyncReconciliationHandoffEffects<Result>,
    ) => Promise<Result>,
  ): Promise<Result>;
  recordFailure(
    failure: EngineSyncReconciliationHandoffFailure,
  ): Promise<void>;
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

export function executeEngineSyncReconciliationTransition<Result>(
  input: Omit<CompleteSyncClaimCommand, 'kind'>,
  effects: EngineSyncReconciliationTransitionEffects<Result>,
): Result {
  let snapshot: EngineSyncReconciliationHandoffSnapshot | undefined;
  try {
    return effects.runInTransaction((loaded, handoffEffects) => {
      snapshot = loaded;
      return executeEngineSyncReconciliationHandoff(
        planEngineSyncReconciliationHandoff(input, loaded),
        handoffEffects,
      );
    });
  } catch (error) {
    recordEngineSyncReconciliationTransitionFailure(
      input,
      snapshot,
      error,
      effects.recordFailure,
    );
    throw error;
  }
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

export interface AsyncEngineSyncReconciliationHandoffEffects<Result> {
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
}

export async function executeAsyncEngineSyncReconciliationTransition<Result>(
  input: Omit<CompleteSyncClaimCommand, 'kind'>,
  effects: AsyncEngineSyncReconciliationTransitionEffects<Result>,
): Promise<Result> {
  let snapshot: EngineSyncReconciliationHandoffSnapshot | undefined;
  try {
    return await effects.runInTransaction(
      async (loaded, handoffEffects) => {
        snapshot = loaded;
        return executeAsyncEngineSyncReconciliationHandoff(
          planEngineSyncReconciliationHandoff(input, loaded),
          handoffEffects,
        );
      },
    );
  } catch (error) {
    await recordAsyncEngineSyncReconciliationTransitionFailure(
      input,
      snapshot,
      error,
      effects.recordFailure,
    );
    throw error;
  }
}

export async function executeAsyncEngineSyncReconciliationHandoff<Result>(
  steps: readonly EngineSyncReconciliationHandoffStep[],
  effects: AsyncEngineSyncReconciliationHandoffEffects<Result>,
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
  return engineSyncStableJson({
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
}): EngineSyncReconciliationHandoffFailure | undefined {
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

export interface EngineSyncReconciliationHandoffFailure {
  readonly message: string;
  readonly pollingRunId: string | undefined;
}

function recordEngineSyncReconciliationTransitionFailure(
  command: Omit<CompleteSyncClaimCommand, 'kind'>,
  snapshot: EngineSyncReconciliationHandoffSnapshot | undefined,
  error: unknown,
  recordFailure: (
    failure: EngineSyncReconciliationHandoffFailure,
  ) => void,
): void {
  const failure = engineSyncReconciliationTransitionFailure(
    command,
    snapshot,
    error,
  );
  if (failure === undefined) return;
  try {
    recordFailure(failure);
  } catch (loggingError) {
    throw engineSyncReconciliationFailureLoggingError(
      failure,
      loggingError,
    );
  }
}

async function recordAsyncEngineSyncReconciliationTransitionFailure(
  command: Omit<CompleteSyncClaimCommand, 'kind'>,
  snapshot: EngineSyncReconciliationHandoffSnapshot | undefined,
  error: unknown,
  recordFailure: (
    failure: EngineSyncReconciliationHandoffFailure,
  ) => Promise<void>,
): Promise<void> {
  const failure = engineSyncReconciliationTransitionFailure(
    command,
    snapshot,
    error,
  );
  if (failure === undefined) return;
  try {
    await recordFailure(failure);
  } catch (loggingError) {
    throw engineSyncReconciliationFailureLoggingError(
      failure,
      loggingError,
    );
  }
}

function engineSyncReconciliationTransitionFailure(
  command: Omit<CompleteSyncClaimCommand, 'kind'>,
  snapshot: EngineSyncReconciliationHandoffSnapshot | undefined,
  error: unknown,
): EngineSyncReconciliationHandoffFailure | undefined {
  return snapshot === undefined
    ? undefined
    : planEngineSyncReconciliationHandoffFailure({
        command,
        snapshot,
        error,
      });
}

function engineSyncReconciliationFailureLoggingError(
  failure: EngineSyncReconciliationHandoffFailure,
  loggingError: unknown,
): Error {
  const loggingMessage = loggingError instanceof Error
    ? loggingError.message
    : String(loggingError);
  return new Error(
    `${failure.message}; reconciliation failure logging failed: ` +
      loggingMessage,
    { cause: loggingError },
  );
}

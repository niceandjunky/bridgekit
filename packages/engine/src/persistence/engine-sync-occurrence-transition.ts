// SPDX-License-Identifier: Apache-2.0
import type {
  ReconciliationContributionEvidence,
  SyncPersistenceContributionOutcome,
  SyncProcessContributionEvidence,
} from '../contracts/sync-persistence.js';
import {
  SyncPersistenceCommandError,
} from '../contracts/sync-persistence.js';
import type {
  SetSyncProcessPhaseCommand,
} from './app-persistence-contract.js';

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

export function planEngineSyncOccurrenceFinalization(input: {
  readonly hasPendingManualReview: boolean;
  readonly hasIncompleteAction: boolean;
}): 'COMPLETE' | 'PARTIAL' {
  return input.hasPendingManualReview || input.hasIncompleteAction
    ? 'PARTIAL'
    : 'COMPLETE';
}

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

export interface EngineSyncOccurrenceRecoveryTransitionEffects<Result> {
  create(
    occurrence: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'CREATE' }
    >['occurrence'],
  ): Result | Promise<Result>;
  preserve(
    schedule: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'PRESERVE' }
    >['schedule'],
  ): void | Promise<void>;
  attach(
    attachment: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['attachment'],
  ): void | Promise<void>;
  resume(
    lease: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['lease'],
  ): Result | Promise<Result>;
}

export function executeEngineSyncOccurrenceRecoveryTransition<Result>(
  input: Parameters<typeof planEngineSyncOccurrenceRecovery>[0],
  effects: EngineSyncOccurrenceRecoveryTransitionEffects<Result>,
): Result | Promise<Result | undefined> | undefined {
  const plan = planEngineSyncOccurrenceRecovery(input);
  if (plan.kind === 'CREATE') {
    return effects.create(plan.occurrence);
  }
  if (plan.kind === 'PRESERVE') {
    const preserved = effects.preserve(plan.schedule);
    return isPromiseLike(preserved)
      ? preserved.then(() => undefined)
      : undefined;
  }
  const attached = effects.attach(plan.attachment);
  return isPromiseLike(attached)
    ? attached.then(() => effects.resume(plan.lease))
    : effects.resume(plan.lease);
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

function isPromiseLike<Result>(
  value: Result | Promise<Result>,
): value is Promise<Result> {
  return typeof value === 'object' &&
    value !== null &&
    'then' in value;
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

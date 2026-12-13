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

export function planEngineSyncOccurrenceFinalization(input: {
  readonly hasPendingManualReview: boolean;
  readonly hasIncompleteAction: boolean;
}): 'COMPLETE' | 'PARTIAL' {
  return input.hasPendingManualReview || input.hasIncompleteAction
    ? 'PARTIAL'
    : 'COMPLETE';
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

// SPDX-License-Identifier: Apache-2.0
import {
  engineSyncHistoryFact,
} from './engine-sync-lifecycle.js';
import type {
  EngineSyncRunRetentionCandidate,
  EngineSyncSnapshotRetentionCandidate,
} from './engine-retention.js';

type SyncRetentionCandidateRow =
  & { readonly id: string }
  & Record<string, unknown>;

export function normalizeSyncSnapshotRetentionCandidate(
  candidate: SyncRetentionCandidateRow,
): EngineSyncSnapshotRetentionCandidate {
  return {
    id: candidate.id,
    expired: engineSyncHistoryFact(candidate, 'expired'),
    hasNewerSuccessfulSnapshot: engineSyncHistoryFact(
      candidate,
      'hasNewerSuccessfulSnapshot',
    ),
    isRunning: engineSyncHistoryFact(candidate, 'isRunning'),
    hasPendingDelivery: engineSyncHistoryFact(
      candidate,
      'hasPendingDelivery',
    ),
    hasActiveRun: engineSyncHistoryFact(candidate, 'hasActiveRun'),
    hasOpenReview: engineSyncHistoryFact(candidate, 'hasOpenReview'),
    hasBootstrapEvidence: engineSyncHistoryFact(
      candidate,
      'hasBootstrapEvidence',
    ),
    hasFailedBootstrap: engineSyncHistoryFact(
      candidate,
      'hasFailedBootstrap',
    ),
    hasActiveBootstrapReview: engineSyncHistoryFact(
      candidate,
      'hasActiveBootstrapReview',
    ),
    hasSuccessfulBootstrap: engineSyncHistoryFact(
      candidate,
      'hasSuccessfulBootstrap',
    ),
    hasOpenBootstrapReview: engineSyncHistoryFact(
      candidate,
      'hasOpenBootstrapReview',
    ),
    hasActiveSchedule: engineSyncHistoryFact(
      candidate,
      'hasActiveSchedule',
    ),
    hasDesiredProjectionReference: engineSyncHistoryFact(
      candidate,
      'hasDesiredProjectionReference',
    ),
  };
}

export function normalizeSyncRunRetentionCandidate(
  candidate: SyncRetentionCandidateRow,
): EngineSyncRunRetentionCandidate {
  return {
    id: candidate.id,
    expired: engineSyncHistoryFact(candidate, 'expired'),
    hasActiveSchedule: engineSyncHistoryFact(
      candidate,
      'hasActiveSchedule',
    ),
    hasSnapshot: engineSyncHistoryFact(candidate, 'hasSnapshot'),
    hasPendingDelivery: engineSyncHistoryFact(
      candidate,
      'hasPendingDelivery',
    ),
    hasBootstrapEvidence: engineSyncHistoryFact(
      candidate,
      'hasBootstrapEvidence',
    ),
    hasFailedBootstrap: engineSyncHistoryFact(
      candidate,
      'hasFailedBootstrap',
    ),
    hasActiveBootstrapReview: engineSyncHistoryFact(
      candidate,
      'hasActiveBootstrapReview',
    ),
    hasSuccessfulBootstrap: engineSyncHistoryFact(
      candidate,
      'hasSuccessfulBootstrap',
    ),
  };
}

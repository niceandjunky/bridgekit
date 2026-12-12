// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type {
  EngineTarRetentionCandidate,
  EngineSyncRunRetentionCandidate,
  EngineSyncSnapshotRetentionCandidate,
} from './engine-retention.js';

type RetentionCandidateRow =
  & { readonly id: string }
  & Record<string, unknown>;

const retentionCandidateRowSchema = z.object({
  id: z.string(),
}).passthrough();

export function normalizeTarRetentionCandidate(
  candidate: RetentionCandidateRow,
): EngineTarRetentionCandidate {
  candidate = retentionCandidateRowSchema.parse(candidate);
  return {
    id: candidate.id,
    expired: retentionCandidateFact(candidate, 'expired'),
    hasPendingDelivery: retentionCandidateFact(
      candidate,
      'hasPendingDelivery',
    ),
    hasActiveRun: retentionCandidateFact(candidate, 'hasActiveRun'),
    hasSnapshot: retentionCandidateFact(candidate, 'hasSnapshot'),
    hasBootstrapEvidence: retentionCandidateFact(
      candidate,
      'hasBootstrapEvidence',
    ),
    hasFailedBootstrap: retentionCandidateFact(
      candidate,
      'hasFailedBootstrap',
    ),
    hasActiveBootstrapReview: retentionCandidateFact(
      candidate,
      'hasActiveBootstrapReview',
    ),
    hasSuccessfulBootstrap: retentionCandidateFact(
      candidate,
      'hasSuccessfulBootstrap',
    ),
  };
}

export function normalizeSyncSnapshotRetentionCandidate(
  candidate: RetentionCandidateRow,
): EngineSyncSnapshotRetentionCandidate {
  candidate = retentionCandidateRowSchema.parse(candidate);
  return {
    id: candidate.id,
    expired: retentionCandidateFact(candidate, 'expired'),
    hasNewerSuccessfulSnapshot: retentionCandidateFact(
      candidate,
      'hasNewerSuccessfulSnapshot',
    ),
    isRunning: retentionCandidateFact(candidate, 'isRunning'),
    hasPendingDelivery: retentionCandidateFact(
      candidate,
      'hasPendingDelivery',
    ),
    hasActiveRun: retentionCandidateFact(candidate, 'hasActiveRun'),
    hasOpenReview: retentionCandidateFact(candidate, 'hasOpenReview'),
    hasBootstrapEvidence: retentionCandidateFact(
      candidate,
      'hasBootstrapEvidence',
    ),
    hasFailedBootstrap: retentionCandidateFact(
      candidate,
      'hasFailedBootstrap',
    ),
    hasActiveBootstrapReview: retentionCandidateFact(
      candidate,
      'hasActiveBootstrapReview',
    ),
    hasSuccessfulBootstrap: retentionCandidateFact(
      candidate,
      'hasSuccessfulBootstrap',
    ),
    hasOpenBootstrapReview: retentionCandidateFact(
      candidate,
      'hasOpenBootstrapReview',
    ),
    hasActiveSchedule: retentionCandidateFact(
      candidate,
      'hasActiveSchedule',
    ),
    hasDesiredProjectionReference: retentionCandidateFact(
      candidate,
      'hasDesiredProjectionReference',
    ),
  };
}

export function normalizeSyncRunRetentionCandidate(
  candidate: RetentionCandidateRow,
): EngineSyncRunRetentionCandidate {
  candidate = retentionCandidateRowSchema.parse(candidate);
  return {
    id: candidate.id,
    expired: retentionCandidateFact(candidate, 'expired'),
    hasActiveSchedule: retentionCandidateFact(
      candidate,
      'hasActiveSchedule',
    ),
    hasSnapshot: retentionCandidateFact(candidate, 'hasSnapshot'),
    hasPendingDelivery: retentionCandidateFact(
      candidate,
      'hasPendingDelivery',
    ),
    hasBootstrapEvidence: retentionCandidateFact(
      candidate,
      'hasBootstrapEvidence',
    ),
    hasFailedBootstrap: retentionCandidateFact(
      candidate,
      'hasFailedBootstrap',
    ),
    hasActiveBootstrapReview: retentionCandidateFact(
      candidate,
      'hasActiveBootstrapReview',
    ),
    hasSuccessfulBootstrap: retentionCandidateFact(
      candidate,
      'hasSuccessfulBootstrap',
    ),
  };
}

function retentionCandidateFact(
  candidate: RetentionCandidateRow,
  key: string,
): unknown {
  if (Object.hasOwn(candidate, key)) return candidate[key];
  const normalizedKey = key.toLowerCase();
  return Object.hasOwn(candidate, normalizedKey)
    ? candidate[normalizedKey]
    : undefined;
}

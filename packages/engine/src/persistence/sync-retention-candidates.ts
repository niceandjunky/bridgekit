// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type {
  EngineTarRetentionCandidate,
  EngineSyncRunRetentionCandidate,
  EngineSyncSnapshotRetentionCandidate,
} from './engine-retention.js';
import {
  classifyEngineSyncHistory,
} from './engine-sync-history-transition.js';

type RetentionCandidateRow =
  & { readonly id: string }
  & Record<string, unknown>;

const tarRetentionCandidateSchema = retentionCandidateSchema({
  id: z.string(),
  expired: z.unknown().optional(),
  hasPendingDelivery: z.unknown().optional(),
  syncHistory: z.unknown().optional(),
  isCurrent: z.unknown().optional(),
  isFailedRecoverable: z.unknown().optional(),
  isActiveReview: z.unknown().optional(),
  isActivating: z.unknown().optional(),
  isSuccessful: z.unknown().optional(),
});

const syncSnapshotRetentionCandidateSchema = retentionCandidateSchema({
  id: z.string(),
  expired: z.unknown().optional(),
  hasNewerSuccessfulSnapshot: z.unknown().optional(),
  isRunning: z.unknown().optional(),
  hasPendingDelivery: z.unknown().optional(),
  hasActiveRun: z.unknown().optional(),
  hasOpenReview: z.unknown().optional(),
  hasBootstrapEvidence: z.unknown().optional(),
  hasFailedBootstrap: z.unknown().optional(),
  hasActiveBootstrapReview: z.unknown().optional(),
  hasSuccessfulBootstrap: z.unknown().optional(),
  hasOpenBootstrapReview: z.unknown().optional(),
  hasActiveSchedule: z.unknown().optional(),
  hasDesiredProjectionReference: z.unknown().optional(),
});

const syncRunRetentionCandidateSchema = retentionCandidateSchema({
  id: z.string(),
  expired: z.unknown().optional(),
  hasActiveSchedule: z.unknown().optional(),
  hasSnapshot: z.unknown().optional(),
  hasPendingDelivery: z.unknown().optional(),
  hasBootstrapEvidence: z.unknown().optional(),
  hasFailedBootstrap: z.unknown().optional(),
  hasActiveBootstrapReview: z.unknown().optional(),
  hasSuccessfulBootstrap: z.unknown().optional(),
});

const retentionFlagSchema = z.union([
  z.boolean(),
  z.literal(0),
  z.literal(1),
  z.literal('0'),
  z.literal('1'),
  z.literal('true'),
  z.literal('false'),
]).transform((value) =>
  value === true || value === 1 || value === '1' || value === 'true'
);

export function normalizeTarRetentionCandidate(
  candidate: RetentionCandidateRow,
): EngineTarRetentionCandidate {
  const normalized = tarRetentionCandidateSchema.parse(candidate);
  const syncHistoryFacts = [
    'isCurrent',
    'isFailedRecoverable',
    'isActiveReview',
    'isActivating',
    'isSuccessful',
  ] as const;
  const syncHistoryInput = Object.hasOwn(normalized, 'syncHistory')
    ? normalized.syncHistory
    : undefined;
  if (syncHistoryInput !== undefined) {
    return {
      id: normalized.id,
      expired: normalized.expired,
      hasPendingDelivery: normalized.hasPendingDelivery,
      syncHistory: syncHistoryInput as EngineTarRetentionCandidate['syncHistory'],
    };
  }
  if (syncHistoryFacts.some((fact) =>
    !Object.hasOwn(normalized, fact)
  )) return {
    id: normalized.id,
    expired: normalized.expired,
    hasPendingDelivery: normalized.hasPendingDelivery,
  };
  const allFactsNormalized = syncHistoryFacts.every((fact) =>
    typeof normalized[fact] === 'boolean'
  );
  if (!allFactsNormalized) return {
    id: normalized.id,
    expired: normalized.expired,
    hasPendingDelivery: normalized.hasPendingDelivery,
  };
  return {
    id: normalized.id,
    expired: normalized.expired,
    hasPendingDelivery: normalized.hasPendingDelivery,
    syncHistory: classifyEngineSyncHistory({
      current: normalized.isCurrent as boolean,
      failedRecoverable: normalized.isFailedRecoverable as boolean,
      activeReview: normalized.isActiveReview as boolean,
      activating: normalized.isActivating as boolean,
      successful: normalized.isSuccessful as boolean,
    }),
  };
}

export function normalizeSyncSnapshotRetentionCandidate(
  candidate: RetentionCandidateRow,
): EngineSyncSnapshotRetentionCandidate {
  return syncSnapshotRetentionCandidateSchema.parse(candidate);
}

export function normalizeSyncRunRetentionCandidate(
  candidate: RetentionCandidateRow,
): EngineSyncRunRetentionCandidate {
  return syncRunRetentionCandidateSchema.parse(candidate);
}

function retentionCandidateSchema<Shape extends z.ZodRawShape>(
  shape: Shape,
) {
  return z.preprocess((value) => {
    const parsed = z.record(z.string(), z.unknown()).safeParse(value);
    if (!parsed.success) return value;
    const candidate = { ...parsed.data };
    for (const key of Object.keys(shape)) {
      if (key === 'id') continue;
      const normalizedKey = key.toLowerCase();
      if (
        !Object.hasOwn(candidate, key) &&
        Object.hasOwn(candidate, normalizedKey)
      ) {
        candidate[key] = candidate[normalizedKey];
      }
      if (
        normalizedKey !== key &&
        Object.hasOwn(candidate, normalizedKey)
      ) {
        delete candidate[normalizedKey];
      }
      if (!Object.hasOwn(candidate, key)) continue;
      const normalizedFlag = retentionFlagSchema.safeParse(candidate[key]);
      if (normalizedFlag.success) candidate[key] = normalizedFlag.data;
    }
    return candidate;
  }, z.object(shape).passthrough());
}

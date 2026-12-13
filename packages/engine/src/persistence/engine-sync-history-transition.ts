// SPDX-License-Identifier: Apache-2.0

export interface EngineSyncHistoryFacts {
  readonly current?: boolean;
  readonly failedRecoverable?: boolean;
  readonly historical?: boolean;
  readonly activeReview?: boolean;
  readonly activating?: boolean;
  readonly successful?: boolean;
}

export type EngineSyncHistoryClassification =
  | 'CURRENT'
  | 'FAILED_RECOVERABLE'
  | 'HISTORICAL'
  | 'ACTIVE_REVIEW'
  | 'ACTIVATING'
  | 'SUCCESSFUL';

export interface EngineSyncHistorySemantics {
  readonly classification: EngineSyncHistoryClassification;
  readonly protected: boolean;
}

export function engineSyncHistoryFact(
  row: Readonly<Record<string, unknown>>,
  key: string,
): boolean {
  const value = row[key] ?? row[key.toLowerCase()];
  return value === true || value === 1 || value === '1' || value === 'true';
}

export function classifyEngineSyncHistory(
  facts: EngineSyncHistoryFacts,
): EngineSyncHistorySemantics {
  if (facts.activeReview) {
    return { classification: 'ACTIVE_REVIEW', protected: true };
  }
  if (facts.activating) {
    return { classification: 'ACTIVATING', protected: true };
  }
  if (facts.failedRecoverable) {
    return { classification: 'FAILED_RECOVERABLE', protected: true };
  }
  if (facts.current) {
    return { classification: 'CURRENT', protected: true };
  }
  if (facts.successful) {
    return { classification: 'SUCCESSFUL', protected: true };
  }
  return { classification: 'HISTORICAL', protected: false };
}

function hasActivatingEngineSyncBootstrapHistory(
  row: Readonly<Record<string, unknown>>,
): boolean {
  return engineSyncHistoryFact(row, 'hasBootstrapEvidence') &&
    !engineSyncHistoryFact(row, 'hasFailedBootstrap') &&
    !engineSyncHistoryFact(row, 'hasActiveBootstrapReview') &&
    !engineSyncHistoryFact(row, 'hasSuccessfulBootstrap');
}

export function classifyEngineTarSyncHistory(
  row: Readonly<Record<string, unknown>>,
): EngineSyncHistorySemantics {
  return classifyEngineSyncHistory({
    current:
      engineSyncHistoryFact(row, 'hasActiveRun') ||
      engineSyncHistoryFact(row, 'hasSnapshot'),
    failedRecoverable:
      engineSyncHistoryFact(row, 'hasPendingDelivery') ||
      engineSyncHistoryFact(row, 'hasFailedBootstrap'),
    activeReview:
      engineSyncHistoryFact(row, 'hasActiveBootstrapReview'),
    activating: hasActivatingEngineSyncBootstrapHistory(row),
    successful:
      engineSyncHistoryFact(row, 'hasSuccessfulBootstrap'),
    historical:
      !engineSyncHistoryFact(row, 'hasActiveRun') &&
      !engineSyncHistoryFact(row, 'hasSnapshot') &&
      !engineSyncHistoryFact(row, 'hasBootstrapEvidence'),
  });
}

export function classifyEngineSyncSnapshotHistory(
  row: Readonly<Record<string, unknown>>,
): EngineSyncHistorySemantics {
  return classifyEngineSyncHistory({
    current:
      engineSyncHistoryFact(row, 'isRunning') ||
      engineSyncHistoryFact(row, 'hasActiveRun') ||
      engineSyncHistoryFact(row, 'hasActiveSchedule') ||
      engineSyncHistoryFact(row, 'hasDesiredProjectionReference'),
    failedRecoverable:
      engineSyncHistoryFact(row, 'hasPendingDelivery') ||
      engineSyncHistoryFact(row, 'hasFailedBootstrap'),
    activeReview:
      engineSyncHistoryFact(row, 'hasOpenReview') ||
      engineSyncHistoryFact(row, 'hasOpenBootstrapReview') ||
      engineSyncHistoryFact(row, 'hasActiveBootstrapReview'),
    activating: hasActivatingEngineSyncBootstrapHistory(row),
    successful:
      engineSyncHistoryFact(row, 'hasSuccessfulBootstrap'),
    historical:
      engineSyncHistoryFact(row, 'hasNewerSuccessfulSnapshot'),
  });
}

export function classifyEngineSyncRunHistory(
  row: Readonly<Record<string, unknown>>,
): EngineSyncHistorySemantics {
  const hasBootstrapEvidence =
    engineSyncHistoryFact(row, 'hasBootstrapEvidence');
  return classifyEngineSyncHistory({
    current:
      engineSyncHistoryFact(row, 'hasActiveSchedule') ||
      engineSyncHistoryFact(row, 'hasSnapshot'),
    failedRecoverable:
      engineSyncHistoryFact(row, 'hasPendingDelivery') ||
      engineSyncHistoryFact(row, 'hasFailedBootstrap'),
    activeReview:
      engineSyncHistoryFact(row, 'hasActiveBootstrapReview'),
    activating: hasActivatingEngineSyncBootstrapHistory(row),
    successful:
      engineSyncHistoryFact(row, 'hasSuccessfulBootstrap'),
    historical:
      !engineSyncHistoryFact(row, 'hasActiveSchedule') &&
      !engineSyncHistoryFact(row, 'hasSnapshot') &&
      !engineSyncHistoryFact(row, 'hasPendingDelivery') &&
      !hasBootstrapEvidence,
  });
}

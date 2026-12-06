// SPDX-License-Identifier: Apache-2.0
import type {
  PersistedSyncLog,
  SyncPersistenceContributionEffect,
} from '@niceandjunky/bridgekit-engine';

export function markSyncLogsStateEffect(
  logs: readonly PersistedSyncLog[],
  state: 'MAPPED' | 'PENDING_MANUAL_REVIEW' | 'UNMAPPED',
): Extract<
  SyncPersistenceContributionEffect,
  { effect: 'markSyncLogsState' }
> {
  return {
    effect: 'markSyncLogsState',
    logs,
    state,
  };
}

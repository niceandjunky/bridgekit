// SPDX-License-Identifier: Apache-2.0
import type {
  MarkSyncLogsStateCommand,
  PersistedSyncLog,
} from '@niceandjunky/bridgekit-engine';

export function markSyncLogsStateEffect(
  logs: readonly PersistedSyncLog[],
  state: 'MAPPED' | 'PENDING_MANUAL_REVIEW' | 'UNMAPPED',
): MarkSyncLogsStateCommand {
  return {
    kind: 'MARK_SYNC_LOGS_STATE',
    logs,
    state,
  };
}

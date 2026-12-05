// SPDX-License-Identifier: Apache-2.0
import type {
  SyncPersistenceCommand,
  SyncPersistenceModule,
} from '../../src/contracts/sync-persistence.js';

export function executeSyncPersistenceTestCommand(
  sync: SyncPersistenceModule,
  command: SyncPersistenceCommand,
): unknown {
  const { kind, ...input } = command;
  switch (kind) {
    case 'BEGIN_BOOTSTRAP':
      return sync.beginBootstrap(input);
    case 'COMPLETE_BOOTSTRAP':
      return sync.completeBootstrap(input);
    case 'FAIL_BOOTSTRAP':
      return sync.failBootstrap(input);
    case 'ACTIVATE_BOOTSTRAP':
      return sync.activateBootstrap(input);
    case 'REFRESH_BOOTSTRAP':
      return sync.refreshBootstrap(input);
    case 'RECORD_DESIRE_OBSERVATION':
      return sync.observeDesire(command.observation);
    case 'RECORD_SYNC_ACTION_SET':
      return sync.recordActionSet(
        command.transactionId,
        command.actions,
      );
    default:
      throw new Error(`Unsupported Sync persistence test command ${kind}`);
  }
}

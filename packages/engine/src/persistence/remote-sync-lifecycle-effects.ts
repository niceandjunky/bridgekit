// SPDX-License-Identifier: Apache-2.0
import type {
  RemoteAppPersistenceExecutionHost,
  RemoteAppPersistenceSyncLifecycleEffects,
  RemoteSyncRunLeaseState,
} from './remote-app-persistence-execution-contract.js';
import type {
  RemoteSyncPersistenceReadStatement,
  RemoteSyncPersistenceWriteStatement,
} from './remote-sync-persistence-statements.js';

type SyncStatementExecutor = {
  <Row extends Record<string, unknown> = Record<string, unknown>>(
    host: RemoteAppPersistenceExecutionHost,
    operation:
      | RemoteSyncPersistenceReadStatement
      | RemoteSyncPersistenceWriteStatement,
    parameters: readonly unknown[],
  ): Promise<{ rows: Row[]; affectedRows: number }>;
};

export function createRemoteSyncLifecycleEffects(
  execute: SyncStatementExecutor,
): RemoteAppPersistenceSyncLifecycleEffects {
  return {
    async loadRunForUpdate(host, syncRunId) {
      return (await execute<RemoteSyncRunLeaseState>(
        host,
        'selectSyncRunsByIdForUpdate',
        [syncRunId],
      )).rows[0];
    },
    async updateRunPhase(host, input) {
      return (await execute(
        host,
        'updateSyncRunsSetPhaseByIdAndLeaseOwner',
        [
          input.phase,
          input.syncRunId,
          input.leaseOwner,
          input.leaseFenceAt ?? null,
          input.leaseFenceAt ?? null,
        ],
      )).affectedRows;
    },
  };
}

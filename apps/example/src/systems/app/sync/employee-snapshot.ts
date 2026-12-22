// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type {
  PollingRecord,
  PollingCheckpoint,
  PollingPage,
  SyncPersistenceModule,
} from '@niceandjunky/bridgekit-engine';

export interface EmployeeSnapshotSource {
  listEmployees():
    | readonly Record<string, unknown>[]
    | Promise<readonly Record<string, unknown>[]>;
}

export interface EmployeeSnapshotPersistence
{
  readonly sync: Pick<SyncPersistenceModule, 'acquirePolling'>;
}

export interface PollEmployeeSnapshotOptions {
  appDatabase: EmployeeSnapshotPersistence;
  source: EmployeeSnapshotSource;
  systemId: string;
  systemName: string;
  connectionType: string;
  entityId: string;
  syncRunId: string;
  failureName: string;
  emptySnapshotMessage: string;
  allowEmptySnapshot?: boolean;
  preserveMappings?: boolean;
  mapRecords(rows: readonly Record<string, unknown>[]): PollingRecord[];
  loadPage?(
    checkpoint?: PollingCheckpoint,
  ): Promise<PollingPage>;
}

export interface EmployeeSnapshotResult {
  pollingRunId: string;
  recordCount: number;
}

export async function pollEmployeeSnapshot(
  options: PollEmployeeSnapshotOptions,
): Promise<EmployeeSnapshotResult> {
  const pollingRunId = createHash('sha256')
    .update(`${options.systemId}\u0000${options.entityId}\u0000${options.syncRunId}`)
    .digest('hex');
  const published = await options.appDatabase.sync.acquirePolling({
    pollingRunId,
    system: {
        id: options.systemId,
        name: options.systemName,
        connectionType: options.connectionType,
    },
    entity: {
        id: options.entityId,
        name: 'Employee',
        schema: {
          identifierFields: ['employeeId', 'email'],
          externalIdField: 'id',
        },
    },
    syncRunId: options.syncRunId,
    failureName: options.failureName,
    emptySnapshotMessage: options.emptySnapshotMessage,
    ...(options.allowEmptySnapshot === undefined
      ? {}
      : { allowEmptySnapshot: options.allowEmptySnapshot }),
    ...(options.preserveMappings === undefined
      ? {}
      : { preserveMappings: options.preserveMappings }),
    loadRecords: async () => {
    const rows = await options.source.listEmployees();
      return options.mapRecords(rows);
    },
    ...(options.loadPage === undefined
      ? {}
      : { loadPage: options.loadPage }),
  });
  return {
    pollingRunId: published.occurrenceId,
    recordCount: published.recordCount,
  };
}

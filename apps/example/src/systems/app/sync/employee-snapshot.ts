// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import type {
  PollingRecord,
  SyncPersistenceModule,
} from '@niceandjunky/bridgekit-engine';

export interface EmployeeSnapshotSource {
  listEmployees():
    | readonly Record<string, unknown>[]
    | Promise<readonly Record<string, unknown>[]>;
}

export interface EmployeeSnapshotPersistence {
  readonly open: boolean;
  readonly sync: SyncPersistenceModule;
  getCompletedPollingRun(
    systemId: string,
    entityId: string,
    syncRunId: string,
  ): { pollingRunId: string; recordCount: number } | undefined;
  ensurePollingEntities(
    system: { id: string; name: string; connectionType: string },
    entity: {
      id: string;
      name: string;
      schema: Record<string, unknown>;
    },
  ): void;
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
}

export interface EmployeeSnapshotResult {
  pollingRunId: string;
  recordCount: number;
}

export async function pollEmployeeSnapshot(
  options: PollEmployeeSnapshotOptions,
): Promise<EmployeeSnapshotResult> {
  const pollingRunId = randomUUID();
  try {
    if (!options.appDatabase.open) {
      throw new Error('APP database is unavailable');
    }
    const completed = options.appDatabase.getCompletedPollingRun(
      options.systemId,
      options.entityId,
      options.syncRunId,
    );
    if (completed !== undefined) {
      return completed;
    }
    options.appDatabase.ensurePollingEntities(
      {
        id: options.systemId,
        name: options.systemName,
        connectionType: options.connectionType,
      },
      {
        id: options.entityId,
        name: 'Employee',
        schema: {
          identifierFields: ['employeeId', 'email'],
          externalIdField: 'id',
        },
      },
    );
    options.appDatabase.sync.execute({
      kind: 'BEGIN_POLLING',
      pollingRunId,
      systemId: options.systemId,
      entityId: options.entityId,
    });
    const rows = await options.source.listEmployees();
    if (rows.length === 0 && options.allowEmptySnapshot !== true) {
      throw new Error(options.emptySnapshotMessage);
    }
    const records = options.mapRecords(rows);
    const published =
    options.appDatabase.sync.execute({
      kind: 'COMPLETE_POLLING',
      pollingRunId,
      systemId: options.systemId,
      entityId: options.entityId,
      syncRunId: options.syncRunId,
      records,
      ...(options.preserveMappings === undefined
        ? {}
        : { options: { preserveMappings: options.preserveMappings } }),
    });
    return {
    pollingRunId: published.occurrenceId,
      recordCount: records.length,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.appDatabase.open) {
      try {
        options.appDatabase.sync.execute({
          kind: 'FAIL_POLLING',
          pollingRunId,
          message: `${options.failureName}: ${message}`,
        });
      } catch (loggingError) {
        const loggingMessage =
          loggingError instanceof Error
            ? loggingError.message
            : String(loggingError);
        throw new Error(
          `${options.failureName}: ${message}; ` +
            `polling failure logging failed: ${loggingMessage}`,
          { cause: loggingError },
        );
      }
    }
    throw new Error(`${options.failureName}: ${message}`, { cause: error });
  }
}

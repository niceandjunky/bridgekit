// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import type {
  PollingPersistence,
  PollingRecord,
} from '../../../engine/contracts/polling-persistence.js';

export interface EmployeeSnapshotSource {
  listEmployees():
    | readonly Record<string, unknown>[]
    | Promise<readonly Record<string, unknown>[]>;
}

export interface PollEmployeeSnapshotOptions {
  appDatabase: PollingPersistence;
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
    options.appDatabase.beginPollingRun(
      pollingRunId,
      options.systemId,
      options.entityId,
    );
    const rows = await options.source.listEmployees();
    if (rows.length === 0 && options.allowEmptySnapshot !== true) {
      throw new Error(options.emptySnapshotMessage);
    }
    const records = options.mapRecords(rows);
    const publishedPollingRunId =
      options.appDatabase.completePollingRun(
      pollingRunId,
      options.systemId,
      options.entityId,
      options.syncRunId,
      records,
      { preserveMappings: options.preserveMappings },
    );
    return {
      pollingRunId: publishedPollingRunId,
      recordCount: records.length,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.appDatabase.open) {
      try {
        options.appDatabase.failPollingRun(
          pollingRunId,
          `${options.failureName}: ${message}`,
        );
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

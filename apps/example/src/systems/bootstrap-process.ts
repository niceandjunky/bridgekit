// SPDX-License-Identifier: Apache-2.0
import type {
  SyncBootstrapPersistence,
  SyncBootstrapRefreshProcess,
  SystemConnections,
} from '@niceandjunky/bridgekit-engine';
import { HttpLearningEmployeeSource } from '../drivers/cornerstone/learning-employee-source.js';
import { SqliteHrEmployeeSnapshotSource } from '../drivers/sqlite/hr-employee-snapshot-source.js';
import { SqliteLearningEmployeeSnapshotSource } from '../drivers/sqlite/learning-employee-snapshot-source.js';
import { runEmployeeBootstrap } from './app/sync/employee-bootstrap.js';
import {
  getPersonEmployeeRegistry,
} from './contracts/person-employee.registry.js';

const PROCESS_NAME = 'hr-employees-learning';

export async function processSyncBootstrap(
  database: SyncBootstrapPersistence,
  connections: SystemConnections,
): Promise<void> {
  const previous = database.getLatestSyncBootstrapRun(
    PROCESS_NAME,
  );
  if (previous?.status === 'AWAITING_REVIEW' ||
      previous?.status === 'AWAITING_ACTIVATION' ||
      previous?.status === 'SUCCESS') {
    return;
  }

  const hr = connections.hr;
  const learning = connections.learning;
  if (hr === undefined || learning === undefined) return;
  if (hr.type !== 'sqlite') {
    throw new Error(
      'hr-employees-learning Bootstrap requires a sqlite HR source',
    );
  }

  await runEmployeeBootstrap({
    appDatabase: database,
    hrEmployeeSource: new SqliteHrEmployeeSnapshotSource(hr.connectionString),
    learningEmployeeSource:
      learning.type === 'api'
        ? new HttpLearningEmployeeSource({
            baseUrl: learning.apiUrl,
            token: learning.apiToken,
          })
        : new SqliteLearningEmployeeSnapshotSource(
            learning.connectionString,
          ),
    ...(previous === undefined
      ? {}
      : {
          bootstrapRunId: previous.id,
          syncRunId: previous.syncRunId,
        }),
    allowEmptySnapshot: process.env.MOCK_OUTBOUND === 'true',
  });
}

export function createSyncBootstrapRefreshProcess(
  database: SyncBootstrapPersistence,
  connections: SystemConnections,
): SyncBootstrapRefreshProcess {
  return {
    processName: PROCESS_NAME,
    refresh: async (input) => {
      const hrEmployeeSource = input.snapshot === 'source'
        ? createHrEmployeeSource(connections)
        : {
            listEmployees: (): readonly Record<string, unknown>[] => {
              throw new Error('HR should not be repolled by a target refresh');
            },
          };
      const learningEmployeeSource = input.snapshot === 'target'
        ? createLearningEmployeeSource(connections)
        : {
            listEmployees: (): readonly Record<string, unknown>[] => {
              throw new Error(
                'Learning should not be repolled by a source refresh',
              );
            },
          };
      return runEmployeeBootstrap({
        appDatabase: database,
        hrEmployeeSource,
        learningEmployeeSource,
        contractRegistry: getPersonEmployeeRegistry(),
        processName: PROCESS_NAME,
        bootstrapRunId: input.bootstrapRunId,
        refreshSnapshot: input.snapshot,
        allowEmptySnapshot: process.env.MOCK_OUTBOUND === 'true',
      });
    },
  };
}

function createHrEmployeeSource(
  connections: SystemConnections,
): SqliteHrEmployeeSnapshotSource {
  const hr = connections.hr;
  if (hr === undefined) {
    throw new Error(
      'HR_CONNECTION_TYPE must configure the HR snapshot for source refresh',
    );
  }
  if (hr.type !== 'sqlite') {
    throw new Error(
      'hr-employees-learning source refresh requires a sqlite HR source',
    );
  }
  return new SqliteHrEmployeeSnapshotSource(hr.connectionString);
}

function createLearningEmployeeSource(
  connections: SystemConnections,
) {
  const learning = connections.learning;
  if (learning === undefined) {
    throw new Error(
      'LEARNING_CONNECTION_TYPE must configure Learning for target refresh',
    );
  }
  return learning.type === 'api'
    ? new HttpLearningEmployeeSource({
        baseUrl: learning.apiUrl,
        token: learning.apiToken,
      })
    : new SqliteLearningEmployeeSnapshotSource(
        learning.connectionString,
      );
}

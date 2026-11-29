// SPDX-License-Identifier: Apache-2.0
import type { SystemConnections } from '../engine/contracts/action-delivery-driver.js';
import type { SyncBootstrapPersistence } from '../engine/contracts/sync-persistence.js';
import { HttpLearningEmployeeSource } from '../drivers/cornerstone/learning-employee-source.js';
import { SqliteHrEmployeeSnapshotSource } from '../drivers/sqlite/hr-employee-snapshot-source.js';
import { SqliteLearningEmployeeSnapshotSource } from '../drivers/sqlite/learning-employee-snapshot-source.js';
import { runEmployeeBootstrap } from './app/sync/employee-bootstrap.js';

export async function processSyncBootstrap(
  database: SyncBootstrapPersistence,
  connections: SystemConnections,
): Promise<void> {
  const previous = database.getLatestSyncBootstrapRun(
    'hr-employees-learning',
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

// SPDX-License-Identifier: Apache-2.0
import type { SystemConnections } from '../../../engine/contracts/action-delivery-driver.js';
import type { DatabaseConnection } from '../../../engine/persistence/database.js';
import { HttpLearningEmployeeSource } from '../../../drivers/cornerstone/learning-employee-source.js';
import { SqliteEmployeeSnapshotSource } from '../../../drivers/sqlite/employee-snapshot-source.js';
import { runEmployeeBootstrap } from './employee-bootstrap.js';

export async function processSyncBootstrap(
  database: DatabaseConnection,
  connections: SystemConnections,
): Promise<void> {
  const previous = database.prepare(`
    SELECT id, sync_run_id, status
    FROM sync_bootstrap_runs
    WHERE process_name = 'hr-employees-learning'
    ORDER BY started_at DESC, rowid DESC
    LIMIT 1
  `).get() as
    | {
        id: string;
        sync_run_id: string;
        status: 'BOOTSTRAPPING' | 'AWAITING_REVIEW' | 'SUCCESS' | 'FAILED';
      }
    | undefined;
  if (previous?.status === 'AWAITING_REVIEW' ||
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
    hrEmployeeSource: new SqliteEmployeeSnapshotSource(hr.connectionString),
    learningEmployeeSource:
      learning.type === 'api'
        ? new HttpLearningEmployeeSource({
            baseUrl: learning.apiUrl,
            token: learning.apiToken,
          })
        : new SqliteEmployeeSnapshotSource(learning.connectionString),
    ...(previous === undefined
      ? {}
      : {
          bootstrapRunId: previous.id,
          syncRunId: previous.sync_run_id,
        }),
  });
}

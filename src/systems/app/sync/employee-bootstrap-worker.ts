// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import type { SystemConnections } from '../../../engine/contracts/action-delivery-driver.js';
import type { DatabaseConnection } from '../../../engine/persistence/database.js';
import { HttpLearningEmployeeSource } from '../../../drivers/cornerstone/learning-employee-source.js';
import { runEmployeeBootstrap } from './employee-bootstrap.js';

export async function processSyncBootstrap(
  database: DatabaseConnection,
  connections: SystemConnections,
): Promise<void> {
  const active = database.prepare(`
    SELECT 1
    FROM sync_bootstrap_runs
    WHERE process_name = 'hr-employees-learning'
      AND status IN ('BOOTSTRAPPING', 'AWAITING_REVIEW', 'SUCCESS')
    LIMIT 1
  `).get();
  if (active !== undefined) return;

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
    hrEmployeeSource: createSqliteEmployeeSource(hr.connectionString),
    learningEmployeeSource:
      learning.type === 'api'
        ? new HttpLearningEmployeeSource({
            baseUrl: learning.apiUrl,
            token: learning.apiToken,
          })
        : createSqliteEmployeeSource(learning.connectionString),
  });
}

function createSqliteEmployeeSource(connectionString: string) {
  return {
    listEmployees(): readonly Record<string, unknown>[] {
      const database = new Database(connectionString, { readonly: true });
      try {
        return database.prepare(
          'SELECT * FROM employees',
        ).all() as Array<Record<string, unknown>>;
      } finally {
        database.close();
      }
    },
  };
}

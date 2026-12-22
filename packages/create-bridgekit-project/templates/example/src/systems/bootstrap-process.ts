// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncSyncPersistenceConnection,
  DatabaseAdapterSession,
  SyncPersistenceContributionContext,
  SyncBootstrapRefreshProcess,
  SystemConnectionRuntimeContext,
  SystemConnections,
} from '@niceandjunky/bridgekit-engine';
import { HttpLearningEmployeeSource } from '../drivers/cornerstone/learning-employee-source.js';
import {
  SqliteHrEmployeePollingDriver,
} from '../drivers/sqlite/hr-employee-polling-driver.js';
import {
  createPollingDriverRegistry,
} from './hr/sync/polling-driver.js';
import type {
  PollingDriver,
} from './hr/sync/polling-driver.js';
import {
  DatabaseLearningEmployeeSnapshotSource,
} from '../drivers/sqlite/learning-employee-snapshot-source.js';
import { runEmployeeBootstrap } from './app/sync/employee-bootstrap.js';
import {
  getPersonEmployeeRegistry,
} from './contracts/person-employee.registry.js';
import {
  requireSystemDatabaseSession,
  withSystemDatabaseSessions,
} from './system-database-sessions.js';

const PROCESS_NAME = 'hr-employees-learning';

export async function processSyncBootstrap(
  database: AsyncSyncPersistenceConnection,
  connections: SystemConnections,
  processName = PROCESS_NAME,
  runtimeContext?: SystemConnectionRuntimeContext,
): Promise<void> {
  if (processName !== PROCESS_NAME) return;
  await withSystemDatabaseSessions(
    connections,
    runtimeContext?.databaseSessions,
    async (sessions) => {
      const previous = await database.sync.getLatestBootstrapRun(
        processName,
      );
      const hr = connections.hr;
      const learning = connections.learning;
      if (hr === undefined || learning === undefined) return;
      if (hr.type === 'api') {
        throw new Error(
          'hr-employees-learning Bootstrap requires a database HR source',
        );
      }

      await runEmployeeBootstrap({
        appDatabase: database,
        sourceConnectionType: hr.type,
        targetConnectionType: learning.type,
        hrPollingDriver: resolveSqliteHrPollingDriver(
          requireSystemDatabaseSession(sessions, 'hr', hr),
        ),
        learningEmployeeSource:
          learning.type === 'api'
            ? new HttpLearningEmployeeSource({
                baseUrl: learning.apiUrl,
                token: learning.apiToken,
              })
            : new DatabaseLearningEmployeeSnapshotSource(
                requireSystemDatabaseSession(
                  sessions,
                  'learning',
                  learning,
                ),
              ),
        ...(previous === undefined
          ? {}
          : {
              bootstrapRunId: previous.id,
              syncRunId: previous.syncRunId,
            }),
        skipWhenIneligible: true,
        allowEmptySnapshot: process.env.MOCK_OUTBOUND === 'true',
      });
    },
  );
}

export function createSyncBootstrapRefreshProcess(
  context: SyncPersistenceContributionContext,
  connections: SystemConnections,
  options: { mockOutbound?: boolean } = {},
): SyncBootstrapRefreshProcess {
  return {
    processName: PROCESS_NAME,
    refresh: async (input) => {
      if (options.mockOutbound === true) {
        throw new Error(
          'External bootstrap refresh is disabled in Mock Outbound Mode',
        );
      }
      return withSystemDatabaseSessions(
        connections,
        undefined,
        async (sessions) => {
          const snapshotSources = input.snapshot === 'source'
            ? {
                refreshSnapshot: 'source' as const,
                hrPollingDriver: createHrEmployeeSource(
                  connections,
                  sessions,
                ),
              }
            : {
                refreshSnapshot: 'target' as const,
                learningEmployeeSource: createLearningEmployeeSource(
                  connections,
                  sessions,
                ),
              };
          const inspection = await context.sync.inspectBootstrap({
            processName: PROCESS_NAME,
            bootstrapRunId: input.bootstrapRunId,
          });
          const report = await runEmployeeBootstrap({
            appDatabase: context,
            ...(connections.hr !== undefined
              && connections.hr.type !== 'api'
              ? { sourceConnectionType: connections.hr.type }
              : {}),
            ...(connections.learning !== undefined
              ? { targetConnectionType: connections.learning.type }
              : {}),
            contractRegistry: getPersonEmployeeRegistry(),
            processName: PROCESS_NAME,
            bootstrapRunId: input.bootstrapRunId,
            deferBootstrapLifecycle: true,
            allowEmptySnapshot: process.env.MOCK_OUTBOUND === 'true',
            ...snapshotSources,
          });
          return {
            ...report,
            syncRunId: inspection.syncRunId,
          };
        },
      );
    },
  };
}

function createHrEmployeeSource(
  connections: SystemConnections,
  sessions: Readonly<Record<string, DatabaseAdapterSession>>,
): PollingDriver {
  const hr = connections.hr;
  if (hr === undefined) {
    throw new Error(
      'HR_CONNECTION_TYPE must configure the HR snapshot for source refresh',
    );
  }
  if (hr.type === 'api') {
    throw new Error(
      'hr-employees-learning source refresh requires a database HR source',
    );
  }
  return resolveSqliteHrPollingDriver(
    requireSystemDatabaseSession(sessions, 'hr', hr),
  );
}

function resolveSqliteHrPollingDriver(
  session: DatabaseAdapterSession,
): PollingDriver {
  return createPollingDriverRegistry([{
    system: 'hr',
    connectionType: 'sqlite',
    driverId: 'sqlite',
    create: () => new SqliteHrEmployeePollingDriver(session),
  }]).resolve({
    system: 'hr',
    connectionType: 'sqlite',
    driverId: 'sqlite',
  });
}

function createLearningEmployeeSource(
  connections: SystemConnections,
  sessions: Readonly<Record<string, DatabaseAdapterSession>>,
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
    : new DatabaseLearningEmployeeSnapshotSource(
        requireSystemDatabaseSession(sessions, 'learning', learning),
      );
}

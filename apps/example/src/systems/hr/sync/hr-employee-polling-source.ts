// SPDX-License-Identifier: Apache-2.0
import {
  coreHrEmployeePollingDriverContribution,
} from '../../../drivers/core/hr-employee-polling-driver.js';
import {
  createSqliteHrEmployeePollingDriverContribution,
} from '../../../drivers/sqlite/hr-employee-polling-driver.js';
import {
  requireSystemDatabaseSession,
} from '../../system-database-sessions.js';
import type {
  DatabaseAdapterSession,
  SystemConnections,
} from '@niceandjunky/bridgekit-engine';
import {
  createPollingDriverRegistry,
  type PollingDriver,
  type PollingDriverFactoryContext,
} from './polling-driver.js';
import {
  pollHrEmployees,
  type PollHrEmployeesOptions,
  type PollHrEmployeesResult,
} from './employee-polling.js';
import type {
  EmployeeSnapshotPersistence,
} from '../../app/sync/employee-snapshot.js';

export interface ResolveHrEmployeePollingDriverOptions {
  readonly connections: SystemConnections;
  readonly databaseSessions?: Readonly<
    Record<string, DatabaseAdapterSession>
  >;
  readonly mockOutbound?: boolean;
}

export interface HrEmployeePollingContext {
  readonly syncRunId?: string;
  readonly allowEmptySnapshot?: boolean;
  readonly preserveMappings?: boolean;
}

export interface HrEmployeePollingSource {
  poll(
    context: HrEmployeePollingContext,
  ): Promise<PollHrEmployeesResult>;
}

export interface CreateHrEmployeePollingSourceOptions
  extends ResolveHrEmployeePollingDriverOptions {
  readonly appDatabase: EmployeeSnapshotPersistence;
}

export type PollHrEmployeeLifecycleOptions =
  Omit<PollHrEmployeesOptions, 'hrPollingDriver'> & {
  readonly hrPollingDriver?: PollingDriver;
  readonly hrEmployeePollingSource?: HrEmployeePollingSource;
};

export async function pollHrEmployeeLifecycle(
  options: PollHrEmployeeLifecycleOptions,
): Promise<PollHrEmployeesResult> {
  if (options.hrEmployeePollingSource !== undefined) {
    return options.hrEmployeePollingSource.poll({
      syncRunId: options.syncRunId,
      allowEmptySnapshot: options.allowEmptySnapshot,
      preserveMappings: options.preserveMappings,
    });
  }
  if (options.hrPollingDriver === undefined) {
    throw new Error('HR polling requires hrPollingDriver');
  }
  return pollHrEmployees({
    ...options,
    hrPollingDriver: options.hrPollingDriver,
  });
}

export function createHrEmployeePollingSource(
  options: CreateHrEmployeePollingSourceOptions,
): HrEmployeePollingSource {
  return createHrEmployeePollingSourceFromDriver(
    options,
    resolveHrEmployeePollingDriver(options),
  );
}

export function admitHrEmployeePollingSource(
  options: Omit<
    CreateHrEmployeePollingSourceOptions,
    'databaseSessions'
  >,
): HrEmployeePollingSource | undefined {
  const driver = admitHrEmployeePollingDriver(options);
  return driver === undefined
    ? undefined
    : createHrEmployeePollingSourceFromDriver(options, driver);
}

function createHrEmployeePollingSourceFromDriver(
  options: CreateHrEmployeePollingSourceOptions
    | Omit<CreateHrEmployeePollingSourceOptions, 'databaseSessions'>,
  driver: PollingDriver,
): HrEmployeePollingSource {
  const connection = options.connections.hr;
  return {
    poll: (context) => pollHrEmployees({
      appDatabase: options.appDatabase,
      hrPollingDriver: driver,
      connectionType: connection?.type === 'api' ? 'api' : 'sqlite',
      ...context,
    }),
  };
}

export function admitHrEmployeePollingDriver(
  options: Omit<
    ResolveHrEmployeePollingDriverOptions,
    'databaseSessions'
  >,
): PollingDriver | undefined {
  const connection = options.connections.hr;
  return connection === undefined || connection.type === 'sqlite'
    ? undefined
    : resolveHrEmployeePollingDriver(options);
}

export function resolveHrEmployeePollingDriver(
  options: ResolveHrEmployeePollingDriverOptions,
): PollingDriver {
  const connection = options.connections.hr;
  if (connection === undefined) {
    throw new Error('HR_CONNECTION_TYPE must configure the HR source');
  }
  if (connection.type !== 'sqlite' && connection.type !== 'api') {
    throw new Error(
      'HR_CONNECTION_TYPE must select either sqlite or api',
    );
  }
  const mockOutbound = options.mockOutbound
    ?? process.env.MOCK_OUTBOUND === 'true';
  if (connection.type === 'api' && mockOutbound) {
    throw new Error(
      'Core HR polling is unavailable in Mock Outbound Mode',
    );
  }

  const context: PollingDriverFactoryContext = {
    connection,
    mockOutbound,
  };
  const sqliteContribution = createSqliteHrEmployeePollingDriverContribution(
    connection.type === 'sqlite'
      ? requireSystemDatabaseSession(
          options.databaseSessions ?? {},
          'hr',
          connection,
        )
      : undefined,
  );
  const registry = createPollingDriverRegistry([
    sqliteContribution,
    coreHrEmployeePollingDriverContribution,
  ]);
  return registry.resolve(connection.type === 'sqlite'
    ? {
        system: 'hr',
        connectionType: 'sqlite',
        driverId: 'sqlite',
      }
    : {
        system: 'hr',
        connectionType: 'api',
        driverId: 'core-v2',
      }, context);
}

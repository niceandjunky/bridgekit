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
  PollingDriver,
  SystemConnections,
} from '@niceandjunky/bridgekit-engine';
import {
  createPollingDriverRegistry,
  type PollingDriverFactoryContext,
} from './polling-driver.js';

export interface ResolveHrEmployeePollingDriverOptions {
  readonly connections: SystemConnections;
  readonly databaseSessions?: Readonly<
    Record<string, DatabaseAdapterSession>
  >;
  readonly mockOutbound?: boolean;
}

export function admitHrEmployeePollingDriver(
  options: Omit<
    ResolveHrEmployeePollingDriverOptions,
    'databaseSessions'
  >,
): PollingDriver<Record<string, unknown>> | undefined {
  const connection = options.connections.hr;
  return connection === undefined || connection.type === 'sqlite'
    ? undefined
    : resolveHrEmployeePollingDriver(options);
}

export function resolveHrEmployeePollingDriver(
  options: ResolveHrEmployeePollingDriverOptions,
): PollingDriver<Record<string, unknown>> {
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

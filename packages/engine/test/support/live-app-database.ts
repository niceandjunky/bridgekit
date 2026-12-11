// SPDX-License-Identifier: Apache-2.0
import { createDatabaseAdapter } from '@niceandjunky/bridgekit-baseline';
import type {
  DatabaseSystemConnection,
} from '@niceandjunky/bridgekit-engine';
import {
  openAsyncAppPersistence,
  openReadOnlySyncBootstrapInspection,
  type AppPersistenceOptions,
} from '../../src/persistence/database.js';

export type TestAppDatabaseDriver =
  | 'sqlite'
  | 'postgres'
  | 'mysql'
  | 'mariadb';

export interface TestAppDatabaseCase {
  readonly driver: TestAppDatabaseDriver;
  readonly connection: string;
  readonly databaseConfiguration?: DatabaseSystemConnection;
}

const liveConnections = {
  postgres: process.env.TEST_POSTGRES_CONNECTION,
  mysql: process.env.TEST_MYSQL_CONNECTION,
  mariadb: process.env.TEST_MARIADB_CONNECTION,
} as const;

export function liveAppDatabaseUnavailableMessage(): string {
  return [
    'UNCONFIGURED: live Sync contract requires a server database.',
    'Configure a TEST_*_CONNECTION variable for a direct Vitest run, or',
    'Run: DATABASE_MATRIX_CONNECTION=<connection> ' +
      'node scripts/test-database-matrix.ts ' +
      '<postgres|mysql|mariadb>',
    'Required CI evidence: .github/workflows/database-contract.yml',
  ].join('\n');
}

export function liveAppDatabaseCases(): readonly TestAppDatabaseCase[] {
  return [
    ...(['postgres', 'mysql', 'mariadb'] as const).flatMap((driver) => {
      const connection = liveConnections[driver];
      if (connection === undefined || connection.trim() === '') return [];
      return [{
        driver,
        connection,
        databaseConfiguration: {
          type: driver,
          connectionString: connection,
          tls: {
            enabled: false,
            rejectUnauthorized: true,
          },
          pool: {
            maxConnections: 5,
            acquisitionTimeoutMs: 5000,
            idleTimeoutMs: 30000,
          },
        } satisfies DatabaseSystemConnection,
      }];
    }),
  ];
}

export function allAppDatabaseCases(): readonly TestAppDatabaseCase[] {
  return [{
    driver: 'sqlite',
    connection: ':memory:',
  }, ...liveAppDatabaseCases()];
}

export async function openTestAppPersistence(
  testCase: TestAppDatabaseCase,
  options: Pick<
    AppPersistenceOptions,
    'entityPersistence' | 'syncContributions'
  > = {},
) {
  return openAsyncAppPersistence({
    driver: testCase.driver,
    connection: testCase.connection,
    ...(testCase.databaseConfiguration === undefined
      ? {}
      : {
          databaseConfiguration: testCase.databaseConfiguration,
          sessionFactory: createDatabaseAdapter,
        }),
    ...options,
  });
}

export async function openTestReadOnlySyncPersistence(
  testCase: TestAppDatabaseCase,
) {
  return openReadOnlySyncBootstrapInspection({
    driver: testCase.driver,
    connection: testCase.connection,
    ...(testCase.databaseConfiguration === undefined
      ? {}
      : {
          databaseConfiguration: testCase.databaseConfiguration,
          sessionFactory: createDatabaseAdapter,
        }),
  });
}

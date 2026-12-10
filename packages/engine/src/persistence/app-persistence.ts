// SPDX-License-Identifier: Apache-2.0
import type { ContractRegistry } from '../contracts/host-contribution.js';
import { SyncBootstrapInspectionError } from '../contracts/sync-persistence.js';
import type { DatabaseSystemConnection } from '../contracts/action-delivery-driver.js';
import type {
  AppPersistenceOptions,
  AsyncAppPersistence,
  AsyncAppPersistenceSession,
  AsyncAppPersistenceSessionFactory,
  OpenedSyncPersistence,
  OpenSyncPersistenceOptions,
  SyncPersistenceContributionsProvider,
} from './app-persistence-contract.js';
import type { DatabaseConnection } from './sqlite-app-persistence.js';
import {
  openPostgresAppPersistence,
  openReadOnlyPostgresAppPersistence,
} from './postgres-app-persistence.js';
import {
  openMysqlAppPersistence,
  openReadOnlyMysqlAppPersistence,
} from './mysql-app-persistence.js';

export async function openAsyncAppPersistence(
  options: AppPersistenceOptions,
  contractRegistry?: ContractRegistry,
): Promise<AsyncAppPersistence & {
  readonly connection: DatabaseConnection | AsyncAppPersistence;
}> {
  if (options.driver === 'sqlite') {
    const { openSqliteAsyncAppPersistence } = await import(
      './sqlite-app-persistence.js'
    );
    return openSqliteAsyncAppPersistence(options, contractRegistry);
  }
  assertWritableDriver(options.driver);

  const session = await acquireRemoteSession(options);
  await validateSessionDialect(options.driver, session);
  const persistence = options.driver === 'postgres'
    ? await openPostgresAppPersistence(
        session,
        options.entityPersistence,
        contractRegistry,
        options.syncContributions,
      )
    : await openMysqlAppPersistence(
        session,
        options.entityPersistence,
        contractRegistry,
        options.syncContributions,
      );
  return Object.assign(persistence, { connection: persistence });
}

export async function openSyncPersistence(
  options: OpenSyncPersistenceOptions,
  contractRegistry?: ContractRegistry,
  syncContributions: SyncPersistenceContributionsProvider = {},
): Promise<OpenedSyncPersistence> {
  assertCurrentDriver(options.driver);

  if (options.readonly !== true) {
    const persistence = await openAsyncAppPersistence({
      driver: options.driver,
      connection: options.connection,
      entityPersistence: options.entityPersistence,
      syncContributions,
      databaseConfiguration: options.databaseConfiguration,
      session: options.session,
      sessionFactory: options.sessionFactory,
      sessionModule: options.sessionModule,
    }, contractRegistry);
    if (isAsyncAppPersistence(persistence.connection)) {
      return Object.assign(persistence.sync, {
        asynchronous: true as const,
        close: () => persistence.close(),
      });
    }
    return Object.assign(persistence.connection.sync, {
      close: () => persistence.close(),
    });
  }

  if (options.driver === 'sqlite') {
    const { openReadOnlySqliteSyncPersistence } = await import(
      './sqlite-app-persistence.js'
    );
    return openReadOnlySqliteSyncPersistence(options.connection);
  }

  const session = await acquireRemoteSession(options);
  await validateSessionDialect(options.driver, session);

  const persistence = options.driver === 'postgres'
    ? openReadOnlyPostgresAppPersistence(
        session,
        options.entityPersistence,
        syncContributions,
      )
    : openReadOnlyMysqlAppPersistence(
        session,
        options.entityPersistence,
        syncContributions,
      );
  return Object.assign(persistence.sync, {
    asynchronous: true as const,
    close: () => persistence.close(),
  });
}

async function acquireRemoteSession(
  options: AppPersistenceOptions | OpenSyncPersistenceOptions,
): Promise<AsyncAppPersistenceSession> {
  if (options.session !== undefined) {
    return options.session;
  }
  return createConfiguredDatabaseSession(
    options.databaseConfiguration ?? {
      type: options.driver,
      connectionString: options.connection,
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 5,
        acquisitionTimeoutMs: 5000,
        idleTimeoutMs: 30000,
      },
    },
    options.sessionFactory,
    options.sessionModule,
  );
}

async function createConfiguredDatabaseSession(
  connection: DatabaseSystemConnection,
  sessionFactory?: AsyncAppPersistenceSessionFactory,
  sessionModule?: string,
): Promise<AsyncAppPersistenceSession> {
  if (sessionFactory !== undefined) {
    return sessionFactory(connection);
  }
  if (sessionModule === undefined) {
    throw new Error(
      'PostgreSQL APP persistence requires a Baseline Database Session ' +
        'factory or module',
    );
  }
  const module = await import(sessionModule) as {
    createDatabaseAdapter?: AsyncAppPersistenceSessionFactory;
  };
  if (typeof module.createDatabaseAdapter !== 'function') {
    throw new Error(
      `Database Session module ${sessionModule} does not export ` +
        'createDatabaseAdapter',
    );
  }
  return module.createDatabaseAdapter(connection);
}

function assertCurrentDriver(
  driver: AppPersistenceOptions['driver'],
): asserts driver is 'sqlite' | 'postgres' | 'mysql' | 'mariadb' {
  if (
    driver !== 'sqlite' &&
    driver !== 'postgres' &&
    driver !== 'mysql' &&
    driver !== 'mariadb'
  ) {
    throw new SyncBootstrapInspectionError(
      `APP Database driver ${driver} is Planned; ` +
        'the only Current driver is sqlite',
    );
  }
}

function assertWritableDriver(
  driver: AppPersistenceOptions['driver'],
): asserts driver is 'postgres' | 'mysql' | 'mariadb' {
  if (
    driver !== 'postgres' &&
    driver !== 'mysql' &&
    driver !== 'mariadb'
  ) {
    throw new Error(
      `APP Database driver ${driver} is Planned; ` +
        'the only Current driver is sqlite',
    );
  }
}

async function validateSessionDialect(
  driver: 'postgres' | 'mysql' | 'mariadb',
  session: AsyncAppPersistenceSession,
): Promise<void> {
  const matches = driver === 'postgres'
    ? session.dialect === 'postgres'
    : session.dialect === 'mysql' || session.dialect === 'mariadb';
  if (matches) return;
  await session.close();
  throw new Error(
    `APP Database session dialect ${session.dialect} does not match ` +
      (driver === 'postgres'
        ? 'persistence driver postgres'
        : 'a MySQL-family persistence driver'),
  );
}

function isAsyncAppPersistence(
  persistence: DatabaseConnection | AsyncAppPersistence,
): persistence is AsyncAppPersistence {
  return persistence.driver !== 'sqlite';
}

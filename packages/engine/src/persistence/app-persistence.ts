// SPDX-License-Identifier: Apache-2.0
import type { ContractRegistry } from '../contracts/host-contribution.js';
import { SyncBootstrapInspectionError } from '../contracts/sync-persistence.js';
import type { DatabaseSystemConnection } from '../contracts/action-delivery-driver.js';
import type {
  AppPersistence,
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

export function initializeComposedAppPersistence(
  options: AppPersistenceOptions,
  contractRegistry: ContractRegistry | undefined,
  openSqlite: (
    connection: string,
    registry: ContractRegistry | undefined,
    entityPersistence: AppPersistenceOptions['entityPersistence'],
    syncContributions: AppPersistenceOptions['syncContributions'],
  ) => AppPersistence,
): AppPersistence {
  if (options.driver !== 'sqlite') {
    throw new Error(
      `APP Database Connection Type ${options.driver} is Current, but ` +
        'synchronous initialization supports only sqlite; use ' +
        'openAsyncAppPersistence for remote APP Databases',
    );
  }
  return openSqlite(
    options.connection,
    contractRegistry,
    options.entityPersistence,
    options.syncContributions,
  );
}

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
  try {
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
  } catch (error) {
    await closeSessionAfterSetupFailure(session, error);
  }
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
  let persistence;
  try {
    persistence = options.driver === 'postgres'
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
  } catch (error) {
    await closeSessionAfterSetupFailure(session, error);
  }
  return Object.assign(persistence.sync, {
    asynchronous: true as const,
    close: () => persistence.close(),
  });
}

export function openComposedReadOnlySyncBootstrapInspection<Result>(
  options: Pick<AppPersistenceOptions, 'driver' | 'connection'>,
  openSqlite: (
    options: Pick<AppPersistenceOptions, 'driver' | 'connection'>,
  ) => Result,
): Result {
  if (options.driver !== 'sqlite') {
    throw new SyncBootstrapInspectionError(
      `APP Database Connection Type ${options.driver} is Current, but ` +
        'read-only Sync Bootstrap inspection requires sqlite',
    );
  }
  return openSqlite(options);
}

async function acquireRemoteSession(
  options: AppPersistenceOptions | OpenSyncPersistenceOptions,
): Promise<AsyncAppPersistenceSession> {
  if (options.session !== undefined) {
    return options.session;
  }
  const connection = options.databaseConfiguration ?? {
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
    };
  if (connection.type !== options.driver) {
    throw new Error(
      `APP Database Connection Type ${connection.type} does not match ` +
        `selected Connection Type ${options.driver}`,
    );
  }
  return createConfiguredDatabaseSession(
    options.driver,
    connection,
    options.sessionFactory,
    options.sessionModule,
  );
}

async function createConfiguredDatabaseSession(
  driver: AppPersistenceOptions['driver'],
  connection: DatabaseSystemConnection,
  sessionFactory?: AsyncAppPersistenceSessionFactory,
  sessionModule?: string,
): Promise<AsyncAppPersistenceSession> {
  if (sessionFactory !== undefined) {
    return sessionFactory(connection);
  }
  if (sessionModule === undefined) {
    throw new Error(
      `APP Database Connection Type ${driver} is Current but requires a ` +
        'Baseline Database Session factory or module',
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
      `APP Database Connection Type ${driver} is not Current; Current APP ` +
        'Database Connection Types are sqlite, postgres, mysql, and mariadb',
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
      `APP Database Connection Type ${driver} is not Current; Current APP ` +
        'Database Connection Types are sqlite, postgres, mysql, and mariadb',
    );
  }
}

async function closeSessionAfterSetupFailure(
  session: AsyncAppPersistenceSession,
  setupError: unknown,
): Promise<never> {
  try {
    await session.close();
  } catch (cleanupError) {
    throw new AggregateError(
      [setupError, cleanupError],
      setupError instanceof Error
        ? setupError.message
        : 'APP Persistence setup failed',
      { cause: cleanupError },
    );
  }
  throw setupError;
}

function isAsyncAppPersistence(
  persistence: DatabaseConnection | AsyncAppPersistence,
): persistence is AsyncAppPersistence {
  return persistence.driver !== 'sqlite';
}

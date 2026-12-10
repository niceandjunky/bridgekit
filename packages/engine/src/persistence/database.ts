// SPDX-License-Identifier: Apache-2.0
import type { ContractRegistry } from '../contracts/host-contribution.js';
import { SyncBootstrapInspectionError } from '../contracts/sync-persistence.js';
import type { DatabaseSystemConnection } from '../contracts/action-delivery-driver.js';
import {
  initializeDatabase,
  openReadOnlySqliteSyncBootstrapInspection,
  openReadOnlySqliteSyncPersistence,
  openSqliteAsyncAppPersistence,
  type DatabaseConnection,
} from './sqlite-app-persistence.js';
import {
  openPostgresAppPersistence,
  openReadOnlyPostgresAppPersistence,
} from './postgres-app-persistence.js';
import {
  openMysqlAppPersistence,
  openReadOnlyMysqlAppPersistence,
} from './mysql-app-persistence.js';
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

export * from './sqlite-app-persistence.js';
export type {
  ActionDefinition,
  AppPersistence,
  AppPersistenceOptions,
  AsyncAppPersistence,
  AsyncAppPersistenceSession,
  AsyncAppPersistenceSessionFactory,
  AsyncAppPersistenceTransaction,
  AsyncPersistenceModule,
  CompleteSyncClaimCommand,
  DeliveryAttemptRecord,
  OpenedSyncPersistence,
  OpenSyncPersistenceOptions,
  PendingAction,
  PendingTrigger,
  PersistenceRunResult,
  PersistenceStatement,
  SetSyncProcessPhaseCommand,
  StoredResult,
  SyncObservability,
  SyncPersistenceContributionsProvider,
  TarPersistence,
} from './app-persistence-contract.js';
export { TriggerLogError } from './app-persistence-contract.js';

export function initializeAppPersistence(
  options: AppPersistenceOptions,
  contractRegistry?: ContractRegistry,
): AppPersistence {
  if (options.driver !== 'sqlite') {
    throw new Error(
      `APP Database driver ${options.driver} is Planned; the only Current driver is sqlite`,
    );
  }
  return initializeDatabase(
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
    return openSqliteAsyncAppPersistence(options, contractRegistry);
  }
  if (
    options.driver === 'postgres' ||
    options.driver === 'mysql' ||
    options.driver === 'mariadb'
  ) {
    const session = options.session ?? await createConfiguredDatabaseSession(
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
    const asynchronous = options.driver === 'postgres'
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
    return Object.assign(asynchronous, {
      connection: asynchronous,
    });
  }
  throw new Error(
    `APP Database driver ${options.driver} is Planned; ` +
      'the only Current driver is sqlite',
  );
}

export async function openSyncPersistence(
  options: OpenSyncPersistenceOptions,
  contractRegistry?: ContractRegistry,
  syncContributions: SyncPersistenceContributionsProvider = {},
): Promise<OpenedSyncPersistence> {
  if (
    options.driver !== 'sqlite' &&
    options.driver !== 'postgres' &&
    options.driver !== 'mysql' &&
    options.driver !== 'mariadb'
  ) {
    throw new SyncBootstrapInspectionError(
      `APP Database driver ${options.driver} is Planned; ` +
        'the only Current driver is sqlite',
    );
  }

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
    return openReadOnlySqliteSyncPersistence(options.connection);
  }

  const session = options.session ?? await createConfiguredDatabaseSession(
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

function isAsyncAppPersistence(
  persistence: DatabaseConnection | AsyncAppPersistence,
): persistence is AsyncAppPersistence {
  return persistence.driver !== 'sqlite';
}

export function openReadOnlySyncBootstrapInspection(
  options: Pick<AppPersistenceOptions, 'driver' | 'connection'>,
) {
  if (options.driver !== 'sqlite') {
    throw new SyncBootstrapInspectionError(
      `APP Database driver ${options.driver} is Planned; ` +
        'the only Current inspection driver is sqlite',
    );
  }
  return openReadOnlySqliteSyncBootstrapInspection(options);
}

export function checkAppPersistenceHealth(
  persistence: AppPersistence,
): void {
  persistence.checkHealth();
}

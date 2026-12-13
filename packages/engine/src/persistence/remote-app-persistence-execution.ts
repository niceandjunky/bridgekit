// SPDX-License-Identifier: Apache-2.0
import {
  createMysqlAppPersistenceExecution,
} from './mysql-app-persistence-execution.js';
import {
  createPostgresAppPersistenceExecution,
} from './postgres-app-persistence-execution.js';
import type {
  RemoteAppPersistenceDialect,
  RemoteAppPersistenceExecution,
  RemoteAppPersistenceExecutionHost,
  RemoteSyncPersistenceDatabase,
} from './remote-app-persistence-execution-contract.js';
import {
  registerSelectedSyncStorageCapabilities,
} from './sync-storage-capabilities.js';

export type {
  RemoteAppPersistenceDialect,
  RemoteAppPersistenceExecution,
  RemoteAppPersistenceExecutionHost,
  RemoteSyncPersistenceDatabase,
} from './remote-app-persistence-execution-contract.js';

export function selectRemoteAppPersistenceExecution(
  dialect: RemoteAppPersistenceDialect,
): RemoteAppPersistenceExecution {
  return dialect === 'postgres'
    ? createPostgresAppPersistenceExecution()
    : createMysqlAppPersistenceExecution(dialect);
}

export function createRemoteSyncPersistenceDatabase(
  execution: RemoteAppPersistenceExecution,
  host: RemoteAppPersistenceExecutionHost,
): RemoteSyncPersistenceDatabase {
  const database: RemoteSyncPersistenceDatabase = {
    transaction: (operation) => host.transaction((database) =>
      operation(createRemoteSyncPersistenceDatabase(execution, {
        database,
        transaction: (nested) => nested(database),
      })),
    ),
    checkpoint: (operation) =>
      runRemoteSyncTransactionCheckpoint(execution, host, operation),
  };
  registerSelectedSyncStorageCapabilities(
    database,
    execution.syncStorage(host),
  );
  return database;
}

async function runRemoteSyncTransactionCheckpoint<Result>(
  execution: RemoteAppPersistenceExecution,
  host: RemoteAppPersistenceExecutionHost,
  operation: () => Promise<Result>,
): Promise<
  | { readonly kind: 'COMPLETED'; readonly value: Result }
  | { readonly kind: 'ROLLED_BACK'; readonly error: unknown }
> {
  const savepoint = 'bridgekit_sync_bootstrap_activation';
  await execution.execute(
    host.database,
    `SAVEPOINT ${savepoint}`,
  );
  try {
    const value = await operation();
    await execution.execute(
      host.database,
      `RELEASE SAVEPOINT ${savepoint}`,
    );
    return { kind: 'COMPLETED', value };
  } catch (error) {
    try {
      await execution.execute(
        host.database,
        `ROLLBACK TO SAVEPOINT ${savepoint}`,
      );
      await execution.execute(
        host.database,
        `RELEASE SAVEPOINT ${savepoint}`,
      );
    } catch (recoveryError) {
      throw new AggregateError(
        [error, recoveryError],
        'Bootstrap activation checkpoint recovery failed',
        { cause: recoveryError },
      );
    }
    return { kind: 'ROLLED_BACK', error };
  }
}


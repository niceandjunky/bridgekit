// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
} from '../../src/contracts/entity-persistence.js';
import {
  isRemoteSyncPersistenceStatement,
  resolveRemoteSyncStatement,
} from '../../src/persistence/remote-sync-persistence-statements.js';
import {
  createRemoteSyncStorageCapabilities,
} from '../../src/persistence/remote-app-persistence-execution.js';
import {
  registerSelectedSyncStorageCapabilities,
} from '../../src/persistence/sync-storage-capabilities.js';

export function withTestTransaction(
  database: AsyncEntityPersistenceDatabase,
): AsyncEntityPersistenceDatabase & {
  transaction<Result>(
    operation: (
      transaction: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result>;
} {
  const transactional = {
    execute: (
      statement: string,
      parameters: readonly unknown[] = [],
    ) => database.execute(
      isRemoteSyncPersistenceStatement(statement)
        ? resolveRemoteSyncStatement(statement, parameters)
        : statement,
      parameters,
    ),
    transaction: <Result>(
      operation: (
        transaction: AsyncEntityPersistenceDatabase,
      ) => Promise<Result>,
    ) => operation(transactional),
  };
  registerSelectedSyncStorageCapabilities(
  transactional,
  createRemoteSyncStorageCapabilities({
    dialect: 'postgres',
    syncStatements: {
      read: (_host, operation, parameters = []) =>
        transactional.execute(operation, parameters),
      write: (_host, operation, parameters = []) =>
        transactional.execute(operation, parameters),
    },
  }, {
    database: transactional,
    transaction: <Result>(
      operation: (
        transactionDatabase: AsyncEntityPersistenceDatabase,
      ) => Promise<Result>,
    ) => transactional.transaction(operation),
  }),
  );
  return transactional;
}

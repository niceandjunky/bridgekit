// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
} from '../../src/contracts/entity-persistence.js';
import {
  createRemoteSyncPersistenceDatabase,
  selectRemoteAppPersistenceExecution,
} from '../../src/persistence/remote-app-persistence-execution.js';
import type {
  RemoteSyncPersistenceDatabase,
} from '../../src/persistence/remote-app-persistence-execution-contract.js';

export function withTestTransaction(
  database: AsyncEntityPersistenceDatabase,
): RemoteSyncPersistenceDatabase {
  const execution = selectRemoteAppPersistenceExecution('postgres');
  return createRemoteSyncPersistenceDatabase(execution, {
    database,
    transaction: <Result>(
      operation: (
        transactionDatabase: AsyncEntityPersistenceDatabase,
      ) => Promise<Result>,
    ) => operation(database),
  });
}

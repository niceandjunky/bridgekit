// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
} from '../../src/contracts/entity-persistence.js';
import {
  isRemoteSyncPersistenceStatement,
  resolveRemoteSyncStatement,
} from '../../src/persistence/remote-sync-persistence-statements.js';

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
  return transactional;
}

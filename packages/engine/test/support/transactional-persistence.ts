// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
} from '../../src/contracts/entity-persistence.js';

export function withTestTransaction(
  database: AsyncEntityPersistenceDatabase,
): AsyncEntityPersistenceDatabase & {
  transaction<Result>(
    operation: (
      transaction: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result>;
} {
  return Object.assign(database, {
    transaction: <Result>(
      operation: (
        transaction: AsyncEntityPersistenceDatabase,
      ) => Promise<Result>,
    ) => operation(database),
  });
}

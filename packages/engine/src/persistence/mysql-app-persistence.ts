// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import {
  emptyAsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import type {
  AsyncAppPersistenceSession,
  SyncPersistenceContributionsProvider,
} from './database.js';
import {
  PostgresAppPersistence,
  RemoteReadOnlySession,
} from './postgres-app-persistence.js';
import {
  selectRemoteAppPersistenceExecution,
} from './remote-app-persistence-execution.js';

export async function openMysqlAppPersistence(
  session: AsyncAppPersistenceSession,
  entityPersistence: AsyncEntityPersistenceContribution =
    emptyAsyncEntityPersistenceContribution,
  registry?: unknown,
  syncContributions: SyncPersistenceContributionsProvider = {},
): Promise<PostgresAppPersistence> {
  if (session.dialect !== 'mysql' && session.dialect !== 'mariadb') {
    throw new Error(
      `APP Database session dialect ${session.dialect} does not match ` +
        'a MySQL-family persistence driver',
    );
  }
  const persistence = new PostgresAppPersistence(
    session,
    entityPersistence,
    syncContributions,
    selectRemoteAppPersistenceExecution(session.dialect),
  );
  try {
    await persistence.initialize(entityPersistence, registry);
    return persistence;
  } catch (error) {
    await persistence.close();
    throw error;
  }
}

export function openReadOnlyMysqlAppPersistence(
  session: AsyncAppPersistenceSession,
  entityPersistence: AsyncEntityPersistenceContribution =
    emptyAsyncEntityPersistenceContribution,
  syncContributions: SyncPersistenceContributionsProvider = {},
): PostgresAppPersistence {
  if (session.dialect !== 'mysql' && session.dialect !== 'mariadb') {
    throw new Error(
      `APP Database session dialect ${session.dialect} does not match ` +
        'a MySQL-family persistence driver',
    );
  }
  const execution = selectRemoteAppPersistenceExecution(session.dialect);
  return new PostgresAppPersistence(
    new RemoteReadOnlySession(session, execution),
    entityPersistence,
    syncContributions,
    execution,
  );
}

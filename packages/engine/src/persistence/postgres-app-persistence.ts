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
} from './app-persistence-contract.js';
import {
  RemoteAppPersistence,
  RemoteReadOnlySession,
} from './remote-app-persistence.js';
import {
  selectRemoteAppPersistenceExecution,
} from './remote-app-persistence-execution.js';

export async function openPostgresAppPersistence(
  session: AsyncAppPersistenceSession,
  entityPersistence: AsyncEntityPersistenceContribution =
    emptyAsyncEntityPersistenceContribution,
  registry?: unknown,
  syncContributions: SyncPersistenceContributionsProvider = {},
): Promise<RemoteAppPersistence> {
  if (session.dialect !== 'postgres') {
    throw new Error(
      `APP Database session dialect ${session.dialect} does not match ` +
        'persistence driver postgres',
    );
  }
  const persistence = new RemoteAppPersistence(
    session,
    entityPersistence,
    syncContributions,
  );
  try {
    await persistence.initialize(entityPersistence, registry);
    return persistence;
  } catch (error) {
    await persistence.close();
    throw error;
  }
}

export function openReadOnlyPostgresAppPersistence(
  session: AsyncAppPersistenceSession,
  entityPersistence: AsyncEntityPersistenceContribution =
    emptyAsyncEntityPersistenceContribution,
  syncContributions: SyncPersistenceContributionsProvider = {},
): RemoteAppPersistence {
  if (session.dialect !== 'postgres') {
    throw new Error(
      `APP Database session dialect ${session.dialect} does not match ` +
        'persistence driver postgres',
    );
  }
  return new RemoteAppPersistence(
    new RemoteReadOnlySession(
      session,
      selectRemoteAppPersistenceExecution('postgres'),
    ),
    entityPersistence,
    syncContributions,
  );
}

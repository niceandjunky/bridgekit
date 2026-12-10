// SPDX-License-Identifier: Apache-2.0
import type {
  ActionDefinition,
} from './sqlite-tar-repository.js';
import type {
  AsyncEntityPersistenceDatabase,
} from '../contracts/entity-persistence.js';
import {
  createMysqlAppPersistenceExecution,
} from './mysql-app-persistence-execution.js';
import {
  createPostgresAppPersistenceExecution,
} from './postgres-app-persistence-execution.js';

export type RemoteAppPersistenceDialect = 'postgres' | 'mysql' | 'mariadb';

export interface RemoteAppPersistenceLogAction {
  readonly transactionId: string;
  readonly actionIndex: number;
  readonly targetSystem: string;
  readonly transformedPayload: unknown;
  readonly operation?: ActionDefinition['operation'];
  readonly targetId?: string;
  readonly mappingIntent?: ActionDefinition['mappingIntent'];
  readonly dependencyActionIndexes?: readonly number[];
}

export interface RemoteAppPersistenceExecution {
  readonly dialect: RemoteAppPersistenceDialect;
  logAction(
    database: Pick<AsyncEntityPersistenceDatabase, 'execute'>,
    action: RemoteAppPersistenceLogAction,
  ): Promise<string>;
}

export function selectRemoteAppPersistenceExecution(
  dialect: RemoteAppPersistenceDialect,
): RemoteAppPersistenceExecution {
  return dialect === 'postgres'
    ? createPostgresAppPersistenceExecution()
    : createMysqlAppPersistenceExecution(dialect);
}

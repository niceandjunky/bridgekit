// SPDX-License-Identifier: Apache-2.0
import {
  createMysqlAppPersistenceExecution,
} from './mysql-app-persistence-execution.js';
import {
  createPostgresAppPersistenceExecution,
} from './postgres-app-persistence-execution.js';
import {
  isRemoteSyncPersistenceReadStatement,
  isRemoteSyncPersistenceWriteStatement,
} from './remote-sync-persistence-statements.js';
import type {
  RemoteAppPersistenceDialect,
  RemoteAppPersistenceExecution,
  RemoteAppPersistenceExecutionHost,
  RemoteSyncPersistenceDatabase,
} from './remote-app-persistence-execution-contract.js';
import {
  createAsyncEngineIdentityState,
  type AsyncEngineIdentityPersistenceEffects,
} from './engine-identity-state.js';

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
  return {
    identity: createAsyncEngineIdentityState(
      createRemoteAppPersistenceIdentityEffects(execution, host),
    ),
    read: (operation, parameters = []) =>
      execution.syncStatements.read(host, operation, parameters),
    write: (operation, parameters = []) =>
      execution.syncStatements.write(host, operation, parameters),
    syncLifecycle: {
      loadRunForUpdate: (syncRunId) =>
        execution.syncLifecycle.loadRunForUpdate(host, syncRunId),
      updateRunPhase: (input) =>
        execution.syncLifecycle.updateRunPhase(host, input),
    },
    execute: <Row extends Record<string, unknown>>(
      operation: string,
      parameters: readonly unknown[] = [],
    ) => {
      if (isRemoteSyncPersistenceReadStatement(operation)) {
        return execution.syncStatements.read<Row>(host, operation, parameters);
      }
      if (isRemoteSyncPersistenceWriteStatement(operation)) {
        return execution.syncStatements.write<Row>(host, operation, parameters);
      }
      throw new Error(
        'Remote Sync persistence requires a semantic Dialect operation',
      );
    },
    transaction: (operation) => host.transaction((database) =>
      operation(createRemoteSyncPersistenceDatabase(execution, {
        database,
        transaction: (nested) => nested(database),
      })),
    ),
  };
}

export function createRemoteAppPersistenceIdentityEffects(
  execution:
    | RemoteAppPersistenceExecution
    | (() => RemoteAppPersistenceExecution),
  host:
    | RemoteAppPersistenceExecutionHost
    | (() => RemoteAppPersistenceExecutionHost),
): AsyncEngineIdentityPersistenceEffects {
  const getExecution = typeof execution === 'function'
    ? execution
    : () => execution;
  const getHost = typeof host === 'function'
    ? host
    : () => host;
  return {
    loadCanonicalIdentityCandidates: (input) =>
      getExecution().loadCanonicalIdentityCandidates(getHost(), input),
    loadTargetMappingCandidates: (input) =>
      getExecution().loadTargetMappingCandidates(getHost(), input),
    loadMappedTargetCandidates: (input) =>
      getExecution().loadMappedTargetCandidates(getHost(), input),
    mappingPersistence: {
      mode: 'async',
      transaction: (operation) =>
        getExecution().mappingPersistence(getHost()).transaction(operation),
    },
    persistDeliveredProjection: (input) =>
      getExecution().persistDeliveredProjection(getHost(), input),
    loadDesiredProjectionState: (input) =>
      getExecution().loadDesiredProjectionState(getHost(), input),
    persistDesiredProjection: (input) =>
      getExecution().persistDesiredProjection(getHost(), input),
  };
}

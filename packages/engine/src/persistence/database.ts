// SPDX-License-Identifier: Apache-2.0
import type { ContractRegistry } from '../contracts/host-contribution.js';
import { SyncBootstrapInspectionError } from '../contracts/sync-persistence.js';
import {
  initializeDatabase,
  openReadOnlySqliteSyncBootstrapInspection,
} from './sqlite-app-persistence.js';
import type {
  AppPersistence,
  AppPersistenceOptions,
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

export {
  openAsyncAppPersistence,
  openSyncPersistence,
} from './app-persistence.js';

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

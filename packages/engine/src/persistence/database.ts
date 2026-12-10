// SPDX-License-Identifier: Apache-2.0
import type { ContractRegistry } from '../contracts/host-contribution.js';
import {
  initializeDatabase,
  openReadOnlySqliteSyncBootstrapInspection,
} from './sqlite-app-persistence.js';
import {
  initializeComposedAppPersistence,
  openComposedReadOnlySyncBootstrapInspection,
} from './app-persistence.js';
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
  return initializeComposedAppPersistence(
    options,
    contractRegistry,
    initializeDatabase,
  );
}

export {
  openAsyncAppPersistence,
  openSyncPersistence,
} from './app-persistence.js';

export function openReadOnlySyncBootstrapInspection(
  options: Pick<AppPersistenceOptions, 'driver' | 'connection'>,
) {
  return openComposedReadOnlySyncBootstrapInspection(
    options,
    openReadOnlySqliteSyncBootstrapInspection,
  );
}

export function checkAppPersistenceHealth(
  persistence: AppPersistence,
): void {
  persistence.checkHealth();
}

// SPDX-License-Identifier: Apache-2.0
import type { ContractRegistry } from '../contracts/host-contribution.js';
import {
  initializeDatabase,
} from './sqlite-app-persistence.js';
import {
  initializeComposedAppPersistence,
  openComposedReadOnlySyncBootstrapInspection,
} from './app-persistence.js';
import type {
  AppPersistence,
  AppPersistenceOptions,
  OpenSyncPersistenceOptions,
  SyncPersistenceContributionsProvider,
} from './app-persistence-contract.js';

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

export function openReadOnlySyncBootstrapInspection(
  options: Omit<OpenSyncPersistenceOptions, 'readonly'>,
  contractRegistry?: ContractRegistry,
  syncContributions: SyncPersistenceContributionsProvider = {},
) {
  return openComposedReadOnlySyncBootstrapInspection(
    options,
    contractRegistry,
    syncContributions,
  );
}

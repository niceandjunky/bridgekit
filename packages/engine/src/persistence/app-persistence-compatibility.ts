// SPDX-License-Identifier: Apache-2.0
import type { ContractRegistry } from '../contracts/host-contribution.js';
import {
  initializeDatabase,
} from './sqlite-app-persistence.js';
import {
  initializeComposedAppPersistence,
} from './app-persistence.js';
import type {
  AppPersistence,
  AppPersistenceOptions,
} from './app-persistence-contract.js';

export {
  openReadOnlySyncBootstrapInspection,
} from './app-persistence.js';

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

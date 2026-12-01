// SPDX-License-Identifier: Apache-2.0
import {
  initializeAppPersistence as initializeEngineAppPersistence,
  initializeDatabase as initializeEngineDatabase,
  mergeEntityPersistenceContributions,
  type AppPersistence,
  type AppPersistenceOptions,
  type ContractRegistry,
  type DatabaseConnection,
  type EntityPersistenceContribution,
} from '@niceandjunky/bridgekit-engine';
import {
  getPersonEmployeeRegistry,
} from '../contracts/person-employee.registry.js';
import {
  personEmployeeEntityPersistence,
} from './entity-persistence.js';

export function initializeDatabase(
  dbPath?: string,
  contractRegistry: ContractRegistry = getPersonEmployeeRegistry(),
  contribution?: EntityPersistenceContribution,
): DatabaseConnection {
  return initializeEngineDatabase(
    dbPath,
    contractRegistry,
    contribution === undefined
      ? personEmployeeEntityPersistence
      : mergeEntityPersistenceContributions(
        personEmployeeEntityPersistence,
        contribution,
      ),
  );
}

export function initializeAppPersistence(
  options: AppPersistenceOptions,
  contractRegistry: ContractRegistry = getPersonEmployeeRegistry(),
): AppPersistence {
  const contribution = options.entityPersistence;
  return initializeEngineAppPersistence(
    {
      ...options,
      entityPersistence: contribution === undefined
        ? personEmployeeEntityPersistence
        : mergeEntityPersistenceContributions(
          personEmployeeEntityPersistence,
          contribution,
        ),
    },
    contractRegistry,
  );
}

export { AppDatabaseClient } from './client.js';

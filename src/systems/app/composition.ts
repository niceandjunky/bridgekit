// SPDX-License-Identifier: Apache-2.0
import {
  initializeAppPersistence as initializeEngineAppPersistence,
  initializeDatabase as initializeEngineDatabase,
  type AppPersistence,
  type AppPersistenceOptions,
  type DatabaseConnection,
} from '../../engine/persistence/database.js';
import {
  mergeEntityPersistenceContributions,
  type EntityPersistenceContribution,
} from '../../engine/contracts/entity-persistence.js';
import {
  AppDatabaseClient as EngineAppDatabaseClient,
} from '../../engine/webhooks/app-client.js';
import {
  getPersonEmployeeRegistry,
} from '../contracts/person-employee.registry.js';
import type {
  ContractRegistry,
} from '../contracts/types.js';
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

export class AppDatabaseClient extends EngineAppDatabaseClient {
  public constructor(
    database: AppPersistence,
    contribution: EntityPersistenceContribution =
      personEmployeeEntityPersistence,
  ) {
    super(database, contribution === personEmployeeEntityPersistence
      ? contribution
      : mergeEntityPersistenceContributions(
        personEmployeeEntityPersistence,
        contribution,
      ));
  }
}

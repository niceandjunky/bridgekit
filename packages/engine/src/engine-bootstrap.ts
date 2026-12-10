// SPDX-License-Identifier: Apache-2.0
import Bree from 'bree';
import Database from 'better-sqlite3';
import type {
  RegistryConfiguration,
} from './contracts/contract-types.js';
import {
  createContractRegistry,
} from './contracts/contract-registry.js';
import {
  getEntityPersistenceContribution,
  getSyncPersistenceContributionsFactory,
  validateHostContribution,
  type HostContribution,
  type HostContributionInput,
} from './contracts/host-contribution.js';
import {
  createActionDeliveryDriverRegistry,
  type SystemConnection,
  type SystemConnectionAvailability,
} from './contracts/action-delivery-driver.js';
import {
  ActionOperationRegistry,
  registerActionOperationContributions,
} from './contracts/action-operation.js';
import type {
  SyncScheduleDefinition,
} from './contracts/sync-schedule.js';
import {
  openAsyncAppPersistence,
  type AsyncAppPersistenceSession,
  type AsyncAppPersistenceSessionFactory,
  type AsyncAppPersistence,
  type DatabaseConnection,
} from './persistence/database.js';
import { SyncScheduleService } from './sync/schedule.js';
import { AsyncSyncScheduleService } from './sync/async-schedule.js';
import type { EngineConfiguration } from './engine-configuration.js';
import {
  createEngineWorkerJobs,
  engineWorkerRoot,
} from './worker-jobs.js';

export interface EngineBootstrapContext {
  database: DatabaseConnection | AsyncAppPersistence;
  scheduler: {
    start(): Promise<void>;
    stop(): Promise<void>;
  };
}

export interface EngineScheduler {
  start(): Promise<void>;
  stop(): Promise<void>;
}

export function createEngineScheduler(
  jobs: readonly ReturnType<typeof createEngineWorkerJobs>[number][],
): EngineScheduler {
  const bree = new Bree({
    root: engineWorkerRoot,
    jobs: [...jobs],
  });
  return {
    start: bree.start.bind(bree),
    stop: bree.stop.bind(bree),
  };
}

interface SystemConnectionState {
  status: 'connected' | 'unavailable';
  connection?: unknown;
  error?: string;
}

export async function bootstrapEngine(
  configuration: EngineConfiguration,
  configuredSchedules?: readonly SyncScheduleDefinition[],
  appDatabaseSession?: AsyncAppPersistenceSession,
  appDatabaseSessionFactory?: AsyncAppPersistenceSessionFactory,
  appDatabaseSessionModule?: string,
): Promise<EngineBootstrapContext> {
  let contribution: HostContribution;
  let workerRegistryConfiguration: RegistryConfiguration;
  try {
    const declared = configuration.integration;
    if (declared.contributionModule === undefined) {
      contribution = declared;
      workerRegistryConfiguration =
        registryConfigurationFromContribution(declared);
    } else {
      const loaded = await loadRawContribution(
        declared.contributionModule,
      );
      contribution = validateHostContribution(
        mergeContributions(declared, loaded),
      );
      workerRegistryConfiguration = removeModuleContributions(
        declared,
        loaded,
      );
    }
  } catch (error) {
    throw bootstrapError(1, 'registry validation', error);
  }

  const operationRegistry = new ActionOperationRegistry();
  registerActionOperationContributions(
    operationRegistry,
    contribution.operations,
  );
  const syncSchedules =
    configuredSchedules
    ?? contribution.syncSchedules
    ?? [];
  await validateScheduleModules(syncSchedules, contribution);
  const driverRegistry = createActionDeliveryDriverRegistry(
    contribution.drivers,
    configuration.systemConnections,
    configuration.policy.mockOutbound,
  );
  void driverRegistry;

  let database: DatabaseConnection | AsyncAppPersistence | undefined;
  try {
    const entityPersistence =
      getEntityPersistenceContribution(contribution);
    const opened = await openAsyncAppPersistence({
      driver: configuration.appDatabase.type,
      connection: configuration.appDatabase.connectionString,
      databaseConfiguration: configuration.appDatabase,
      session: appDatabaseSession,
      sessionFactory: appDatabaseSessionFactory,
      sessionModule: appDatabaseSessionModule,
      entityPersistence,
      syncContributions: contribution.syncPersistenceContributions === undefined
        ? {}
        : getSyncPersistenceContributionsFactory(contribution)!,
    }, createContractRegistry(registryConfigurationFromContribution(
        contribution,
      )));
    database = opened.connection;
    await opened.checkHealth();
  } catch (error) {
    await database?.close();
    throw bootstrapError(3, 'APP database initialization', error);
  }

  const connections = initializeSystemConnections(
    configuration.systemConnections,
  );
  const moduleReference = contribution.contributionModule;
  const processingModuleRequired =
    contributionRequiresProcessingModule(contribution);
  const workers = createEngineWorkerJobs({
    runtimeEnvironment: configuration.runtimeEnvironment,
    appDatabase: configuration.appDatabase,
    systemConnections: configuration.systemConnections,
    policy: configuration.policy,
    operationContracts: operationRegistry.serialize(),
    systemConnectionAvailability: connectionAvailability(connections),
    registryConfiguration: workerRegistryConfiguration,
    mappingSystemIds: contribution.mappingSystemIds,
    processReactionModules: moduleReference === undefined
      ? []
      : [moduleReference],
    actionDeliveryDriverModules:
      contribution.drivers.length > 0 && moduleReference !== undefined
        ? [moduleReference]
        : [],
    hostContributionModules:
      (processingModuleRequired ||
        contribution.syncPersistenceContributions !== undefined) &&
      moduleReference !== undefined
        ? [moduleReference]
        : [],
    syncSchedules,
    databaseSessionModule: appDatabaseSessionModule,
    syncBootstrapProcessModule: contribution.syncBootstrapProcessModule,
    syncProcessModule: contribution.syncProcessModule,
  });
  try {
    if (isSynchronousDatabase(database)) {
      const syncScheduleService = new SyncScheduleService(database);
      for (const definition of syncSchedules) {
        syncScheduleService.register(definition);
      }
    } else {
      const syncScheduleService = new AsyncSyncScheduleService(database);
      for (const definition of syncSchedules) {
        await syncScheduleService.register(definition);
      }
    }
  } catch (error) {
    await cleanupFailedBootstrap(database, connections);
    throw bootstrapError(4, 'schedule registration', error);
  }

  try {
    const scheduler = createEngineScheduler(workers);
    let stopPromise: Promise<void> | undefined;
    return {
      database,
      scheduler: {
        start: scheduler.start,
        stop: () => {
          stopPromise ??= (async () => {
            try {
              await scheduler.stop();
            } finally {
              await closeSystemConnections(connections);
            }
          })();
          return stopPromise;
        },
      },
    };
  } catch (error) {
    await cleanupFailedBootstrap(database, connections);
    throw bootstrapError(5, 'worker initialization', error);
  }
}

async function loadRawContribution(
  moduleReference: string,
): Promise<HostContributionInput> {
  const contributionModule = await import(moduleReference) as {
    default: HostContributionInput;
  };
  if (contributionModule.default === undefined) {
    throw new Error(
      `Contribution module ${moduleReference} must have a default export`,
    );
  }
  return contributionModule.default;
}

async function validateScheduleModules(
  schedules: readonly SyncScheduleDefinition[],
  contribution: HostContribution,
): Promise<void> {
  if (schedules.length === 0) return;
  if (
    contribution.syncBootstrapProcessModule === undefined
    || contribution.syncProcessModule === undefined
  ) {
    throw new Error(
      'Explicit schedules require syncBootstrapProcessModule and syncProcessModule',
    );
  }
  const bootstrapModule = await import(
    contribution.syncBootstrapProcessModule
  ) as Record<string, unknown>;
  const processModule = await import(
    contribution.syncProcessModule
  ) as Record<string, unknown>;
  if (typeof bootstrapModule.processSyncBootstrap !== 'function') {
    throw new Error(
      `Bootstrap process module ${contribution.syncBootstrapProcessModule} does not export processSyncBootstrap`,
    );
  }
  if (typeof processModule.processSyncClaim !== 'function') {
    throw new Error(
      `Sync process module ${contribution.syncProcessModule} does not export processSyncClaim`,
    );
  }
}

function initializeSystemConnections(
  systemConnections: Readonly<Record<string, SystemConnection>>,
): Readonly<Record<string, SystemConnectionState>> {
  const states: Record<string, SystemConnectionState> = {};
  for (const [name, configuration] of Object.entries(systemConnections)) {
    if (configuration.type === 'api') {
      states[name] = {
        status: 'connected',
        connection: configuration,
      };
      continue;
    }
    if (configuration.type !== 'sqlite') {
      states[name] = {
        status: 'unavailable',
        error:
          `System ${name} Connection Type ${configuration.type} ` +
          'has no registered Database Adapter',
      };
      continue;
    }
    try {
      states[name] = {
        status: 'connected',
        connection: new Database(configuration.connectionString, {
          fileMustExist: true,
        }),
      };
    } catch (error) {
      states[name] = {
        status: 'unavailable',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  return states;
}

function connectionAvailability(
  connections: Readonly<Record<string, SystemConnectionState>>,
): SystemConnectionAvailability {
  return Object.fromEntries(
    Object.entries(connections).map(([name, state]) => [
      name,
      state.status === 'connected'
        ? { status: 'connected' as const }
        : {
            status: 'unavailable' as const,
            error: state.error ?? `System ${name} is unavailable`,
          },
    ]),
  );
}

async function cleanupFailedBootstrap(
  database: DatabaseConnection | AsyncAppPersistence,
  connections: Readonly<Record<string, SystemConnectionState>>,
): Promise<void> {
  try {
    await closeSystemConnections(connections);
  } finally {
    await database.close();
  }
}

function isSynchronousDatabase(
  database: DatabaseConnection | AsyncAppPersistence,
): database is DatabaseConnection {
  return 'prepare' in database && typeof database.prepare === 'function';
}

async function closeSystemConnections(
  connections: Readonly<Record<string, SystemConnectionState>>,
): Promise<void> {
  const errors: unknown[] = [];
  for (const state of Object.values(connections)) {
    const close = (
      state.connection as { close?: () => unknown } | undefined
    )?.close;
    if (typeof close === 'function') {
      try {
        await close.call(state.connection);
      } catch (error) {
        errors.push(error);
      }
    }
  }
  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(
      errors,
      'Failed to close all System Connections',
    );
  }
}

function contributionRequiresProcessingModule(
  contribution: HostContribution,
): boolean {
  return contribution.processes.length > 0
    || contribution.migrations.length > 0
    || contribution.entityRepositories.length > 0
    || contribution.materializers.length > 0
    || Object.keys(contribution.mappingSystemIds).length > 0;
}

function mergeContributions(
  declared: HostContribution,
  loaded: HostContributionInput,
): HostContributionInput {
  return {
    ...declared,
    systems: mergeUnique(
      declared.systems,
      loaded.systems ?? [],
      ({ name }) => name,
    ),
    canonicalEntities: mergeUnique(
      declared.canonicalEntities,
      loaded.canonicalEntities ?? [],
      ({ name }) => name,
    ),
    contracts: mergeUnique(
      declared.contracts,
      loaded.contracts ?? [],
      ({ name }) => name,
    ),
    transforms: mergeUnique(
      declared.transforms,
      loaded.transforms ?? [],
      ({ name }) => name,
    ),
    operations: mergeUnique(
      declared.operations,
      loaded.operations ?? [],
      ({ operation }) => operation,
    ),
    processes: mergeUnique(
      declared.processes,
      loaded.processes ?? [],
      ({ name }) => name,
    ),
    drivers: mergeUnique(
      declared.drivers,
      loaded.drivers ?? [],
      ({ name }) => name,
    ),
    entityRepositories: mergeUnique(
      declared.entityRepositories,
      loaded.entityRepositories ?? [],
      ({ name }) => name,
    ),
    migrations: mergeUnique(
      declared.migrations,
      loaded.migrations ?? [],
      ({ name }) => name,
    ),
    materializers: mergeUnique(
      declared.materializers,
      loaded.materializers ?? [],
      ({ name }) => name,
    ),
    syncSchedules: mergeUnique(
      declared.syncSchedules ?? [],
      loaded.syncSchedules ?? [],
      ({ processName }) => processName,
    ),
    syncPersistenceContributions:
      loaded.syncPersistenceContributions ??
      declared.syncPersistenceContributions,
    mappingSystemIds: {
      ...(loaded.mappingSystemIds ?? {}),
      ...declared.mappingSystemIds,
    },
    contributionModule: declared.contributionModule,
    syncBootstrapProcessModule:
      declared.syncBootstrapProcessModule
      ?? loaded.syncBootstrapProcessModule,
    syncProcessModule:
      declared.syncProcessModule
      ?? loaded.syncProcessModule,
  };
}

function removeModuleContributions(
  contribution: HostContribution,
  loaded: HostContributionInput,
): RegistryConfiguration {
  return {
    systems: excludeLoaded(
      contribution.systems,
      loaded.systems ?? [],
      ({ name }) => name,
      ({ name }) => name,
    ),
    canonicalEntities: excludeLoaded(
      contribution.canonicalEntities,
      loaded.canonicalEntities ?? [],
      ({ name }) => name,
      ({ name }) => name,
    ),
    contracts: excludeLoaded(
      contribution.contracts,
      loaded.contracts ?? [],
      ({ name }) => name,
      ({ name }) => name,
    ),
    transforms: excludeLoaded(
      contribution.transforms,
      loaded.transforms ?? [],
      ({ name }) => name,
      ({ name }) => name,
    ),
  };
}

function registryConfigurationFromContribution(
  contribution: HostContribution,
): RegistryConfiguration {
  return {
    systems: [...contribution.systems],
    canonicalEntities: [...contribution.canonicalEntities],
    contracts: [...contribution.contracts],
    transforms: [...contribution.transforms],
  };
}

function mergeUnique<T>(
  declared: readonly T[],
  loaded: readonly T[],
  key: (contribution: T) => string,
): T[] {
  const merged = new Map<string, T>();
  for (const contribution of loaded) {
    merged.set(key(contribution), contribution);
  }
  for (const contribution of declared) {
    merged.set(key(contribution), contribution);
  }
  return [...merged.values()];
}

function excludeLoaded<T, U>(
  contribution: readonly T[],
  loaded: readonly U[],
  contributionKey: (item: T) => string,
  loadedKey: (item: U) => string,
): T[] {
  const loadedKeys = new Set(loaded.map(loadedKey));
  return contribution.filter(
    (item) => !loadedKeys.has(contributionKey(item)),
  );
}

function bootstrapError(step: number, name: string, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`Bootstrap step ${step} (${name}) failed: ${message}`, {
    cause: error,
  });
}

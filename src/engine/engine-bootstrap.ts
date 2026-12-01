// SPDX-License-Identifier: Apache-2.0
import Bree from 'bree';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  RegistryConfiguration,
} from './contracts/contract-types.js';
import {
  createContractRegistry,
} from './contracts/contract-registry.js';
import {
  getEntityPersistenceContribution,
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
  checkAppPersistenceHealth,
  initializeDatabase,
  type DatabaseConnection,
} from './persistence/database.js';
import { SyncScheduleService } from './sync/schedule.js';
import type { EngineConfiguration } from './engine-configuration.js';

export interface EngineBootstrapContext {
  database: DatabaseConnection;
  scheduler: {
    start(): Promise<void>;
    stop(): Promise<void>;
  };
}

interface BootstrapWorker {
  name: string;
  path: string;
  interval: number;
  worker?: {
    execArgv?: string[];
    workerData: Readonly<Record<string, unknown>>;
  };
}

interface SystemConnectionState {
  status: 'connected' | 'unavailable';
  connection?: unknown;
  error?: string;
}

const modulePath = fileURLToPath(import.meta.url);
const workerRoot = path.join(path.dirname(modulePath), 'workers');
const workerExtension = path.extname(modulePath);

export async function bootstrapEngine(
  configuration: EngineConfiguration,
  configuredSchedules?: readonly SyncScheduleDefinition[],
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
  const driverRegistry = createActionDeliveryDriverRegistry(
    contribution.drivers,
    configuration.systemConnections,
    configuration.policy.mockOutbound,
  );
  void driverRegistry;

  let database: DatabaseConnection | undefined;
  try {
    database = initializeDatabase(
      configuration.appDatabase.connectionString,
      createContractRegistry(registryConfigurationFromContribution(
        contribution,
      )),
      getEntityPersistenceContribution(contribution),
    );
    checkAppPersistenceHealth(database);
  } catch (error) {
    database?.close();
    throw bootstrapError(3, 'APP database initialization', error);
  }

  const connections = initializeSystemConnections(
    configuration.systemConnections,
  );
  const syncSchedules =
    configuredSchedules
    ?? contribution.syncSchedules
    ?? [];
  await validateScheduleModules(syncSchedules, contribution);
  const workers = createDefaultWorkerJobs(
    configuration,
    contribution,
    operationRegistry,
    connectionAvailability(connections),
    workerRegistryConfiguration,
    syncSchedules,
  );
  const syncScheduleService = new SyncScheduleService(database);
  try {
    for (const definition of syncSchedules) {
      syncScheduleService.register(definition);
    }
  } catch (error) {
    await cleanupFailedBootstrap(database, connections);
    throw bootstrapError(4, 'schedule registration', error);
  }

  try {
    const bree = new Bree({
      root: workerRoot,
      jobs: [...workers],
    });
    const start = bree.start.bind(bree);
    const stop = bree.stop.bind(bree);
    let stopPromise: Promise<void> | undefined;
    return {
      database,
      scheduler: {
        start,
        stop: () => {
          stopPromise ??= (async () => {
            try {
              await stop();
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

function createDefaultWorkerJobs(
  configuration: EngineConfiguration,
  contribution: HostContribution,
  operationRegistry: ActionOperationRegistry,
  systemConnectionAvailability: SystemConnectionAvailability,
  registryConfiguration: RegistryConfiguration,
  syncSchedules: readonly SyncScheduleDefinition[],
): readonly BootstrapWorker[] {
  const policy = configuration.policy;
  const moduleReference = contribution.contributionModule;
  const processingModuleRequired = contributionRequiresProcessingModule(
    contribution,
  );
  const jobs: BootstrapWorker[] = [
    {
      name: 'processing-worker',
      path: path.join(workerRoot, `processing-worker${workerExtension}`),
      interval: policy.processingIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          dbPath: configuration.appDatabase.connectionString,
          driver: configuration.appDatabase.type,
          processingIntervalSeconds: policy.processingIntervalSeconds,
          operationContracts: operationRegistry.serialize(),
          triggerProcessingMaxAttempts:
            policy.triggerProcessingMaxAttempts,
          stuckThresholdSeconds: policy.stuckThresholdSeconds,
          registryConfiguration,
          mappingSystemIds: contribution.mappingSystemIds,
          processReactionModules:
            processingModuleRequired && moduleReference !== undefined
              ? [moduleReference]
              : [],
        },
      },
    },
    {
      name: 'action-delivery-worker',
      path: path.join(
        workerRoot,
        `action-delivery-worker${workerExtension}`,
      ),
      interval: policy.processingIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          dbPath: configuration.appDatabase.connectionString,
          driver: configuration.appDatabase.type,
          systemConnections: configuration.systemConnections,
          actionDeliveryDriverModules:
            contribution.drivers.length > 0
              && moduleReference !== undefined
              ? [moduleReference]
              : [],
          hostContributionModules:
            processingModuleRequired && moduleReference !== undefined
              ? [moduleReference]
              : [],
          mockOutbound: policy.mockOutbound,
          operationContracts: operationRegistry.serialize(),
          actionDeliveryMaxAttempts: policy.actionDeliveryMaxAttempts,
          stuckThresholdSeconds: policy.stuckThresholdSeconds,
          systemConnectionAvailability,
          mappingSystemIds: contribution.mappingSystemIds,
        },
      },
    },
    {
      name: 'cleanup-worker',
      path: path.join(workerRoot, `cleanup-worker${workerExtension}`),
      interval: policy.cleanupIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          dbPath: configuration.appDatabase.connectionString,
          driver: configuration.appDatabase.type,
          retentionDays: policy.retentionDays,
          syncRetentionDays: policy.syncLogRetentionDays,
        },
      },
    },
  ];
  if (syncSchedules.length > 0) {
    jobs.push({
      name: 'sync-schedule-worker',
      path: path.join(
        workerRoot,
        `sync-schedule-worker${workerExtension}`,
      ),
      interval: policy.processingIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          dbPath: configuration.appDatabase.connectionString,
          schedules: syncSchedules,
          systemConnections: configuration.systemConnections,
          bootstrapProcessModule: contribution.syncBootstrapProcessModule,
          syncProcessModule: contribution.syncProcessModule,
        },
      },
    });
  }
  return jobs;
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
  database: DatabaseConnection,
  connections: Readonly<Record<string, SystemConnectionState>>,
): Promise<void> {
  try {
    await closeSystemConnections(connections);
  } finally {
    database.close();
  }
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

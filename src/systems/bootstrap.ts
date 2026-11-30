// SPDX-License-Identifier: Apache-2.0
import Bree from 'bree';
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  validatePolicies,
  validateRegistry,
  type SyncPolicy,
  type SystemRegistryEntry,
} from './registry.js';
import {
  config,
  validateSystemConfigs,
  type SystemConfig,
  type SystemConfigs,
} from '../env.js';
import {
  checkAppPersistenceHealth,
  initializeDatabase,
  type DatabaseConnection,
} from '../engine/persistence/database.js';
import {
  bridgekitSyncPolicies,
  bridgekitSystemRegistry,
  bridgekitSystemContribution,
  createBridgekitProcessReactionRegistry,
} from './contribution.js';
import {
  createContractRegistry as createRegistry,
} from './contracts/registry.js';
import type {
  ContractRegistry,
  RegistryConfiguration,
} from './contracts/types.js';
import {
  getEntityPersistenceContribution,
  validateHostContribution,
  type HostContribution,
  type HostContributionInput,
} from '../engine/contracts/host-contribution.js';
import {
  ActionOperationRegistry as RuntimeActionOperationRegistry,
  registerActionOperationContributions,
  type ActionOperationRegistry,
} from '../engine/contracts/action-operation.js';
import {
  registerProcessReactionContributions,
} from '../engine/contracts/process-reaction.js';
import type {
  ProcessReactionRegistry,
} from '../engine/contracts/process-reaction.js';
import {
  createActionDeliveryDriverRegistry,
  type ActionDeliveryDriverRegistry,
} from '../engine/contracts/action-delivery-driver.js';
import {
  mergeEntityPersistenceContributions,
  type EntityPersistenceContribution,
} from '../engine/contracts/entity-persistence.js';
import type {
  SyncScheduleDefinition,
} from '../engine/contracts/sync-schedule.js';
import {
  SyncScheduleService,
} from '../engine/sync/schedule.js';

export interface BootstrapContext {
  config: ValidatedBootstrapConfig;
  database: DatabaseConnection;
  connections: Readonly<Record<string, SystemConnectionState>>;
  workers: readonly BootstrapWorker[];
  scheduler: WorkerScheduler;
  contractRegistry: ContractRegistry;
  operationRegistry: ActionOperationRegistry;
  processReactionRegistry: ProcessReactionRegistry;
  driverRegistry: ActionDeliveryDriverRegistry;
  entityPersistence: EntityPersistenceContribution;
  syncSchedules: readonly SyncScheduleDefinition[];
  syncScheduleService: SyncScheduleService;
  contribution?: HostContribution;
}

export interface ValidatedBootstrapConfig {
  registry: Readonly<Record<string, SystemRegistryEntry>>;
  policies: readonly SyncPolicy[];
  systems: SystemConfigs;
}

export type SystemConnectionState =
  | {
    status: 'connected';
    connection: unknown;
  }
  | {
    status: 'unavailable';
    error: string;
  };

type BootstrapLogger = Pick<Console, 'info' | 'warn' | 'error'>;

export interface BootstrapWorker {
  name: string;
  path: string;
  interval: number;
  worker?: {
    execArgv?: string[];
    workerData: Readonly<Record<string, unknown>>;
  };
}

export interface WorkerScheduler {
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface WorkerSchedulerOptions {
  root: string;
  jobs: readonly BootstrapWorker[];
}

export interface BootstrapDependencies {
  createContractRegistry: (
    configuration?: RegistryConfiguration,
  ) => ContractRegistry;
  validateHostContribution: (
    contribution: HostContributionInput,
    registered?: RegistryConfiguration,
  ) => HostContribution;
  validateRegistry: (
    registry: Readonly<Record<string, SystemRegistryEntry>>,
  ) => true;
  validatePolicies: (
    policies: readonly SyncPolicy[],
    registry: Readonly<Record<string, SystemRegistryEntry>>,
  ) => true;
  validateSystemConfigs: (
    environment?: Readonly<Record<string, string | undefined>>,
    registry?: Readonly<Record<string, SystemRegistryEntry>>,
  ) => SystemConfigs;
  initializeDatabase: (
    dbPath?: string,
    contractRegistry?: ContractRegistry,
    entityPersistence?: EntityPersistenceContribution,
  ) => DatabaseConnection;
  initializeSystemConnection: (
    name: string,
    config: SystemConfig,
  ) => Promise<unknown>;
  createWorkerScheduler: (
    options: WorkerSchedulerOptions,
  ) => WorkerScheduler;
  logger: BootstrapLogger;
}

export interface BootstrapOptions {
  contribution?: HostContributionInput;
  processReactionModule?: string;
  actionDeliveryDriverModule?: string;
  registry?: Readonly<Record<string, SystemRegistryEntry>>;
  policies?: readonly SyncPolicy[];
  environment?: Readonly<Record<string, string | undefined>>;
  workerJobs?: readonly BootstrapWorker[];
  syncSchedules?: readonly SyncScheduleDefinition[];
  dependencies?: Partial<BootstrapDependencies>;
}

const modulePath = fileURLToPath(import.meta.url);
const workerRoot = path.join(path.dirname(modulePath), '../engine/workers');
const workerExtension = path.extname(modulePath);
const bridgekitContributionModule = path.join(
  path.dirname(modulePath),
  `contribution${workerExtension}`,
);

function createDefaultWorkerJobs(
  systemConfigs: SystemConfigs,
  operationRegistry: ActionOperationRegistry,
  mockOutbound: boolean,
  processReactionModule?: string,
  actionDeliveryDriverModule?: string,
  syncSchedules: readonly SyncScheduleDefinition[] = [],
): readonly BootstrapWorker[] {
  const appConfig = systemConfigs.app;
  if (!appConfig) {
    throw new Error('APP system configuration is required for worker data');
  }
  if (appConfig.type !== 'sqlite') {
    throw new Error('APP system connection must use sqlite');
  }
  const appConnection = appConfig.connectionString;
  const systemConnections = Object.fromEntries(
    Object.entries(systemConfigs).filter(([name]) => name !== 'app'),
  );
  const jobs: BootstrapWorker[] = [
    {
      name: 'processing-worker',
      path: path.join(workerRoot, `processing-worker${workerExtension}`),
      interval: config.processingIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          dbPath: appConnection,
          driver: appConfig.type,
          operationContracts: operationRegistry.serialize(),
          processReactionModules: [
            bridgekitContributionModule,
            ...(processReactionModule === undefined
              ? []
              : [processReactionModule]),
          ],
        },
      },
    },
    {
      name: 'action-delivery-worker',
      path: path.join(
        workerRoot,
        `action-delivery-worker${workerExtension}`,
      ),
      interval: config.processingIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          dbPath: appConnection,
          driver: appConfig.type,
          systemConnections,
          actionDeliveryDriverModules: [
            bridgekitContributionModule,
            ...(actionDeliveryDriverModule === undefined
              ? []
              : [actionDeliveryDriverModule]),
          ],
          hostContributionModules: [
            bridgekitContributionModule,
            ...(processReactionModule === undefined
              ? []
              : [processReactionModule]),
          ],
          mockOutbound,
          operationContracts: operationRegistry.serialize(),
        },
      },
    },
    {
      name: 'cleanup-worker',
      path: path.join(workerRoot, `cleanup-worker${workerExtension}`),
      interval: config.cleanupIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          dbPath: appConnection,
          driver: appConfig.type,
          retentionDays: config.retentionDays,
          syncRetentionDays: config.syncLogRetentionDays,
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
      interval: config.processingIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          dbPath: appConnection,
          schedules: syncSchedules,
          systemConnections,
          bootstrapProcessModule: path.join(
            path.dirname(modulePath),
            `bootstrap-process${workerExtension}`,
          ),
          syncProcessModule: path.join(
            path.dirname(modulePath),
            `learning/processes/hr-employee-sync${workerExtension}`,
          ),
        },
      },
    });
  }

  return jobs;
}

const defaultDependencies: BootstrapDependencies = {
  createContractRegistry: (configuration) =>
    createRegistry(configuration ?? bridgekitSystemContribution),
  validateHostContribution,
  validateRegistry,
  validatePolicies,
  validateSystemConfigs,
  initializeDatabase,
  initializeSystemConnection: async (name, config) => {
    if (config.type === 'sqlite') {
      return new Database(config.connectionString, {
        fileMustExist: true,
      });
    }

    throw new Error(
      `No ${config.type} connection initializer is registered for ${name}`,
    );
  },
  createWorkerScheduler: ({ root, jobs }) =>
    new Bree({
      root,
      jobs: [...jobs],
    }),
  logger: console,
};

function bootstrapError(step: number, name: string, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`Bootstrap step ${step} (${name}) failed: ${message}`, {
    cause: error,
  });
}

export function getSystemConnection(
  context: Pick<BootstrapContext, 'connections'>,
  systemName: string,
): unknown {
  const state = context.connections[systemName];
  if (!state) {
    throw new Error(`System ${systemName} has no configured connection`);
  }
  if (state.status === 'unavailable') {
    throw new Error(
      `System ${systemName} connection is unavailable: ${state.error}`,
    );
  }
  return state.connection;
}

export async function bootstrap(
  options: BootstrapOptions = {},
): Promise<BootstrapContext> {
  const syncSchedules = options.syncSchedules ?? [];
  const policies = options.policies ?? bridgekitSyncPolicies;
  const dependencies = {
    ...defaultDependencies,
    ...options.dependencies,
  };

  let contractRegistry: ContractRegistry;
  let operationRegistry: ActionOperationRegistry;
  let processReactionRegistry: ProcessReactionRegistry;
  let driverRegistry: ActionDeliveryDriverRegistry;
  let contribution: HostContribution | undefined;
  let entityPersistence =
    getEntityPersistenceContribution(bridgekitSystemContribution);
  let registry = options.registry ?? bridgekitSystemRegistry;
  try {
    if (options.contribution !== undefined) {
      contribution = dependencies.validateHostContribution(
        options.contribution,
        bridgekitSystemContribution,
      );
      entityPersistence = mergeEntityPersistenceContributions(
        entityPersistence,
        getEntityPersistenceContribution(contribution),
      );
      registry = {
        ...registry,
        ...Object.fromEntries(
          contribution.systems.map((system) => [
            system.name,
            {
              enabled: system.enabled,
              description: system.label,
            },
          ]),
        ),
      };
    }
    contractRegistry = dependencies.createContractRegistry(
      contribution === undefined
        ? undefined
        : {
            canonicalEntities: [
              ...bridgekitSystemContribution.canonicalEntities,
              ...contribution.canonicalEntities,
            ],
            systems: [
              ...bridgekitSystemContribution.systems,
              ...contribution.systems,
            ],
            contracts: [
              ...bridgekitSystemContribution.contracts,
              ...contribution.contracts,
            ],
            transforms: [
              ...bridgekitSystemContribution.transforms,
              ...contribution.transforms,
            ],
          },
    );
    dependencies.validateRegistry(registry);
    dependencies.validatePolicies(policies, registry);
    operationRegistry = new RuntimeActionOperationRegistry();
    registerActionOperationContributions(
      operationRegistry,
      bridgekitSystemContribution.operations,
    );
    registerActionOperationContributions(
      operationRegistry,
      contribution?.operations ?? [],
    );
    processReactionRegistry =
      createBridgekitProcessReactionRegistry(contractRegistry);
    registerProcessReactionContributions(
      processReactionRegistry,
      contribution?.processes ?? [],
    );
    if (
      contributionRequiresProcessingModule(contribution)
      && options.processReactionModule === undefined
      && options.workerJobs === undefined
    ) {
      throw new Error(
        'Host processing contributions require a processReactionModule for isolated workers',
      );
    }
    if (
      contribution?.drivers.length
      && options.actionDeliveryDriverModule === undefined
      && options.workerJobs === undefined
    ) {
      throw new Error(
        'Driver contributions require an actionDeliveryDriverModule for isolated workers',
      );
    }
  } catch (error) {
    throw bootstrapError(1, 'registry validation', error);
  }

  let systemConfigs: SystemConfigs;
  let mockOutbound: boolean;
  try {
    systemConfigs = dependencies.validateSystemConfigs(
      options.environment,
      registry,
    );
    mockOutbound =
      (options.environment?.MOCK_OUTBOUND ?? config.mockOutbound) === 'true';
    driverRegistry = createActionDeliveryDriverRegistry(
      [
        ...bridgekitSystemContribution.drivers,
        ...(contribution?.drivers ?? []),
      ],
      systemConfigs,
      mockOutbound,
    );
  } catch (error) {
    throw bootstrapError(2, 'environment validation', error);
  }

  let database: DatabaseConnection | undefined;
  try {
    const appConfig = systemConfigs.app;
    if (!appConfig) {
      throw new Error('APP system configuration is required');
    }
    if (appConfig.type !== 'sqlite') {
      throw new Error('APP system connection must use sqlite');
    }
    database = dependencies.initializeDatabase(
      appConfig.connectionString,
      contractRegistry,
      entityPersistence,
    );
    checkAppPersistenceHealth(database);
  } catch (error) {
    if (database !== undefined) {
      try {
        database.close();
      } catch (closeError) {
        dependencies.logger.error(
          '[bootstrap] Failed to close APP database after connectivity failure:',
          closeError,
        );
      }
    }
    throw bootstrapError(3, 'APP database initialization', error);
  }
  if (database === undefined) {
    throw bootstrapError(
      3,
      'APP database initialization',
      new Error('APP database was not initialized'),
    );
  }

  const connections: Record<string, SystemConnectionState> = {};
  for (const [name, systemConfig] of Object.entries(systemConfigs)) {
    if (name === 'app') continue;

    try {
      const connection = await dependencies.initializeSystemConnection(
        name,
        systemConfig,
      );
      connections[name] = {
        status: 'connected',
        connection,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      connections[name] = {
        status: 'unavailable',
        error: message,
      };
      dependencies.logger.warn(
        `[bootstrap] System ${name} is unavailable: ${message}`,
      );
    }
  }

  const workers = options.workerJobs
    ?? createDefaultWorkerJobs(
      systemConfigs,
      operationRegistry,
      mockOutbound,
      contributionRequiresProcessingModule(contribution)
        ? options.processReactionModule
        : undefined,
      contribution?.drivers.length
        ? options.actionDeliveryDriverModule
        : undefined,
      syncSchedules,
    );
  const syncScheduleService = new SyncScheduleService(database);
  for (const definition of syncSchedules) {
    try {
      syncScheduleService.register(definition);
    } catch (error) {
      database.close();
      throw bootstrapError(4, 'schedule registration', error);
    }
  }
  let scheduler: WorkerScheduler | undefined;
  try {
    scheduler = dependencies.createWorkerScheduler({
      root: workerRoot,
      jobs: workers,
    });
    await scheduler.start();
  } catch (error) {
    if (typeof scheduler !== 'undefined') {
      try {
        await scheduler.stop();
      } catch (stopError) {
        dependencies.logger.error(
          '[bootstrap] Failed to stop worker scheduler after startup failure:',
          stopError,
        );
      }
    }
    database.close();
    throw bootstrapError(5, 'worker initialization', error);
  }

  if (scheduler === undefined) {
    database.close();
    throw bootstrapError(
      5,
      'worker initialization',
      new Error('Worker scheduler was not created'),
    );
  }

  const enabledSystems = Object.entries(registry)
    .filter(([, system]) => system.enabled)
    .map(([name]) => name);
  const syncPolicies = policies.map(
    (policy) => `${policy.source} -> ${policy.target} (${policy.entity})`,
  );
  dependencies.logger.info(
    `[bootstrap] Enabled systems: ${enabledSystems.join(', ') || '(none)'}`,
  );
  dependencies.logger.info(
    `[bootstrap] Sync policies: ${syncPolicies.join(', ') || '(none)'}`,
  );
  dependencies.logger.info(
    `[bootstrap] System connections: ${Object.entries(connections)
      .map(([name, connection]) => {
        const suffix = connection.status === 'connected'
          ? 'connected'
          : `unavailable (${connection.error})`;
        return `${name} ${suffix}`;
      })
      .join(', ') || '(none)'}`,
  );
  dependencies.logger.info(
    `[bootstrap] Workers: ${workers
      .map((worker) => `${worker.name} (${worker.interval}ms)`)
      .join(', ') || '(none)'}`,
  );

  return {
    config: {
      registry,
      policies,
      systems: systemConfigs,
    },
    database,
    connections,
    workers,
    scheduler,
    contractRegistry,
    operationRegistry,
    processReactionRegistry,
    driverRegistry,
    entityPersistence,
    syncSchedules,
    syncScheduleService,
    ...(contribution === undefined ? {} : { contribution }),
  };
}

function contributionRequiresProcessingModule(
  contribution: HostContribution | undefined,
): boolean {
  return contribution !== undefined && (
    contribution.processes.length > 0 ||
    contribution.migrations.length > 0 ||
    contribution.entityRepositories.length > 0 ||
    contribution.materializers.length > 0 ||
    Object.keys(contribution.mappingSystemIds).length > 0
  );
}

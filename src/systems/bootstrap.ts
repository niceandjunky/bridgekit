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
import type { SystemConfig, SystemConfigs } from '../env.js';
import {
  checkAppPersistenceHealth,
  initializeDatabase,
  type DatabaseConnection,
} from '../engine/persistence/database.js';
import {
  createContractRegistry as createRegistry,
} from './contracts/registry.js';
import {
  defineEngineConfiguration,
  validateEngineConnectionReferences,
  type EngineConfiguration,
  type EngineConfigurationInput,
  type EngineRuntimePolicy,
} from '../engine/engine-configuration.js';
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
  ProcessReactionRegistry as RuntimeProcessReactionRegistry,
  registerProcessReactionContributions,
} from '../engine/contracts/process-reaction.js';
import type {
  ProcessReactionRegistry,
} from '../engine/contracts/process-reaction.js';
import {
  createActionDeliveryDriverRegistry,
  type ActionDeliveryDriverRegistry,
  type SystemConnectionAvailability,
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
  engineConfiguration?: EngineConfiguration;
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
  configuration?: EngineConfigurationInput;
  validatedConfiguration?: EngineConfiguration;
  contribution?: HostContributionInput;
  processReactionModule?: string;
  actionDeliveryDriverModule?: string;
  registry?: Readonly<Record<string, SystemRegistryEntry>>;
  policies?: readonly SyncPolicy[];
  environment?: Readonly<Record<string, string | undefined>>;
  workerJobs?: readonly BootstrapWorker[];
  syncSchedules?: readonly SyncScheduleDefinition[];
  startWorkers?: boolean;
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
  policy: EngineRuntimePolicy,
  systemConnectionAvailability: SystemConnectionAvailability,
  mappingSystemIds: Readonly<Record<string, string>>,
  registryConfiguration?: RegistryConfiguration,
  processReactionModule?: string,
  actionDeliveryDriverModule?: string,
  syncSchedules: readonly SyncScheduleDefinition[] = [],
  includeCompatibilityContribution = true,
  syncBootstrapProcessModule?: string,
  syncProcessModule?: string,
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
      interval: policy.processingIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          dbPath: appConnection,
          driver: appConfig.type,
          processingIntervalSeconds: policy.processingIntervalSeconds,
          operationContracts: operationRegistry.serialize(),
          triggerProcessingMaxAttempts:
            policy.triggerProcessingMaxAttempts,
          stuckThresholdSeconds: policy.stuckThresholdSeconds,
          registryConfiguration: registryConfiguration ?? {
            systems: [],
            canonicalEntities: [],
            contracts: [],
            transforms: [],
          },
          mappingSystemIds,
          processReactionModules: [
            ...(includeCompatibilityContribution
              ? [bridgekitContributionModule]
              : []),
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
      interval: policy.processingIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          dbPath: appConnection,
          driver: appConfig.type,
          systemConnections,
          actionDeliveryDriverModules: [
            ...(includeCompatibilityContribution
              ? [bridgekitContributionModule]
              : []),
            ...(actionDeliveryDriverModule === undefined
              ? []
              : [actionDeliveryDriverModule]),
          ],
          hostContributionModules: [
            ...(includeCompatibilityContribution
              ? [bridgekitContributionModule]
              : []),
            ...(processReactionModule === undefined
              ? []
              : [processReactionModule]),
          ],
          mockOutbound,
          operationContracts: operationRegistry.serialize(),
          actionDeliveryMaxAttempts: policy.actionDeliveryMaxAttempts,
          stuckThresholdSeconds: policy.stuckThresholdSeconds,
          systemConnectionAvailability,
          mappingSystemIds,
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
          dbPath: appConnection,
          driver: appConfig.type,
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
          dbPath: appConnection,
          schedules: syncSchedules,
          systemConnections,
          bootstrapProcessModule: syncBootstrapProcessModule
            ?? path.join(
              path.dirname(modulePath),
              `bootstrap-process${workerExtension}`,
            ),
          syncProcessModule: syncProcessModule
            ?? path.join(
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
  createContractRegistry: (configuration) => {
    if (configuration === undefined) {
      throw new Error('A Registry Configuration is required');
    }
    return createRegistry(configuration);
  },
  validateHostContribution,
  validateRegistry,
  validatePolicies,
  validateSystemConfigs: () => {
    throw new Error('Compatibility environment configuration is not loaded');
  },
  initializeDatabase,
  initializeSystemConnection: async (name, config) => {
    if (config.type === 'api') {
      return config;
    }
    if (config.type === 'sqlite') {
      return new Database(config.connectionString, {
        fileMustExist: true,
      });
    }

    throw new Error(`No connection initializer is registered for ${name}`);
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
  if (
    options.configuration !== undefined
    && options.validatedConfiguration !== undefined
  ) {
    throw new Error(
      'Bootstrap accepts either configuration or validatedConfiguration',
    );
  }
  const hasExplicitConfiguration =
    options.configuration !== undefined
    || options.validatedConfiguration !== undefined;
  const compatibility = !hasExplicitConfiguration
    ? await import('./contribution.js')
    : undefined;
  const compatibilityEnvironment = !hasExplicitConfiguration
    ? await import('../env.js')
    : undefined;
  let syncSchedules = options.syncSchedules ?? [];
  const policies = options.policies
    ?? compatibility?.bridgekitSyncPolicies
    ?? [];
  const dependencies = {
    ...defaultDependencies,
    ...options.dependencies,
    validateSystemConfigs: options.dependencies?.validateSystemConfigs
      ?? compatibilityEnvironment?.validateSystemConfigs
      ?? defaultDependencies.validateSystemConfigs,
  };

  let contractRegistry: ContractRegistry;
  let operationRegistry: ActionOperationRegistry;
  let processReactionRegistry: ProcessReactionRegistry;
  let driverRegistry: ActionDeliveryDriverRegistry;
  let contribution: HostContribution | undefined;
  let engineConfiguration: EngineConfiguration | undefined;
  let registryConfiguration: RegistryConfiguration | undefined;
  let workerRegistryConfiguration: RegistryConfiguration | undefined;
  let entityPersistence = !hasExplicitConfiguration
    ? getEntityPersistenceContribution(
        compatibility!.bridgekitSystemContribution,
      )
    : undefined;
  let registry = !hasExplicitConfiguration
    ? options.registry ?? compatibility!.bridgekitSystemRegistry
    : undefined;
  try {
    if (hasExplicitConfiguration) {
      const configuration = options.validatedConfiguration
        ?? (
          options.configuration === undefined
            ? undefined
            : defineEngineConfiguration(options.configuration)
        );
      if (configuration === undefined) {
        throw new Error('Explicit Engine Configuration is required');
      }
      engineConfiguration = configuration;
      const declaredContribution = engineConfiguration.integration;
      workerRegistryConfiguration =
        registryConfigurationFromContribution(declaredContribution);
      if (declaredContribution.contributionModule === undefined) {
        contribution = declaredContribution;
      } else {
        const contributionModule = await import(
          declaredContribution.contributionModule
        ) as { default: HostContributionInput };
        workerRegistryConfiguration =
          registryConfigurationWithoutLoadedContributions(
            declaredContribution,
            contributionModule.default,
          );
        contribution = dependencies.validateHostContribution(
          mergeHostContributionInputs(
            declaredContribution,
            contributionModule.default,
          ),
        );
        engineConfiguration = {
          ...engineConfiguration,
          integration: contribution,
        };
      }
      validateEngineConnectionReferences(
        engineConfiguration.systemConnections,
        contribution,
      );
      if (!contributionRequiresProcessingModule(contribution)) {
        workerRegistryConfiguration =
          registryConfigurationFromContribution(contribution);
      }
      syncSchedules = options.syncSchedules ?? contribution.syncSchedules ?? [];
      if (syncSchedules.length > 0) {
        const syncBootstrapProcessModule =
          contribution.syncBootstrapProcessModule;
        const syncProcessModule =
          contribution.syncProcessModule;
        if (
          syncBootstrapProcessModule === undefined
          || syncProcessModule === undefined
        ) {
          throw new Error(
            'Explicit schedules require syncBootstrapProcessModule and syncProcessModule',
          );
        }
        const syncBootstrapModule = await import(
          syncBootstrapProcessModule
        ) as Record<string, unknown>;
        const syncClaimModule = await import(
          syncProcessModule
        ) as Record<string, unknown>;
        if (typeof syncBootstrapModule.processSyncBootstrap !== 'function') {
          throw new Error(
            `Bootstrap process module ${syncBootstrapProcessModule} does not export processSyncBootstrap`,
          );
        }
        if (typeof syncClaimModule.processSyncClaim !== 'function') {
          throw new Error(
            `Sync process module ${syncProcessModule} does not export processSyncClaim`,
          );
        }
      }
      entityPersistence = getEntityPersistenceContribution(contribution);
      registry = {
        app: { enabled: true },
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
    } else if (options.contribution !== undefined) {
      if (compatibility === undefined) {
        throw new Error('Compatibility contribution is not loaded');
      }
      contribution = dependencies.validateHostContribution(
        options.contribution,
        compatibility.bridgekitSystemContribution,
      );
      if (entityPersistence === undefined) {
        throw new Error('Compatibility persistence contribution is required');
      }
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
    if (
      registry === undefined ||
      entityPersistence === undefined
    ) {
      throw new Error('Engine configuration did not produce a registry');
    }
    if (engineConfiguration !== undefined) {
      if (contribution === undefined) {
        throw new Error(
          'Engine configuration did not produce an Integration Definition',
        );
      }
      registryConfiguration = {
        canonicalEntities: [...contribution.canonicalEntities],
        systems: [...contribution.systems],
        contracts: [...contribution.contracts],
        transforms: [...contribution.transforms],
      };
    } else {
      if (compatibility === undefined) {
        throw new Error('Compatibility contribution is not loaded');
      }
      registryConfiguration = {
        canonicalEntities: [
          ...compatibility.bridgekitSystemContribution.canonicalEntities,
          ...(contribution?.canonicalEntities ?? []),
        ],
        systems: [
          ...compatibility.bridgekitSystemContribution.systems,
          ...(contribution?.systems ?? []),
        ],
        contracts: [
          ...compatibility.bridgekitSystemContribution.contracts,
          ...(contribution?.contracts ?? []),
        ],
        transforms: [
          ...compatibility.bridgekitSystemContribution.transforms,
          ...(contribution?.transforms ?? []),
        ],
      };
    }
    contractRegistry = dependencies.createContractRegistry(
      registryConfiguration,
    );
    dependencies.validateRegistry(registry);
    dependencies.validatePolicies(policies, registry);
    operationRegistry = new RuntimeActionOperationRegistry();
    registerActionOperationContributions(
      operationRegistry,
      engineConfiguration === undefined
        ? compatibility!.bridgekitSystemContribution.operations
        : [],
    );
    registerActionOperationContributions(
      operationRegistry,
      contribution?.operations ?? [],
    );
    processReactionRegistry = engineConfiguration === undefined
      ? compatibility!.createBridgekitProcessReactionRegistry(contractRegistry)
      : new RuntimeProcessReactionRegistry();
    registerProcessReactionContributions(
      processReactionRegistry,
      contribution?.processes ?? [],
    );
    if (
      contributionRequiresProcessingModule(contribution)
      && options.processReactionModule === undefined
      && contribution?.contributionModule === undefined
      && options.workerJobs === undefined
    ) {
      throw new Error(
        'Host processing contributions require a processReactionModule for isolated workers',
      );
    }
    if (
      contribution?.drivers.length
      && options.actionDeliveryDriverModule === undefined
      && contribution?.contributionModule === undefined
      && options.workerJobs === undefined
    ) {
      throw new Error(
        'Driver contributions require an actionDeliveryDriverModule for isolated workers',
      );
    }
  } catch (error) {
    throw bootstrapError(1, 'registry validation', error);
  }
  if (registryConfiguration === undefined) {
    throw bootstrapError(
      1,
      'registry validation',
      new Error('Engine configuration did not produce Registry Configuration'),
    );
  }

  let systemConfigs: SystemConfigs;
  let mockOutbound: boolean;
  try {
    if (engineConfiguration === undefined) {
      systemConfigs = dependencies.validateSystemConfigs(
        options.environment,
        registry,
      );
      mockOutbound =
        (
          options.environment?.MOCK_OUTBOUND
          ?? compatibilityEnvironment!.config.mockOutbound
        ) === 'true';
    } else {
      systemConfigs = {
        app: engineConfiguration.appDatabase,
        ...engineConfiguration.systemConnections,
      };
      mockOutbound = engineConfiguration.policy.mockOutbound;
    }
    driverRegistry = createActionDeliveryDriverRegistry(
      [
        ...(engineConfiguration === undefined
          ? compatibility!.bridgekitSystemContribution.drivers
          : []),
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
  const closedConnections = new Set<unknown>();
  if (engineConfiguration !== undefined) {
    for (const system of engineConfiguration.integration.systems) {
      if (
        system.enabled &&
        engineConfiguration.systemConnections[system.name] === undefined
      ) {
        connections[system.name] = {
          status: 'unavailable',
          error: 'No System Connection configured',
        };
      }
    }
  }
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
      engineConfiguration?.policy ?? {
        role: 'all',
        processingIntervalSeconds:
          compatibilityEnvironment!.config.processingIntervalSeconds,
        triggerProcessingMaxAttempts:
          compatibilityEnvironment!.config.triggerProcessingMaxAttempts,
        actionDeliveryMaxAttempts:
          compatibilityEnvironment!.config.actionDeliveryMaxAttempts,
        stuckThresholdSeconds:
          compatibilityEnvironment!.config.stuckThresholdSeconds,
        cleanupIntervalSeconds:
          compatibilityEnvironment!.config.cleanupIntervalSeconds,
        retentionDays: compatibilityEnvironment!.config.retentionDays,
        syncLogRetentionDays:
          compatibilityEnvironment!.config.syncLogRetentionDays,
        mockOutbound,
      },
      Object.fromEntries(
        Object.entries(connections).map(([name, state]) => [
          name,
          state.status === 'connected'
            ? { status: 'connected' as const }
            : { status: 'unavailable' as const, error: state.error },
        ]),
      ),
      contribution?.mappingSystemIds ?? {},
      engineConfiguration === undefined
        ? undefined
        : workerRegistryConfiguration,
      contributionRequiresProcessingModule(contribution)
        ? options.processReactionModule
          ?? contribution?.contributionModule
        : undefined,
      contribution?.drivers.length
        ? options.actionDeliveryDriverModule
          ?? contribution?.contributionModule
        : undefined,
      syncSchedules,
      engineConfiguration === undefined,
      engineConfiguration?.integration.syncBootstrapProcessModule,
      engineConfiguration?.integration.syncProcessModule,
    );
  const syncScheduleService = new SyncScheduleService(database);
  for (const definition of syncSchedules) {
    try {
      syncScheduleService.register(definition);
    } catch (error) {
      await cleanupFailedBootstrap(
        database,
        connections,
        dependencies.logger,
        closedConnections,
      );
      throw bootstrapError(4, 'schedule registration', error);
    }
  }
  let scheduler: WorkerScheduler | undefined;
  try {
    scheduler = dependencies.createWorkerScheduler({
      root: workerRoot,
      jobs: workers,
    });
    if (options.startWorkers !== false) {
      await scheduler.start();
    }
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
    await cleanupFailedBootstrap(
      database,
      connections,
      dependencies.logger,
      closedConnections,
    );
    throw bootstrapError(5, 'worker initialization', error);
  }

  if (scheduler === undefined) {
    await cleanupFailedBootstrap(
      database,
      connections,
      dependencies.logger,
      closedConnections,
    );
    throw bootstrapError(
      5,
      'worker initialization',
      new Error('Worker scheduler was not created'),
    );
  }
  const schedulerStart = scheduler.start.bind(scheduler);
  const schedulerStop = scheduler.stop.bind(scheduler);
  let schedulerStopPromise: Promise<void> | undefined;
  const runtimeScheduler: WorkerScheduler = {
    start: schedulerStart,
    stop: () => {
      schedulerStopPromise ??= (async () => {
        try {
          await schedulerStop();
        } finally {
          await closeSystemConnections(
            connections,
            dependencies.logger,
            closedConnections,
          );
        }
      })();
      return schedulerStopPromise;
    },
  };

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
    ...(engineConfiguration === undefined ? {} : { engineConfiguration }),
    config: {
      registry,
      policies,
      systems: systemConfigs,
    },
    database,
    connections,
    workers,
    scheduler: runtimeScheduler,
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

async function cleanupFailedBootstrap(
  database: DatabaseConnection,
  connections: Readonly<Record<string, SystemConnectionState>>,
  logger: BootstrapLogger,
  closedConnections: Set<unknown>,
): Promise<void> {
  await closeSystemConnections(connections, logger, closedConnections);
  database.close();
}

async function closeSystemConnections(
  connections: Readonly<Record<string, SystemConnectionState>>,
  logger: BootstrapLogger,
  closedConnections: Set<unknown>,
): Promise<void> {
  for (const [name, state] of Object.entries(connections)) {
    if (state.status !== 'connected') continue;
    const close = (
      state.connection as { close?: () => unknown } | null | undefined
    )?.close;
    if (
      typeof close !== 'function'
      || closedConnections.has(state.connection)
    ) {
      continue;
    }
    closedConnections.add(state.connection);
    try {
      await close.call(state.connection);
    } catch (error) {
      logger.error(
        `[bootstrap] Failed to close System ${name} connection:`,
        error,
      );
    }
  }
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

function mergeHostContributionInputs(
  declared: HostContribution,
  loaded: HostContributionInput,
): HostContributionInput {
  return {
    ...declared,
    systems: mergeUniqueContributions(
      declared.systems,
      loaded.systems ?? [],
      ({ name }) => name,
    ),
    canonicalEntities: mergeUniqueContributions(
      declared.canonicalEntities,
      loaded.canonicalEntities ?? [],
      ({ name }) => name,
    ),
    contracts: mergeUniqueContributions(
      declared.contracts,
      loaded.contracts ?? [],
      ({ name }) => name,
    ),
    transforms: mergeUniqueContributions(
      declared.transforms,
      loaded.transforms ?? [],
      ({ name }) => name,
    ),
    operations: mergeUniqueContributions(
      declared.operations,
      loaded.operations ?? [],
      ({ operation }) => operation,
    ),
    processes: mergeUniqueContributions(
      declared.processes,
      loaded.processes ?? [],
      ({ name }) => name,
    ),
    drivers: mergeUniqueContributions(
      declared.drivers,
      loaded.drivers ?? [],
      ({ name }) => name,
    ),
    entityRepositories: mergeUniqueContributions(
      declared.entityRepositories,
      loaded.entityRepositories ?? [],
      ({ name }) => name,
    ),
    migrations: mergeUniqueContributions(
      declared.migrations,
      loaded.migrations ?? [],
      ({ name }) => name,
    ),
    materializers: mergeUniqueContributions(
      declared.materializers,
      loaded.materializers ?? [],
      ({ name }) => name,
    ),
    syncSchedules: mergeUniqueContributions(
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

function mergeUniqueContributions<T>(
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

function registryConfigurationWithoutLoadedContributions(
  declared: HostContribution,
  loaded: HostContributionInput,
): RegistryConfiguration {
  const loadedSystems = new Set(
    (loaded.systems ?? []).map(({ name }) => name),
  );
  const loadedCanonicalEntities = new Set(
    (loaded.canonicalEntities ?? []).map(({ name }) => name),
  );
  const loadedContracts = new Set(
    (loaded.contracts ?? []).map(({ name }) => name),
  );
  const loadedTransforms = new Set(
    (loaded.transforms ?? []).map(({ name }) => name),
  );
  return {
    systems: declared.systems.filter(({ name }) => !loadedSystems.has(name)),
    canonicalEntities: declared.canonicalEntities.filter(
      ({ name }) => !loadedCanonicalEntities.has(name),
    ),
    contracts: declared.contracts.filter(
      ({ name }) => !loadedContracts.has(name),
    ),
    transforms: declared.transforms.filter(
      ({ name }) => !loadedTransforms.has(name),
    ),
  };
}

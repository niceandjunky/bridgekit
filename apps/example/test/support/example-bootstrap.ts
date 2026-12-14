// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  validatePolicies,
  validateRegistry,
  type SyncPolicy,
  type SystemRegistryEntry,
} from '../../src/systems/registry.js';
import type { SystemConfig, SystemConfigs } from '../../src/env.js';
import {
  checkAppPersistenceHealth,
  createSqliteAsyncAppPersistence,
  initializeDatabase,
  type DatabaseConnection,
} from '../../../../packages/engine/src/persistence/database.js';
import {
  SyncScheduleService,
} from '../../../../packages/engine/src/sync/schedule.js';
import {
  FastifyBreeRuntimeHost,
} from '../../../../packages/engine/src/fastify-bree-runtime-host.js';
import {
  createEngineWorkerJobs,
  type EngineWorkerJob,
} from '../../../../packages/engine/src/worker-jobs.js';
import {
  createContractRegistry as createRegistry,
} from '../../../../packages/engine/src/contracts/contract-registry.js';
import {
  defineEngineConfiguration,
  validateEngineConnectionReferences,
  type EngineConfiguration,
  type EngineConfigurationInput,
} from '../../../../packages/engine/src/engine-configuration.js';
import type {
  ContractRegistry,
  RegistryConfiguration,
} from '../../../../packages/engine/src/contracts/contract-types.js';
import {
  getEntityPersistenceContribution,
  validateHostContribution,
  type HostContribution,
  type HostContributionInput,
} from '../../../../packages/engine/src/contracts/host-contribution.js';
import {
  ActionOperationRegistry as RuntimeActionOperationRegistry,
  registerActionOperationContributions,
  type ActionOperationRegistry,
} from '../../../../packages/engine/src/contracts/action-operation.js';
import {
  ProcessReactionRegistry as RuntimeProcessReactionRegistry,
  registerProcessReactionContributions,
} from '../../../../packages/engine/src/contracts/process-reaction.js';
import type {
  ProcessReactionRegistry,
} from '../../../../packages/engine/src/contracts/process-reaction.js';
import {
  createActionDeliveryDriverRegistry,
  type ActionDeliveryDriverRegistry,
} from '../../../../packages/engine/src/contracts/action-delivery-driver.js';
import {
  mergeEntityPersistenceContributions,
  type AsyncEntityPersistenceContribution,
} from '../../../../packages/engine/src/contracts/entity-persistence.js';
import type {
  SyncScheduleDefinition,
} from '../../../../packages/engine/src/contracts/sync-schedule.js';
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
  entityPersistence: AsyncEntityPersistenceContribution;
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

export type BootstrapWorker = EngineWorkerJob;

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
    entityPersistence?: AsyncEntityPersistenceContribution,
  ) => DatabaseConnection | Promise<DatabaseConnection>;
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
const workerExtension = path.extname(modulePath);
const systemModuleRoot = path.resolve(
  path.dirname(modulePath),
  '../../src/systems',
);
const bridgekitEnvironmentModule = path.join(
  path.dirname(systemModuleRoot),
  `env${workerExtension}`,
);
const bridgekitContributionModule = path.join(
  systemModuleRoot,
  `contribution${workerExtension}`,
);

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
    throw new Error('Example environment configuration is not loaded');
  },
  initializeDatabase: async (
    dbPath,
    contractRegistry,
    entityPersistence,
  ) => {
    const database = initializeDatabase(
      dbPath,
      contractRegistry,
      entityPersistence,
      {},
      entityPersistence === undefined,
    );
    if (entityPersistence !== undefined) {
      await createSqliteAsyncAppPersistence(database).migrate(
        entityPersistence,
        contractRegistry,
      );
    }
    return database;
  },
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
  createWorkerScheduler: ({ jobs }) => {
    const runtimeHost = new FastifyBreeRuntimeHost();
    return {
      start: () => runtimeHost.startWorkers(jobs),
      stop: () => runtimeHost.stop(),
    };
  },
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
  const exampleContribution = !hasExplicitConfiguration
    ? await import(bridgekitContributionModule)
    : undefined;
  const exampleEnvironment = !hasExplicitConfiguration
    ? await import(bridgekitEnvironmentModule)
    : undefined;
  let syncSchedules = options.syncSchedules ?? [];
  const policies = options.policies
    ?? exampleContribution?.bridgekitSyncPolicies
    ?? [];
  const dependencies = {
    ...defaultDependencies,
    ...options.dependencies,
    validateSystemConfigs: options.dependencies?.validateSystemConfigs
      ?? exampleEnvironment?.validateSystemConfigs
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
        exampleContribution!.bridgekitSystemContribution,
      )
    : undefined;
  let registry = !hasExplicitConfiguration
    ? options.registry ?? exampleContribution!.bridgekitSystemRegistry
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
      if (exampleContribution === undefined) {
        throw new Error('Example contribution is not loaded');
      }
      contribution = dependencies.validateHostContribution(
        options.contribution,
        exampleContribution.bridgekitSystemContribution,
      );
      if (entityPersistence === undefined) {
        throw new Error('Example persistence contribution is required');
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
      if (exampleContribution === undefined) {
        throw new Error('Example contribution is not loaded');
      }
      registryConfiguration = {
        canonicalEntities: [
          ...exampleContribution.bridgekitSystemContribution.canonicalEntities,
          ...(contribution?.canonicalEntities ?? []),
        ],
        systems: [
          ...exampleContribution.bridgekitSystemContribution.systems,
          ...(contribution?.systems ?? []),
        ],
        contracts: [
          ...exampleContribution.bridgekitSystemContribution.contracts,
          ...(contribution?.contracts ?? []),
        ],
        transforms: [
          ...exampleContribution.bridgekitSystemContribution.transforms,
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
        ? exampleContribution!.bridgekitSystemContribution.operations
        : [],
    );
    registerActionOperationContributions(
      operationRegistry,
      contribution?.operations ?? [],
    );
    processReactionRegistry = engineConfiguration === undefined
      ? exampleContribution!.createBridgekitProcessReactionRegistry(contractRegistry)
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
          ?? exampleEnvironment!.config.mockOutbound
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
          ? exampleContribution!.bridgekitSystemContribution.drivers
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
    database = await dependencies.initializeDatabase(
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

  const appConfig = systemConfigs.app;
  if (appConfig === undefined || appConfig.type !== 'sqlite') {
    throw new Error('APP system connection must configure SQLite for workers');
  }
  const exampleModules = engineConfiguration === undefined
    ? [bridgekitContributionModule]
    : [];
  const processReactionModule = contributionRequiresProcessingModule(
    contribution,
  )
    ? options.processReactionModule ?? contribution?.contributionModule
    : undefined;
  const actionDeliveryDriverModule = contribution?.drivers.length
    ? options.actionDeliveryDriverModule ?? contribution.contributionModule
    : undefined;
  const workers = options.workerJobs
    ?? createEngineWorkerJobs({
      appDatabase: appConfig,
      systemConnections: Object.fromEntries(
        Object.entries(systemConfigs).filter(([name]) => name !== 'app'),
      ),
      policy: engineConfiguration?.policy ?? {
        role: 'all',
        processingIntervalSeconds:
          exampleEnvironment!.config.processingIntervalSeconds,
        triggerProcessingMaxAttempts:
          exampleEnvironment!.config.triggerProcessingMaxAttempts,
        actionDeliveryMaxAttempts:
          exampleEnvironment!.config.actionDeliveryMaxAttempts,
        stuckThresholdSeconds:
          exampleEnvironment!.config.stuckThresholdSeconds,
        cleanupIntervalSeconds:
          exampleEnvironment!.config.cleanupIntervalSeconds,
        retentionDays: exampleEnvironment!.config.retentionDays,
        syncLogRetentionDays:
          exampleEnvironment!.config.syncLogRetentionDays,
        mockOutbound,
      },
      operationContracts: operationRegistry.serialize(),
      systemConnectionAvailability: Object.fromEntries(
        Object.entries(connections).map(([name, state]) => [
          name,
          state.status === 'connected'
            ? { status: 'connected' as const }
            : { status: 'unavailable' as const, error: state.error },
        ]),
      ),
      registryConfiguration: workerRegistryConfiguration ?? {
        systems: [],
        canonicalEntities: [],
        contracts: [],
        transforms: [],
      },
      mappingSystemIds: contribution?.mappingSystemIds ?? {},
      processReactionModules: [
        ...exampleModules,
        ...(processReactionModule === undefined
          ? []
          : [processReactionModule]),
      ],
      actionDeliveryDriverModules: [
        ...exampleModules,
        ...(actionDeliveryDriverModule === undefined
          ? []
          : [actionDeliveryDriverModule]),
      ],
      hostContributionModules: [
        ...exampleModules,
        ...(processReactionModule === undefined
          ? []
          : [processReactionModule]),
      ],
      syncSchedules,
      syncBootstrapProcessModule:
        engineConfiguration?.integration.syncBootstrapProcessModule
        ?? path.join(
          systemModuleRoot,
          `bootstrap-process${workerExtension}`,
        ),
      syncProcessModule:
        engineConfiguration?.integration.syncProcessModule
        ?? path.join(
          systemModuleRoot,
          `learning/processes/hr-employee-sync${workerExtension}`,
        ),
    });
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
      root: '',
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
  return {
    systems: excludeLoadedContributions(
      declared.systems,
      loaded.systems ?? [],
    ),
    canonicalEntities: excludeLoadedContributions(
      declared.canonicalEntities,
      loaded.canonicalEntities ?? [],
    ),
    contracts: excludeLoadedContributions(
      declared.contracts,
      loaded.contracts ?? [],
    ),
    transforms: excludeLoadedContributions(
      declared.transforms,
      loaded.transforms ?? [],
    ),
  };
}

function excludeLoadedContributions<T extends { name: string }>(
  declared: readonly T[],
  loaded: readonly { name: string }[],
): T[] {
  const loadedKeys = new Set<string>(
    loaded.map(({ name }) => name),
  );
  return declared.filter(({ name }) => !loadedKeys.has(name));
}

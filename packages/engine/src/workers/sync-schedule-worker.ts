// SPDX-License-Identifier: Apache-2.0
import path from 'path';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import {
  systemConnectionAvailabilitySchema,
  systemConnectionsSchema,
} from '../contracts/action-delivery-driver.js';
import type {
  SystemConnectionAvailability,
  SystemConnectionRuntimeContext,
  SystemConnections,
} from '../contracts/action-delivery-driver.js';
import {
  syncScheduleDefinitionSchema,
  type SyncClaimProcessResult,
  type SyncRunClaim,
  type SyncScheduleAdvancementOptions,
  type SyncScheduleAdvancementOutcome,
  type SyncScheduleDefinition,
  type SyncScheduleRegistration,
} from '../contracts/sync-schedule.js';
import {
  openAsyncAppPersistence,
} from '../persistence/app-persistence.js';
import {
  type AsyncAppPersistence,
} from '../persistence/app-persistence-contract.js';
import type {
  AsyncSyncPersistenceConnection,
} from '../contracts/sync-persistence.js';
import { AsyncSyncScheduleService } from '../sync/async-schedule.js';
import { errorCategory } from '../error-category.js';
import { createContractRegistry } from '../contracts/contract-registry.js';
import type {
  RegistryConfiguration,
} from '../contracts/host-contribution.js';
import {
  composeWorkerContributions,
  loadWorkerHostContributions,
  workerRegistryConfigurationSchema,
} from '../worker-contribution-composition.js';
import { logWorkerInfo } from './worker-logger.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';
import {
  workerAppDatabaseInputSchema,
  workerAppPersistenceOptions,
  type WorkerAppDatabaseInput,
} from './worker-app-database.js';
import {
  closeExternalSystemConnections,
  externalDatabaseSessions,
  initializeExternalSystemConnections,
  type ExternalSystemConnectionState,
} from '../external-system-connections.js';

type ScheduleWorkerLogger = Pick<Console, 'info' | 'error'>;
type SyncClaimProcessor = (
  persistence: AsyncSyncPersistenceConnection,
  connections: SystemConnections,
  claim: SyncRunClaim,
  signal: AbortSignal,
  runtimeContext: SystemConnectionRuntimeContext,
) => Promise<SyncClaimProcessResult | undefined>;
/** @deprecated Temporary compatibility for broad callback registrations. */
type LegacySyncClaimProcessor = (
  persistence: AsyncAppPersistence,
  connections: SystemConnections,
  claim: SyncRunClaim,
  signal: AbortSignal,
  runtimeContext: SystemConnectionRuntimeContext,
) => Promise<SyncClaimProcessResult | undefined>;
type SyncBootstrapProcessor = (
  persistence: AsyncSyncPersistenceConnection,
  connections: SystemConnections,
  processName: string,
  runtimeContext: SystemConnectionRuntimeContext,
) => Promise<void>;
/** @deprecated Temporary compatibility for broad callback registrations. */
type LegacySyncBootstrapProcessor = (
  persistence: AsyncAppPersistence,
  connections: SystemConnections,
  processName: string,
  runtimeContext: SystemConnectionRuntimeContext,
) => Promise<void>;
type ScheduleWorkerService = Pick<
  AsyncSyncScheduleService,
  'register' | 'isBootstrapAwaitingStart' | 'advance'
> | {
  register(
    definition: SyncScheduleDefinition,
    now?: Date,
  ): SyncScheduleRegistration | Promise<SyncScheduleRegistration>;
  isBootstrapAwaitingStart(
    processName: string,
  ): boolean | Promise<boolean>;
  advance(
    definition: SyncScheduleDefinition,
    options: SyncScheduleAdvancementOptions,
  ): Promise<SyncScheduleAdvancementOutcome>;
};

export interface SyncScheduleWorkerOptions {
  workerInfoLogsEnabled?: boolean;
  owner?: string;
  now?: Date;
  clock?: () => Date;
  leaseDurationMs?: number;
  processClaim?: (
    claim: SyncRunClaim,
    signal: AbortSignal,
  ) => Promise<SyncClaimProcessResult | undefined>;
  processBootstrap?: (processName: string) => Promise<void>;
  logger?: ScheduleWorkerLogger;
}
export interface SyncScheduleWorkerData extends WorkerAppDatabaseInput {
  workerInfoLogsEnabled?: boolean;
  schedules: readonly SyncScheduleDefinition[];
  owner?: string;
  leaseDurationMs?: number;
  systemConnections?: SystemConnections;
  systemConnectionAvailability?: SystemConnectionAvailability;
  externalDatabaseSessionModule?: string;
  mockOutbound?: boolean;
  bootstrapProcessModule?: string;
  syncProcessModule?: string;
  registryConfiguration?: RegistryConfiguration;
  hostContributionModules?: readonly string[];
}

const syncScheduleWorkerDataSchema = workerAppDatabaseInputSchema.extend({
  workerInfoLogsEnabled: z.boolean().default(true),
  schedules: z.array(syncScheduleDefinitionSchema),
  owner: z.string().min(1).optional(),
  leaseDurationMs: z.number().int().positive().optional(),
  systemConnections: systemConnectionsSchema.optional(),
  systemConnectionAvailability:
    systemConnectionAvailabilitySchema.default({}),
  externalDatabaseSessionModule: z.string().min(1).optional(),
  mockOutbound: z.boolean().default(false),
  bootstrapProcessModule: z.string().min(1).optional(),
  syncProcessModule: z.string().min(1).optional(),
  registryConfiguration: workerRegistryConfigurationSchema.optional(),
  hostContributionModules: z.array(z.string().min(1)).optional(),
});

export class SyncScheduleWorker {
  private readonly owner: string;
  private readonly clock: () => Date;
  private readonly leaseDurationMs: number;
  private readonly processClaim: (
    claim: SyncRunClaim,
    signal: AbortSignal,
  ) => Promise<SyncClaimProcessResult | undefined>;
  private readonly logger: ScheduleWorkerLogger;
  private readonly workerInfoLogsEnabled: boolean;
  private readonly processBootstrap?: (processName: string) => Promise<void>;

  public constructor(
    private readonly schedules: ScheduleWorkerService,
    private readonly definitions: readonly SyncScheduleDefinition[],
    options: SyncScheduleWorkerOptions = {},
  ) {
    this.owner = options.owner ?? randomUUID();
    const fixedNow = options.now;
    this.clock = options.clock ?? (() => fixedNow ?? new Date());
    this.leaseDurationMs = options.leaseDurationMs ?? 5 * 60_000;
    this.processClaim = options.processClaim ?? (async () => undefined);
    this.processBootstrap = options.processBootstrap;
    this.logger = options.logger ?? console;
    this.workerInfoLogsEnabled =
      options.workerInfoLogsEnabled ?? true;
  }

  public async run(): Promise<number> {
    let actionsReady = 0;
    const registeredDefinitions: SyncScheduleDefinition[] = [];
    const registrationTime = this.clock();
    for (const definition of this.definitions) {
      try {
        const registration = this.schedules.register(
          definition,
          registrationTime,
        );
        if (isPromiseLike(registration)) await registration;
        registeredDefinitions.push(definition);
      } catch (error) {
        this.logger.error(
          `[sync-schedule-worker] FAILED for ${definition.processName}; ` +
            `reason=${errorCategory(error)}`,
        );
      }
    }
    if (this.processBootstrap !== undefined) {
      for (const definition of registeredDefinitions) {
        const awaitingBootstrap = this.schedules.isBootstrapAwaitingStart(
          definition.processName,
        );
        if (
          isPromiseLike(awaitingBootstrap)
            ? await awaitingBootstrap
            : awaitingBootstrap
        ) {
          continue;
        }

        try {
          await this.processBootstrap(definition.processName);
        } catch (error) {
          this.logger.error(
            `[sync-schedule-worker] Bootstrap FAILED for ` +
              `${definition.processName}; reason=${errorCategory(error)}`,
          );
        }
      }
    }
    for (const definition of this.definitions) {
      try {
        const outcome = await this.schedules.advance(definition, {
          owner: this.owner,
          clock: this.clock,
          leaseDurationMs: this.leaseDurationMs,
          processClaim: this.processClaim,
        });
        if (outcome.status === 'ACTIONS_READY') {
          actionsReady += 1;
        } else if (outcome.status === 'RETRY_RELEASED') {
          this.logger.error(
            `[sync-schedule-worker] FAILED RETRY_RELEASED for ` +
              `${definition.processName}; reason=${outcome.errorCategory}`,
          );
        } else if (outcome.status === 'LEASE_LOST') {
          this.logger.error(
            `[sync-schedule-worker] LEASE_LOST for ` +
              definition.processName,
          );
        }
      } catch (error) {
        this.logger.error(
          `[sync-schedule-worker] FAILED for ${definition.processName}; ` +
            `reason=${errorCategory(error)}`,
        );
      }
    }
    logWorkerInfo(
      `[sync-schedule-worker] Advanced ${actionsReady} schedule occurrence(s) ` +
        'to ACTIONS_READY',
      this.workerInfoLogsEnabled,
      (message) => this.logger.info(message),
    );
    return actionsReady;
  }
}

function isPromiseLike<Result>(
  value: Result | Promise<Result>,
): value is Promise<Result> {
  return value !== null
    && (typeof value === 'object' || typeof value === 'function')
    && typeof (value as Promise<Result>).then === 'function';
}

export async function runSyncScheduleWorker(
  input?: SyncScheduleWorkerData,
): Promise<number> {
  let database: AsyncAppPersistence | undefined;
  let connections:
    Readonly<Record<string, ExternalSystemConnectionState>> = {};
  try {
    const data = input === undefined
      ? undefined
      : syncScheduleWorkerDataSchema.parse(input);
    const dbPath = data?.dbPath
      ?? path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../../.data/app.db',
      );
    const hostContributions = await loadWorkerHostContributions(
      data?.hostContributionModules ?? [],
      data?.registryConfiguration,
    );
    const composed = composeWorkerContributions(
      hostContributions,
      undefined,
      data?.registryConfiguration,
    );
    database = await openAsyncAppPersistence({
      ...workerAppPersistenceOptions({
        dbPath,
        driver: data?.driver,
        appDatabase: data?.appDatabase,
        databaseSessionModule: data?.databaseSessionModule,
      }),
      entityPersistence: composed.entityPersistence,
      syncContributions: composed.syncContributions,
    }, createContractRegistry(composed.registryConfiguration));
    if (data?.mockOutbound === true) {
      return 0;
    }
    connections = await initializeExternalSystemConnections(
      data?.systemConnections ?? {},
      {
        mockOutbound: false,
        sessionModule: data?.externalDatabaseSessionModule,
        availability: data?.systemConnectionAvailability,
      },
    );
    const runtimeContext: SystemConnectionRuntimeContext = {
      databaseSessions: externalDatabaseSessions(connections),
    };
    const processBootstrap =
      data?.systemConnections === undefined ||
      data.bootstrapProcessModule === undefined
        ? undefined
        : await loadBootstrapProcessor(
            data.bootstrapProcessModule,
            database,
            data.systemConnections,
            runtimeContext,
          );
    const processClaim =
      data?.systemConnections === undefined ||
      data.syncProcessModule === undefined
        ? undefined
        : await loadClaimProcessor(
            data.syncProcessModule,
            database,
            data.systemConnections,
            runtimeContext,
          );
    return await new SyncScheduleWorker(
      new AsyncSyncScheduleService(database),
      data?.schedules ?? [],
      {
        workerInfoLogsEnabled: data?.workerInfoLogsEnabled ?? true,
        ...(data?.owner === undefined ? {} : { owner: data.owner }),
        ...(data?.leaseDurationMs === undefined
          ? {}
          : { leaseDurationMs: data.leaseDurationMs }),
        ...(processClaim === undefined ? {} : { processClaim }),
        ...(processBootstrap === undefined ? {} : { processBootstrap }),
      },
    ).run();
  } catch (error) {
    console.error(
      `[sync-schedule-worker] FAILED to run; reason=${errorCategory(error)}`,
    );
    if (database !== undefined) {
      await recordWorkerFailureBestEffort(
        database,
        'sync-schedule',
        error,
      );
    }
    return 0;
  } finally {
    try {
      await closeExternalSystemConnections(connections);
    } finally {
      await database?.close();
    }
  }
}

async function loadClaimProcessor(
  moduleReference: string,
  persistence: AsyncAppPersistence,
  connections: SystemConnections,
  runtimeContext: SystemConnectionRuntimeContext,
): Promise<SyncScheduleWorkerOptions['processClaim']> {
  const imported: Record<string, unknown> = await import(moduleReference);
  if (typeof imported.processSyncClaim !== 'function') {
    throw new Error(
      `Sync process module ${moduleReference} ` +
        'does not export processSyncClaim',
    );
  }
  const processor = imported.processSyncClaim as
    | SyncClaimProcessor
    | LegacySyncClaimProcessor;
  return (claim, signal) =>
    adaptSyncClaimProcessor(processor, persistence)(
      claim,
      signal,
      connections,
      runtimeContext,
    );
}

async function loadBootstrapProcessor(
  moduleReference: string,
  persistence: AsyncAppPersistence,
  connections: SystemConnections,
  runtimeContext: SystemConnectionRuntimeContext,
): Promise<SyncScheduleWorkerOptions['processBootstrap']> {
  const imported: Record<string, unknown> = await import(moduleReference);
  if (typeof imported.processSyncBootstrap !== 'function') {
    throw new Error(
      `Bootstrap process module ${moduleReference} ` +
        'does not export processSyncBootstrap',
    );
  }
  const processor = imported.processSyncBootstrap as
    | SyncBootstrapProcessor
    | LegacySyncBootstrapProcessor;
  return (processName) =>
    adaptSyncBootstrapProcessor(processor, persistence)(
      processName,
      connections,
      runtimeContext,
    );
}

function adaptSyncClaimProcessor(
  processor: SyncClaimProcessor | LegacySyncClaimProcessor,
  persistence: AsyncAppPersistence,
): (
  claim: SyncRunClaim,
  signal: AbortSignal,
  connections: SystemConnections,
  runtimeContext: SystemConnectionRuntimeContext,
) => Promise<SyncClaimProcessResult | undefined> {
  const focused: AsyncSyncPersistenceConnection = {
    sync: persistence.sync,
  };
  return (claim, signal, connections, runtimeContext) =>
    (processor as SyncClaimProcessor)(
      focused,
      connections,
      claim,
      signal,
      runtimeContext,
    );
}

function adaptSyncBootstrapProcessor(
  processor: SyncBootstrapProcessor | LegacySyncBootstrapProcessor,
  persistence: AsyncAppPersistence,
): (
  processName: string,
  connections: SystemConnections,
  runtimeContext: SystemConnectionRuntimeContext,
) => Promise<void> {
  const focused: AsyncSyncPersistenceConnection = {
    sync: persistence.sync,
  };
  return (processName, connections, runtimeContext) =>
    (processor as SyncBootstrapProcessor)(
      focused,
      connections,
      processName,
      runtimeContext,
    );
}

if (parentPort) {
  Promise.resolve()
    .then(() => runSyncScheduleWorker(
      syncScheduleWorkerDataSchema.parse(workerData),
    ))
    .catch((error) => {
      console.error(
        `[sync-schedule-worker] FAILED; reason=${errorCategory(error)}`,
      );
    });
}

// SPDX-License-Identifier: Apache-2.0
import path from 'path';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import type { SystemConnections } from '../contracts/action-delivery-driver.js';
import {
  syncScheduleDefinitionSchema,
  type SyncClaimProcessResult,
  type SyncRunClaim,
  type SyncScheduleDefinition,
} from '../contracts/sync-schedule.js';
import { initializeDatabase } from '../persistence/database.js';
import { SyncScheduleService } from '../sync/schedule.js';
import { errorCategory } from '../error-category.js';
import {
  getEntityPersistenceContribution,
  getSyncPersistenceContributionsFactory,
  type HostContribution,
} from '../contracts/host-contribution.js';
import type {
  SyncPersistenceContributionsFactory,
} from '../contracts/sync-persistence.js';
import {
  composeSyncPersistenceContributionFactories,
} from '../contracts/sync-persistence.js';
import {
  createEntityPersistenceContribution,
  mergeEntityPersistenceContributions,
} from '../contracts/entity-persistence.js';
import { createContractRegistry } from '../contracts/contract-registry.js';

type ScheduleWorkerLogger = Pick<Console, 'info' | 'error'>;

export interface SyncScheduleWorkerOptions {
  owner?: string;
  now?: Date;
  clock?: () => Date;
  leaseDurationMs?: number;
  processClaim?: (
    claim: SyncRunClaim,
    signal: AbortSignal,
  ) => Promise<SyncClaimProcessResult | undefined>;
  processBootstrap?: () => Promise<void>;
  logger?: ScheduleWorkerLogger;
}
export interface SyncScheduleWorkerData {
  dbPath: string;
  schedules: readonly SyncScheduleDefinition[];
  owner?: string;
  leaseDurationMs?: number;
  systemConnections?: SystemConnections;
  bootstrapProcessModule?: string;
  syncProcessModule?: string;
  hostContributionModules?: readonly string[];
}

const syncScheduleWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
  schedules: z.array(syncScheduleDefinitionSchema),
  owner: z.string().min(1).optional(),
  leaseDurationMs: z.number().int().positive().optional(),
  systemConnections: z.record(z.string(), z.union([
    z.object({
      type: z.literal('sqlite'),
      connectionString: z.string().min(1),
    }),
    z.object({
      type: z.literal('api'),
      apiUrl: z.string().min(1),
      apiToken: z.string().min(1),
    }),
  ])).optional(),
  bootstrapProcessModule: z.string().min(1).optional(),
  syncProcessModule: z.string().min(1).optional(),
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
  private readonly processBootstrap?: () => Promise<void>;

  public constructor(
    private readonly schedules: SyncScheduleService,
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
  }

  public async run(): Promise<number> {
    let claimed = 0;
    await this.processBootstrap?.();
    for (const definition of this.definitions) {
      let run: SyncRunClaim | undefined;
      try {
        const now = this.clock();
        this.schedules.register(definition, now);
        run = this.schedules.claimDue(definition.processName, {
          owner: this.owner,
          now,
          leaseDurationMs: this.leaseDurationMs,
        });
        if (run === undefined) {
          continue;
        }
        const claimedRun = this.schedules.advancePhase(
          run.id,
          this.owner,
          'POLLING',
        );
        const controller = new AbortController();
        const heartbeat = setInterval(() => {
          try {
            this.schedules.renewLease(
              claimedRun.id,
              this.owner,
              this.clock(),
              this.leaseDurationMs,
            );
          } catch (error) {
            controller.abort(error);
            this.logger.error(
              `[sync-schedule-worker] FAILED to renew Sync Run ` +
                `${claimedRun.id}; reason=${errorCategory(error)}`,
            );
          }
        }, Math.max(1, Math.floor(this.leaseDurationMs / 3)));
        heartbeat.unref();
        try {
          const processing =
            await this.processClaim(claimedRun, controller.signal);
          if (controller.signal.aborted) {
            throw controller.signal.reason;
          }
          if (processing === undefined) {
            throw new Error(
              `Sync Run ${claimedRun.id} did not publish processing evidence`,
            );
          }
          this.schedules.completeClaim(
            claimedRun.id,
            this.owner,
            processing,
          );
        } finally {
          clearInterval(heartbeat);
        }
        claimed += 1;
      } catch (error) {
        if (run !== undefined) {
          try {
            this.schedules.releaseForRetry(run.id, this.owner, error);
          } catch (retryError) {
            this.logger.error(
              `[sync-schedule-worker] FAILED to release Sync Run ${run.id}; ` +
                `reason=${errorCategory(retryError)}`,
            );
          }
        }
        this.logger.error(
          `[sync-schedule-worker] FAILED for ${definition.processName}; ` +
            `reason=${errorCategory(error)}`,
        );
      }
    }
    this.logger.info(
      `[sync-schedule-worker] Claimed ${claimed} schedule occurrence(s)`,
    );
    return claimed;
  }
}

export async function runSyncScheduleWorker(
  input?: SyncScheduleWorkerData,
): Promise<number> {
  let database: ReturnType<typeof initializeDatabase> | undefined;
  try {
    const data = input === undefined
      ? undefined
      : syncScheduleWorkerDataSchema.parse(input);
    const dbPath = data?.dbPath
      ?? path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../../.data/app.db',
      );
    const syncPersistenceContributions: SyncPersistenceContributionsFactory[] =
      [];
    let entityPersistence = createEntityPersistenceContribution({});
    const hostContributions: HostContribution[] = [];
    for (const moduleReference of data?.hostContributionModules ?? []) {
      const imported = await import(moduleReference) as {
        default: HostContribution;
      };
      hostContributions.push(imported.default);
      const factory = getSyncPersistenceContributionsFactory(imported.default);
      if (factory !== undefined) syncPersistenceContributions.push(factory);
      entityPersistence = mergeEntityPersistenceContributions(
        entityPersistence,
        getEntityPersistenceContribution(imported.default),
      );
    }
    database = initializeDatabase(
      dbPath,
      createContractRegistry({
        systems: hostContributions.flatMap(({ systems }) => systems),
        canonicalEntities:
          hostContributions.flatMap(({ canonicalEntities }) =>
            canonicalEntities),
        contracts: hostContributions.flatMap(({ contracts }) => contracts),
        transforms: hostContributions.flatMap(({ transforms }) => transforms),
      }),
      entityPersistence,
      composeSyncPersistenceContributionFactories(
        syncPersistenceContributions,
      ),
    );
    const processBootstrap =
      data?.systemConnections === undefined ||
      data.bootstrapProcessModule === undefined
        ? undefined
        : await loadBootstrapProcessor(
            data.bootstrapProcessModule,
            database,
            data.systemConnections,
          );
    const processClaim =
      data?.systemConnections === undefined ||
      data.syncProcessModule === undefined
        ? undefined
        : await loadClaimProcessor(
            data.syncProcessModule,
            database,
            data.systemConnections,
          );
    return await new SyncScheduleWorker(
      new SyncScheduleService(database),
      data?.schedules ?? [],
      {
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
    return 0;
  } finally {
    database?.close();
  }
}

async function loadClaimProcessor(
  moduleReference: string,
  database: ReturnType<typeof initializeDatabase>,
  connections: SystemConnections,
): Promise<SyncScheduleWorkerOptions['processClaim']> {
  const imported: Record<string, unknown> = await import(moduleReference);
  if (typeof imported.processSyncClaim !== 'function') {
    throw new Error(
      `Sync process module ${moduleReference} ` +
        'does not export processSyncClaim',
    );
  }
  const processor = imported.processSyncClaim as (
    database: ReturnType<typeof initializeDatabase>,
    connections: SystemConnections,
    claim: SyncRunClaim,
    signal: AbortSignal,
  ) => Promise<SyncClaimProcessResult | undefined>;
  return (claim, signal) =>
    processor(database, connections, claim, signal);
}

async function loadBootstrapProcessor(
  moduleReference: string,
  database: ReturnType<typeof initializeDatabase>,
  connections: SystemConnections,
): Promise<() => Promise<void>> {
  const imported: Record<string, unknown> = await import(moduleReference);
  if (typeof imported.processSyncBootstrap !== 'function') {
    throw new Error(
      `Bootstrap process module ${moduleReference} ` +
        'does not export processSyncBootstrap',
    );
  }
  const processor = imported.processSyncBootstrap as (
    database: ReturnType<typeof initializeDatabase>,
    connections: SystemConnections,
  ) => Promise<void>;
  return () => processor(database, connections);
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

// SPDX-License-Identifier: Apache-2.0
import path from 'path';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import {
  syncScheduleDefinitionSchema,
  type SyncRunClaim,
  type SyncScheduleDefinition,
} from '../contracts/sync-schedule.js';
import { initializeDatabase } from '../persistence/database.js';
import { SyncScheduleService } from '../sync/schedule.js';

type ScheduleWorkerLogger = Pick<Console, 'info' | 'error'>;

export interface SyncScheduleWorkerOptions {
  owner?: string;
  now?: Date;
  leaseDurationMs?: number;
  processClaim?: (claim: SyncRunClaim) => Promise<void>;
  logger?: ScheduleWorkerLogger;
}

export interface SyncScheduleWorkerData {
  dbPath: string;
  schedules: readonly SyncScheduleDefinition[];
  owner?: string;
  leaseDurationMs?: number;
}

const syncScheduleWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
  schedules: z.array(syncScheduleDefinitionSchema),
  owner: z.string().min(1).optional(),
  leaseDurationMs: z.number().int().positive().optional(),
});

export class SyncScheduleWorker {
  private readonly owner: string;
  private readonly now: Date;
  private readonly leaseDurationMs: number;
  private readonly processClaim: (claim: SyncRunClaim) => Promise<void>;
  private readonly logger: ScheduleWorkerLogger;

  public constructor(
    private readonly schedules: SyncScheduleService,
    private readonly definitions: readonly SyncScheduleDefinition[],
    options: SyncScheduleWorkerOptions = {},
  ) {
    this.owner = options.owner ?? randomUUID();
    this.now = options.now ?? new Date();
    this.leaseDurationMs = options.leaseDurationMs ?? 5 * 60_000;
    this.processClaim = options.processClaim ?? (async () => {});
    this.logger = options.logger ?? console;
  }

  public async run(): Promise<number> {
    let claimed = 0;
    for (const definition of this.definitions) {
      let run: SyncRunClaim | undefined;
      try {
        this.schedules.register(definition, this.now);
        run = this.schedules.claimDue(definition.processName, {
          owner: this.owner,
          now: this.now,
          leaseDurationMs: this.leaseDurationMs,
        });
        if (run === undefined) {
          continue;
        }
        await this.processClaim(run);
        claimed += 1;
      } catch (error) {
        if (run !== undefined) {
          try {
            this.schedules.releaseForRetry(run.id, error);
          } catch (retryError) {
            this.logger.error(
              `[sync-schedule-worker] FAILED to release Sync Run ${run.id}`,
              retryError,
            );
          }
        }
        this.logger.error(
          `[sync-schedule-worker] FAILED for ${definition.processName}`,
          error,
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
    database = initializeDatabase(dbPath);
    return await new SyncScheduleWorker(
      new SyncScheduleService(database),
      data?.schedules ?? [],
      {
        ...(data?.owner === undefined ? {} : { owner: data.owner }),
        ...(data?.leaseDurationMs === undefined
          ? {}
          : { leaseDurationMs: data.leaseDurationMs }),
      },
    ).run();
  } catch (error) {
    console.error('[sync-schedule-worker] FAILED to run:', error);
    return 0;
  } finally {
    database?.close();
  }
}

if (parentPort) {
  Promise.resolve()
    .then(() => runSyncScheduleWorker(
      syncScheduleWorkerDataSchema.parse(workerData),
    ))
    .catch((error) => {
      console.error('[sync-schedule-worker] FAILED:', error);
    });
}

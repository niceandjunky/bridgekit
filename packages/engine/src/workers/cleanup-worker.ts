// SPDX-License-Identifier: Apache-2.0
/**
 * Cleanup Worker (Bree Task)
 * 
 * Background worker that runs periodically (every 1 hour by default)
 * and deletes aged records based on retention policy.
 * 
 * Retention applies uniformly to authoritative APP records.
 * 
 * Runs in an isolated Worker Thread managed by Bree.
 * All errors are caught and logged; worker never crashes the parent.
 */

import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { recordWorkerFailureBestEffort } from './worker-failure.js';
import {
  createCompatibilityAsyncAppPersistence,
  initializeAppPersistence,
  type AsyncAppPersistence,
} from '../persistence/database.js';
import { errorCategory } from '../error-category.js';
import { logWorkerInfo } from './worker-logger.js';

export interface WorkerData {
  workerInfoLogsEnabled?: boolean;
  dbPath: string;
  driver?: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  retentionDays: number;
  syncRetentionDays?: number;
}

const cleanupWorkerDataSchema = z.object({
  workerInfoLogsEnabled: z.boolean().default(true),
  dbPath: z.string().min(1),
  driver: z.enum(['sqlite', 'postgres', 'mysql', 'mariadb']).optional(),
  retentionDays: z.number().int().positive(),
  syncRetentionDays: z.number().int().positive().optional(),
});

/**
 * Main worker function executed by Bree
 * 
 * This function is called on each interval and deletes aged records.
 */
async function runCleanupWorker(configData: WorkerData): Promise<void> {
  let db: AsyncAppPersistence | undefined;
  const workerInfoLogsEnabled = configData.workerInfoLogsEnabled ?? true;
  try {
    logWorkerInfo(
      '[cleanup-worker] Starting cleanup worker',
      workerInfoLogsEnabled,
    );

    const sqlite = initializeAppPersistence({
      connection: configData.dbPath,
      driver: configData.driver ?? 'sqlite',
    });
    const database = createCompatibilityAsyncAppPersistence(sqlite);
    db = database;

    const syncRetentionDays = configData.syncRetentionDays
      ?? configData.retentionDays;
    const syncRowsDeleted =
      await database.deleteExpiredSyncRecords(syncRetentionDays);
    const tarRowsDeleted =
      await database.deleteExpiredRecords(configData.retentionDays);

    logWorkerInfo(
      `[cleanup-worker] Cleanup completed: deleted ${tarRowsDeleted} TAR ` +
      `record(s) and ${syncRowsDeleted} Poll & Sync record(s)`,
      workerInfoLogsEnabled,
    );

  } catch (error) {
    console.error(
      `[cleanup-worker] Fatal error in cleanup worker; ` +
        `reason=${errorCategory(error)}`,
    );
    if (db) {
      await recordWorkerFailureBestEffort(db, 'cleanup', error);
    }
    throw error;
  } finally {
    await db?.close();
  }
}

// Export for direct execution and testing
export { runCleanupWorker };

// When run as a Bree worker, execute the worker function
if (parentPort) {
  Promise.resolve()
    .then(() => runCleanupWorker(
      cleanupWorkerDataSchema.parse(workerData),
    ))
    .catch((error) => {
      console.error(
        `[cleanup-worker] Unhandled error; ` +
          `reason=${errorCategory(error)}`,
      );
  });
}

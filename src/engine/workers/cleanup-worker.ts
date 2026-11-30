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

import path from 'path';
import { fileURLToPath } from 'url';
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { recordWorkerFailureBestEffort } from './worker-failure.js';
import {
  initializeAppPersistence,
  type AppPersistence,
} from '../persistence/database.js';
import { errorCategory } from '../error-category.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface WorkerData {
  dbPath: string;
  driver?: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  retentionDays: number;
  syncRetentionDays?: number;
}

const cleanupWorkerDataSchema = z.object({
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
async function runCleanupWorker(configData?: WorkerData): Promise<void> {
  let db: AppPersistence | undefined;
  try {
    console.log('[cleanup-worker] Starting cleanup worker');

    // Use provided config or fallback to environment config
    const retentionDays = configData?.retentionDays
      ?? (await import('../../env.js')).config.retentionDays;
    const dbPath = configData?.dbPath
      || path.join(__dirname, '../../../.data/app.db');

    // Open database connection
    const database = initializeAppPersistence({
      connection: dbPath,
      driver: configData?.driver ?? 'sqlite',
    });
    db = database;

    const syncRetentionDays =
      configData?.syncRetentionDays
      ?? (await import('../../env.js')).config.syncLogRetentionDays;
    const syncRowsDeleted =
      database.deleteExpiredSyncRecords(syncRetentionDays);
    const tarRowsDeleted = database.deleteExpiredRecords(retentionDays);

    console.log(
      `[cleanup-worker] Cleanup completed: deleted ${tarRowsDeleted} TAR ` +
      `record(s) and ${syncRowsDeleted} Poll & Sync record(s)`,
    );

  } catch (error) {
    console.error(
      `[cleanup-worker] Fatal error in cleanup worker; ` +
        `reason=${errorCategory(error)}`,
    );
    if (db) {
      recordWorkerFailureBestEffort(db, 'cleanup', error);
    }
    throw error;
  } finally {
    db?.close();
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

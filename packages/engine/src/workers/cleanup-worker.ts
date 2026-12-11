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
  openAsyncAppPersistence,
} from '../persistence/app-persistence.js';
import {
  type AsyncAppPersistence,
} from '../persistence/app-persistence-contract.js';
import { errorCategory } from '../error-category.js';
import { logWorkerInfo } from './worker-logger.js';
import {
  workerAppDatabaseInputSchema,
  workerAppPersistenceOptions,
  type WorkerAppDatabaseInput,
} from './worker-app-database.js';
import {
  getAsyncEngineRetention,
} from '../persistence/engine-retention.js';

export interface WorkerData extends WorkerAppDatabaseInput {
  workerInfoLogsEnabled?: boolean;
  retentionDays: number;
  syncRetentionDays?: number;
}

const cleanupWorkerDataSchema = workerAppDatabaseInputSchema.extend({
  workerInfoLogsEnabled: z.boolean().default(true),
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

    const database = await openAsyncAppPersistence(
      workerAppPersistenceOptions(configData),
    );
    db = database;

    const syncRetentionDays = configData.syncRetentionDays
      ?? configData.retentionDays;
    const result = await getAsyncEngineRetention(database).cleanup({
      tarRetentionDays: configData.retentionDays,
      syncRetentionDays,
    });

    logWorkerInfo(
      `[cleanup-worker] Cleanup completed: deleted ` +
      `${result.tarRecordsDeleted} TAR record(s) and ` +
      `${result.syncRecordsDeleted} Poll & Sync record(s)`,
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

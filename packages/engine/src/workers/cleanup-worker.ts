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
import { errorCategory } from '../error-category.js';
import { logWorkerInfo } from './worker-logger.js';
import {
  workerAppDatabaseInputSchema,
  type WorkerAppDatabaseInput,
} from './worker-app-database.js';
import { withWorkerRuntime } from './worker-runtime.js';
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
  const workerInfoLogsEnabled = configData.workerInfoLogsEnabled ?? true;
  logWorkerInfo(
    '[cleanup-worker] Starting cleanup worker',
    workerInfoLogsEnabled,
  );
  return withWorkerRuntime(configData, async ({ persistence: database }) => {
    try {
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
      await recordWorkerFailureBestEffort(database, 'cleanup', error);
      throw error;
    }
  });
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

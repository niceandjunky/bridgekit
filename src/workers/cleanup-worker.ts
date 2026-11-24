/**
 * Cleanup Worker (Bree Task)
 * 
 * Background worker that runs periodically (every 1 hour by default)
 * and deletes aged records based on retention policy.
 * 
 * Retention logic:
 * - Shipped records (shipped_to_core_at IS NOT NULL): kept for RETENTION_DAYS_SHIPPED (default 7 days)
 * - Unshipped records (shipped_to_core_at IS NULL): kept for RETENTION_DAYS_UNSHIPPED (default 30 days)
 * 
 * Runs in an isolated Worker Thread managed by Bree.
 * All errors are caught and logged; worker never crashes the parent.
 */

import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { config } from '../env.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface WorkerData {
  dbPath: string;
  retentionDaysShipped: number;
  retentionDaysUnshipped: number;
  cleanupIntervalMs: number;
}

const cleanupWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
  retentionDaysShipped: z.number().int().positive(),
  retentionDaysUnshipped: z.number().int().positive(),
  cleanupIntervalMs: z.number().int().positive(),
});

/**
 * Main worker function executed by Bree
 * 
 * This function is called on each interval and deletes aged records.
 */
async function runCleanupWorker(configData?: WorkerData): Promise<void> {
  let db: Database.Database | undefined;
  try {
    console.log('[cleanup-worker] Starting cleanup worker');

    // Use provided config or fallback to environment config
    const retentionDaysShipped = configData?.retentionDaysShipped || config.retentionDaysShipped;
    const retentionDaysUnshipped = configData?.retentionDaysUnshipped || config.retentionDaysUnshipped;
    const dbPath = configData?.dbPath || path.join(__dirname, '../../.data/core-fallback.db');

    // Open database connection
    db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 5000');

    // Execute cleanup query
    // Delete shipped records older than RETENTION_DAYS_SHIPPED
    // Delete unshipped records older than RETENTION_DAYS_UNSHIPPED
    const result = db
      .prepare(`
        DELETE FROM triggers
        WHERE 
          (shipped_to_core_at IS NOT NULL AND created_at < datetime('now', ? || ' days'))
          OR
          (shipped_to_core_at IS NULL AND created_at < datetime('now', ? || ' days'))
      `)
      .run(`-${retentionDaysShipped}`, `-${retentionDaysUnshipped}`);

    const rowsDeleted = result.changes;
    console.log(`[cleanup-worker] Cleanup completed: deleted ${rowsDeleted} aged records`);

    if (rowsDeleted > 0) {
      // Log cleanup statistics
      const shippedCount = db
        .prepare(`
          SELECT COUNT(*) as count FROM triggers
          WHERE shipped_to_core_at IS NOT NULL
        `)
        .get() as { count: number };

      const unshippedCount = db
        .prepare(`
          SELECT COUNT(*) as count FROM triggers
          WHERE shipped_to_core_at IS NULL
        `)
        .get() as { count: number };

      console.log(`[cleanup-worker] Remaining records: ${shippedCount.count} shipped, ${unshippedCount.count} unshipped`);
    }

  } catch (error) {
    console.error('[cleanup-worker] Fatal error in cleanup worker:', error);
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
    console.error('[cleanup-worker] Unhandled error:', error);
  });
}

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
  retentionDays: number;
  cleanupIntervalMs: number;
}

const cleanupWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
  retentionDays: z.number().int().positive(),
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
    const retentionDays = configData?.retentionDays ?? config.retentionDays;
    const dbPath = configData?.dbPath || path.join(__dirname, '../../.data/app.db');

    // Open database connection
    const database = new Database(dbPath);
    db = database;
    database.pragma('journal_mode = WAL');
    database.pragma('busy_timeout = 5000');

    const rowsDeleted = database.transaction(() => {
      const expiredTriggers = `
        SELECT id
        FROM triggers
        WHERE created_at < datetime('now', ? || ' days')
      `;
      const cutoff = `-${retentionDays}`;
      database.prepare(`DELETE FROM results WHERE transaction_id IN (${expiredTriggers})`)
        .run(cutoff);
      database.prepare(`
        DELETE FROM action_delivery_attempts
        WHERE action_id IN (
          SELECT id
          FROM actions
          WHERE transaction_id IN (${expiredTriggers})
        )
      `).run(cutoff);
      database.prepare(`DELETE FROM actions WHERE transaction_id IN (${expiredTriggers})`)
        .run(cutoff);
      return database.prepare(`
        DELETE FROM triggers
        WHERE created_at < datetime('now', ? || ' days')
      `).run(cutoff).changes;
    })();

    console.log(
      `[cleanup-worker] Cleanup completed: deleted ${rowsDeleted} aged records`,
    );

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

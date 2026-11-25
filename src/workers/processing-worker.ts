/**
 * Processing Worker (Bree Task)
 *
 * Background worker that runs every PROCESSING_INTERVAL_MS. It claims pending
 * Triggers and runs their matched Adapters through the TriggerProcessor.
 *
 * Runs in an isolated Worker Thread managed by Bree.
 * All errors are caught and logged; worker never crashes the parent.
 */

import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { AppDatabaseClient } from '../webhooks/app-client.js';
import { TriggerProcessor } from '../webhooks/trigger-processor.js';
import { config } from '../env.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ProcessingWorkerData {
  dbPath: string;
}

const processingWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
});

/**
 * Main worker function executed by Bree on each interval.
 */
async function runProcessingWorker(configData?: ProcessingWorkerData): Promise<number> {
  const dbPath = configData?.dbPath || path.join(__dirname, '../../.data/app.db');
  const db = new Database(dbPath);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 5000');
    const processor = new TriggerProcessor(db, {
      appClient: new AppDatabaseClient(db),
      maxAttempts: config.triggerProcessingMaxAttempts,
    });
    const processed = await processor.processPending();
    console.log(`[processing-worker] Processed ${processed} trigger(s)`);
    return processed;
  } catch (error) {
    console.error('[processing-worker] FAILED while processing triggers:', error);
    recordWorkerFailureBestEffort(db, 'processing', error);
    throw error;
  } finally {
    db.close();
  }
}

export { runProcessingWorker };

// When run as a Bree worker, execute once per interval and never crash the parent.
if (parentPort) {
  Promise.resolve()
    .then(() => runProcessingWorker(
      processingWorkerDataSchema.parse(workerData),
    ))
    .catch((error) => {
    console.error('[processing-worker] FAILED while processing triggers:', error);
  });
}

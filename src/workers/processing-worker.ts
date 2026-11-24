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
import { randomUUID } from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { AppDatabaseClient } from '../webhooks/app-client.js';
import { TriggerProcessor } from '../webhooks/trigger-processor.js';
import { HttpLearningClient } from '../targets/learning-client.js';
import { config } from '../env.js';
import { TARLogger } from '../webhooks/tar-logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ProcessingWorkerData {
  dbPath: string;
  learningApiUrl?: string;
  learningApiToken?: string;
  mockOutbound?: boolean;
}

const processingWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
  learningApiUrl: z.url().optional(),
  learningApiToken: z.string().min(1).optional(),
  mockOutbound: z.boolean().optional(),
});

/**
 * Main worker function executed by Bree on each interval.
 */
async function runProcessingWorker(configData?: ProcessingWorkerData): Promise<number> {
  const dbPath = configData?.dbPath || path.join(__dirname, '../../.data/core-fallback.db');
  const db = new Database(dbPath);
  try {
    db.pragma('journal_mode = WAL');
    const learningApiUrl = configData?.learningApiUrl ?? config.learningApiUrl;
    const learningApiToken = configData?.learningApiToken ?? config.learningApiToken;
    const processor = new TriggerProcessor(db, {
      appClient: new AppDatabaseClient(db),
      ...(learningApiUrl && learningApiToken
        ? {
            learningClient: new HttpLearningClient({
              baseUrl: learningApiUrl,
              token: learningApiToken,
              mockOutbound: configData?.mockOutbound ??
                config.mockOutbound === 'true',
            }),
          }
        : {}),
    });
    const processed = await processor.processPending();
    console.log(`[processing-worker] Processed ${processed} trigger(s)`);
    return processed;
  } catch (error) {
    console.error('[processing-worker] FAILED while processing triggers:', error);
    try {
      recordWorkerFailure(db, error);
    } catch (reportingError) {
      console.error(
        '[processing-worker] FAILED to record Core worker failure state:',
        reportingError,
      );
    }
    throw error;
  } finally {
    db.close();
  }
}

function recordWorkerFailure(db: Database.Database, error: unknown): void {
  const transactionId = randomUUID();
  const tarLogger = new TARLogger();
  const message = error instanceof Error ? error.message : String(error);
  tarLogger.logTrigger(
    db,
    transactionId,
    'bridgekit',
    'processing-worker-failed',
    transactionId,
    { message },
  );
  tarLogger.logAction(
    db,
    transactionId,
    0,
    'core-worker-status',
    null,
  );
  tarLogger.logResult(
    db,
    transactionId,
    0,
    null,
    { error: message },
    'FAILED',
    'PROCESSING_WORKER: FAILED',
  );
  tarLogger.updateTriggerStatus(db, transactionId, 'processed');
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

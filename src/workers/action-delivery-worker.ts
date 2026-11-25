import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { ActionDelivery } from '../webhooks/action-delivery.js';
import { AppDatabaseClient } from '../webhooks/app-client.js';
import { HttpLearningClient } from '../targets/learning-client.js';
import { config } from '../env.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ActionDeliveryWorkerData {
  dbPath: string;
  learningApiUrl?: string;
  learningApiToken?: string;
  mockOutbound?: boolean;
}

const actionDeliveryWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
  learningApiUrl: z.url().optional(),
  learningApiToken: z.string().min(1).optional(),
  mockOutbound: z.boolean().optional(),
});

export async function runActionDeliveryWorker(
  configData?: ActionDeliveryWorkerData,
): Promise<number> {
  const dbPath = configData?.dbPath
    || path.join(__dirname, '../../.data/app.db');
  const db = new Database(dbPath);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 5000');
    const learningApiUrl =
      configData?.learningApiUrl ?? config.learningApiUrl;
    const learningApiToken =
      configData?.learningApiToken ?? config.learningApiToken;
    const delivery = new ActionDelivery(db, {
      appClient: new AppDatabaseClient(db),
      mockOutbound: configData?.mockOutbound
        ?? config.mockOutbound === 'true',
      ...(learningApiUrl && learningApiToken
        ? {
            learningClient: new HttpLearningClient({
              baseUrl: learningApiUrl,
              token: learningApiToken,
              mockOutbound: configData?.mockOutbound
                ?? config.mockOutbound === 'true',
            }),
          }
        : {}),
      maxAttempts: config.actionDeliveryMaxAttempts,
    });
    const delivered = await delivery.processPending();
    console.log(`[action-delivery-worker] Completed ${delivered} Action attempt(s)`);
    return delivered;
  } catch (error) {
    console.error(
      '[action-delivery-worker] FAILED while delivering actions:',
      error,
    );
    recordWorkerFailureBestEffort(db, 'action-delivery', error);
    throw error;
  } finally {
    db.close();
  }
}

if (parentPort) {
  Promise.resolve()
    .then(() => runActionDeliveryWorker(
      actionDeliveryWorkerDataSchema.parse(workerData),
    ))
    .catch((error) => {
      console.error(
        '[action-delivery-worker] FAILED while delivering actions:',
        error,
      );
    });
}

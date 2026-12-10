// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import type {
  AppPersistence,
  AsyncAppPersistence,
} from '../persistence/app-persistence-contract.js';
import { TARLogger } from '../webhooks/tar-logger.js';
import { errorCategory } from '../error-category.js';

export async function recordWorkerFailure(
  db: AppPersistence | AsyncAppPersistence,
  workerName: string,
  error: unknown,
): Promise<void> {
  const transactionId = randomUUID();
  const tarLogger = new TARLogger();
  const message = error instanceof Error ? error.message : String(error);
  await tarLogger.logTrigger(
    db,
    transactionId,
    'bridgekit',
    `${workerName}-worker-failed`,
    transactionId,
    { message },
  );
  await tarLogger.logAction(
    db,
    transactionId,
    0,
    'core-worker-status',
    null,
  );
  await tarLogger.logResult(
    db,
    transactionId,
    0,
    null,
    { error: message },
    'FAILED',
    `${workerName.toUpperCase()}_WORKER: FAILED`,
  );
  await tarLogger.updateActionStatus(db, transactionId, 0, 'FAILED');
  await tarLogger.updateTriggerStatus(db, transactionId, 'processed');
}

export async function recordWorkerFailureBestEffort(
  db: AppPersistence | AsyncAppPersistence,
  workerName: string,
  error: unknown,
): Promise<void> {
  try {
    await recordWorkerFailure(db, workerName, error);
  } catch (reportingError) {
    console.error(
      `[${workerName}-worker] FAILED to record Core worker failure state; ` +
        `reason=${errorCategory(reportingError)}`,
    );
  }
}

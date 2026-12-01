// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import type { AppPersistence } from '../persistence/database.js';
import { TARLogger } from '../webhooks/tar-logger.js';
import { errorCategory } from '../error-category.js';

export function recordWorkerFailure(
  db: AppPersistence,
  workerName: string,
  error: unknown,
): void {
  const transactionId = randomUUID();
  const tarLogger = new TARLogger();
  const message = error instanceof Error ? error.message : String(error);
  tarLogger.logTrigger(
    db,
    transactionId,
    'bridgekit',
    `${workerName}-worker-failed`,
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
    `${workerName.toUpperCase()}_WORKER: FAILED`,
  );
  tarLogger.updateActionStatus(db, transactionId, 0, 'FAILED');
  tarLogger.updateTriggerStatus(db, transactionId, 'processed');
}

export function recordWorkerFailureBestEffort(
  db: AppPersistence,
  workerName: string,
  error: unknown,
): void {
  try {
    recordWorkerFailure(db, workerName, error);
  } catch (reportingError) {
    console.error(
      `[${workerName}-worker] FAILED to record Core worker failure state; ` +
        `reason=${errorCategory(reportingError)}`,
    );
  }
}

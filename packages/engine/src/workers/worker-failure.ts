// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import type {
  AppPersistence,
  AsyncAppPersistence,
} from '../persistence/app-persistence-contract.js';
import { getEngineTar } from '../persistence/engine-tar.js';
import { errorCategory } from '../error-category.js';

export async function recordWorkerFailure(
  db: AppPersistence | AsyncAppPersistence,
  workerName: string,
  error: unknown,
): Promise<void> {
  const transactionId = randomUUID();
  const message = error instanceof Error ? error.message : String(error);
  await getEngineTar(db).recordWorkerFailure({
    transactionId,
    workerName,
    message,
  });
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

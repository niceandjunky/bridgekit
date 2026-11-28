// SPDX-License-Identifier: Apache-2.0
/**
 * Processing Worker (Bree Task)
 *
 * Background worker that runs every PROCESSING_INTERVAL_SECONDS. It claims
 * pending Triggers and runs their matched Adapters through the TriggerProcessor.
 *
 * Runs in an isolated Worker Thread managed by Bree.
 * All errors are caught and logged; worker never crashes the parent.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { AppDatabaseClient } from '../webhooks/app-client.js';
import { TriggerProcessor } from '../webhooks/trigger-processor.js';
import { config } from '../env.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';
import {
  initializeAppPersistence,
  type AppPersistence,
} from '../db/database.js';
import { getPersonEmployeeRegistry } from '../systems/contracts/person-employee.registry.js';
import {
  createProcessReactionRegistry,
} from '../adapters/registry.js';
import {
  ActionOperationRegistry,
  serializableActionOperationContractSchema,
  type SerializableActionOperationContract,
} from '../engine/contracts/action-operation.js';
import type {
  ProcessReactionRegistry,
} from '../engine/contracts/process-reaction.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ProcessingWorkerData {
  dbPath: string;
  driver?: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  operationContracts: readonly SerializableActionOperationContract[];
}

const processingWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
  driver: z.enum(['sqlite', 'postgres', 'mysql', 'mariadb']).optional(),
  operationContracts: z.array(serializableActionOperationContractSchema),
});

export interface ProcessingWorkerDependencies {
  database?: AppPersistence;
  processReactionRegistry?: ProcessReactionRegistry;
}

/**
 * Main worker function executed by Bree on each interval.
 */
async function runProcessingWorker(
  configData?: ProcessingWorkerData,
  dependencies: ProcessingWorkerDependencies = {},
): Promise<number> {
  const dbPath = configData?.dbPath || path.join(__dirname, '../../.data/app.db');
  const contractRegistry = getPersonEmployeeRegistry();
  const ownsDatabase = dependencies.database === undefined;
  const db = dependencies.database ?? initializeAppPersistence({
      connection: dbPath,
      driver: configData?.driver ?? 'sqlite',
    }, contractRegistry);
  try {
    if (configData?.operationContracts === undefined) {
      throw new Error('Operation contracts are required for processing workers');
    }
    const processor = new TriggerProcessor(db, {
      appClient: new AppDatabaseClient(db),
      maxAttempts: config.triggerProcessingMaxAttempts,
      processReactionRegistry:
        dependencies.processReactionRegistry
        ?? createProcessReactionRegistry(contractRegistry),
      operationRegistry: ActionOperationRegistry.deserialize(
        configData.operationContracts,
      ),
    });
    const processed = await processor.processPending();
    console.log(`[processing-worker] Processed ${processed} trigger(s)`);
    return processed;
  } catch (error) {
    console.error('[processing-worker] FAILED while processing triggers:', error);
    recordWorkerFailureBestEffort(db, 'processing', error);
    throw error;
  } finally {
    if (ownsDatabase) {
      db.close();
    }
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

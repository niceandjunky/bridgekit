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
import { initializeAppPersistence } from '../db/database.js';
import {
  getPersonEmployeeRegistry,
  personEmployeeRegistryConfiguration,
} from '../systems/contracts/person-employee.registry.js';
import {
  createProcessReactionRegistry,
  registerProcessReactionContributions,
} from '../adapters/registry.js';
import {
  ActionOperationRegistry,
  serializableActionOperationContractSchema,
  type SerializableActionOperationContract,
} from '../engine/contracts/action-operation.js';
import {
  validateHostContribution,
  type HostContributionInput,
} from '../engine/contracts/host-contribution.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ProcessingWorkerData {
  dbPath: string;
  driver?: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  operationContracts: readonly SerializableActionOperationContract[];
  processReactionModule?: string;
}

const processingWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
  driver: z.enum(['sqlite', 'postgres', 'mysql', 'mariadb']).optional(),
  operationContracts: z.array(serializableActionOperationContractSchema),
  processReactionModule: z.string().min(1).optional(),
});

/**
 * Main worker function executed by Bree on each interval.
 */
async function runProcessingWorker(
  configData?: ProcessingWorkerData,
): Promise<number> {
  const dbPath = configData?.dbPath || path.join(__dirname, '../../.data/app.db');
  const contractRegistry = getPersonEmployeeRegistry();
  const db = initializeAppPersistence({
    connection: dbPath,
    driver: configData?.driver ?? 'sqlite',
  }, contractRegistry);
  try {
    if (configData?.operationContracts === undefined) {
      throw new Error('Operation contracts are required for processing workers');
    }
    const processReactionRegistry =
      createProcessReactionRegistry(contractRegistry);
    if (configData.processReactionModule !== undefined) {
      const contributionModule = await import(
        configData.processReactionModule
      ) as { default: HostContributionInput };
      const contribution = validateHostContribution(
        contributionModule.default,
        personEmployeeRegistryConfiguration,
      );
      registerProcessReactionContributions(
        processReactionRegistry,
        contribution.processes,
      );
    }
    const processor = new TriggerProcessor(db, {
      appClient: new AppDatabaseClient(db),
      maxAttempts: config.triggerProcessingMaxAttempts,
      processReactionRegistry,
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

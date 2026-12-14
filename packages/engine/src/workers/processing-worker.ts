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

import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { AppDatabaseClient } from '../workflows/app-client.js';
import { TriggerProcessor } from '../workflows/trigger-processor.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';
import {
  ProcessReactionRegistry,
  registerProcessReactionContributions,
} from '../contracts/process-reaction.js';
import {
  ActionOperationRegistry,
  serializableActionOperationContractSchema,
  type SerializableActionOperationContract,
} from '../contracts/action-operation.js';
import type {
  RegistryConfiguration,
} from '../contracts/host-contribution.js';
import {
  createAsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import { errorCategory } from '../error-category.js';
import { workerRegistryConfigurationSchema } from
  '../worker-contribution-composition.js';
import { logWorkerInfo } from './worker-logger.js';
import {
  requiredWorkerAppDatabaseInputSchema,
  type WorkerAppDatabaseDriver,
  type WorkerAppDatabaseInput,
} from './worker-app-database.js';
import { withWorkerRuntime } from './worker-runtime.js';

export interface ProcessingWorkerData extends WorkerAppDatabaseInput {
  workerInfoLogsEnabled?: boolean;
  driver: WorkerAppDatabaseDriver;
  processingIntervalSeconds: number;
  operationContracts: readonly SerializableActionOperationContract[];
  processReactionModules: readonly string[];
  contractRegistryModules?: readonly string[];
  triggerProcessingMaxAttempts: number;
  stuckThresholdSeconds: number;
  registryConfiguration: RegistryConfiguration;
  mappingSystemIds: Readonly<Record<string, string>>;
}

const processingWorkerDataSchema = requiredWorkerAppDatabaseInputSchema.extend({
  workerInfoLogsEnabled: z.boolean().default(true),
  processingIntervalSeconds: z.number().int().positive(),
  operationContracts: z.array(serializableActionOperationContractSchema),
  processReactionModules: z.array(z.string().min(1)),
  contractRegistryModules: z.array(z.string().min(1)).optional(),
  triggerProcessingMaxAttempts: z.number().int().positive(),
  stuckThresholdSeconds: z.number().int().positive(),
  registryConfiguration: workerRegistryConfigurationSchema,
  mappingSystemIds: z.record(z.string(), z.string()),
});

/**
 * Main worker function executed by Bree on each interval.
 */
async function runProcessingWorker(
  configData?: ProcessingWorkerData,
): Promise<number> {
  if (configData === undefined) {
    throw new Error('Processing worker configuration is required');
  }
  const config = processingWorkerDataSchema.parse(configData);
  return withWorkerRuntime({
    ...config,
    hostContributionModules: config.processReactionModules,
    registryConfigurationModules: config.contractRegistryModules,
    registryConfiguration: config.registryConfiguration,
    baseEntityPersistence: createAsyncEntityPersistenceContribution({
      mappingSystemIds: config.mappingSystemIds,
    }),
    contractRegistryMode: 'always',
  }, async ({
    persistence: db,
    hostContributions: contributions,
    composition: composed,
  }) => {
    try {
      const processReactionRegistry = new ProcessReactionRegistry();
      for (const contribution of contributions) {
        registerProcessReactionContributions(
          processReactionRegistry,
          contribution.processes,
        );
      }
      const processor = new TriggerProcessor(db, {
        appClient: new AppDatabaseClient(db, composed.entityPersistence),
        maxAttempts: config.triggerProcessingMaxAttempts,
        claimTimeoutMs: config.stuckThresholdSeconds * 1000,
        processReactionRegistry,
        operationRegistry: ActionOperationRegistry.deserialize(
          config.operationContracts,
        ),
        entityPersistence: composed.entityPersistence,
      });
      const processed = await processor.processPending();
      logWorkerInfo(
        `[processing-worker] Processed ${processed} trigger(s)`,
        config.workerInfoLogsEnabled,
      );
      return processed;
    } catch (error) {
      console.error(
        '[processing-worker] FAILED while processing triggers; ' +
          `reason=${errorCategory(error)}; message=${
            error instanceof Error ? error.message : String(error)
          }`,
      );
      await recordWorkerFailureBestEffort(db, 'processing', error);
      throw error;
    }
  });
}

export { runProcessingWorker };

// When run as a Bree worker, execute once per interval and never crash the parent.
if (parentPort) {
  Promise.resolve()
    .then(() => runProcessingWorker(
      processingWorkerDataSchema.parse(workerData),
    ))
    .catch((error) => {
      console.error(
        '[processing-worker] FAILED while processing triggers; ' +
          `reason=${errorCategory(error)}; message=${
            error instanceof Error ? error.message : String(error)
          }`,
      );
  });
}

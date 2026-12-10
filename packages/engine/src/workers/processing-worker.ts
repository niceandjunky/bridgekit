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
import { AppDatabaseClient } from '../webhooks/app-client.js';
import { TriggerProcessor } from '../webhooks/trigger-processor.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';
import {
  openAsyncAppPersistence,
} from '../persistence/database.js';
import {
  ProcessReactionRegistry,
  registerProcessReactionContributions,
} from '../contracts/process-reaction.js';
import {
  ActionOperationRegistry,
  serializableActionOperationContractSchema,
  type SerializableActionOperationContract,
} from '../contracts/action-operation.js';
import {
  createContractRegistry,
  type RegistryConfiguration,
} from '../contracts/host-contribution.js';
import {
  createAsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import { errorCategory } from '../error-category.js';
import {
  composeWorkerContributions,
  loadWorkerHostContributions,
  workerRegistryConfigurationSchema,
} from '../worker-contribution-composition.js';
import { logWorkerInfo } from './worker-logger.js';
import type {
  DatabaseSystemConnection,
} from '../contracts/action-delivery-driver.js';
import {
  databaseSystemConnectionSchema,
} from '../contracts/action-delivery-driver.js';

export interface ProcessingWorkerData {
  workerInfoLogsEnabled?: boolean;
  dbPath: string;
  driver: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  appDatabase?: DatabaseSystemConnection;
  databaseSessionModule?: string;
  processingIntervalSeconds: number;
  operationContracts: readonly SerializableActionOperationContract[];
  processReactionModules: readonly string[];
  contractRegistryModules?: readonly string[];
  triggerProcessingMaxAttempts: number;
  stuckThresholdSeconds: number;
  registryConfiguration: RegistryConfiguration;
  mappingSystemIds: Readonly<Record<string, string>>;
}

const processingWorkerDataSchema = z.object({
  workerInfoLogsEnabled: z.boolean().default(true),
  dbPath: z.string().min(1),
  driver: z.enum(['sqlite', 'postgres', 'mysql', 'mariadb']),
  appDatabase: databaseSystemConnectionSchema.optional(),
  databaseSessionModule: z.string().min(1).optional(),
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
  let registryConfiguration: RegistryConfiguration =
    config.registryConfiguration;
  for (const modulePath of config.contractRegistryModules ?? []) {
    const registryModule = await import(modulePath) as {
      default: RegistryConfiguration;
    };
    registryConfiguration = mergeRegistryConfigurations(
      registryConfiguration,
      registryModule.default,
    );
  }
  const contributions = await loadWorkerHostContributions(
    config.processReactionModules,
    registryConfiguration,
  );
  const composed = composeWorkerContributions(
    contributions,
    createAsyncEntityPersistenceContribution({
      mappingSystemIds: config.mappingSystemIds,
    }),
  );
  registryConfiguration = mergeRegistryConfigurations(
    registryConfiguration,
    composed.registryConfiguration,
  );
  const contractRegistry = createContractRegistry(registryConfiguration);
  const db = await openAsyncAppPersistence({
    connection: config.dbPath,
    driver: config.driver,
    entityPersistence: composed.entityPersistence,
    syncContributions: composed.syncContributions,
    databaseConfiguration: config.appDatabase,
    sessionModule: config.databaseSessionModule,
  }, contractRegistry);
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
  } finally {
    await db.close();
  }
}

export { runProcessingWorker };

function mergeRegistryConfigurations(
  base: RegistryConfiguration,
  contribution: RegistryConfiguration,
): RegistryConfiguration {
  return {
    systems: [...base.systems, ...contribution.systems],
    canonicalEntities: [
      ...base.canonicalEntities,
      ...contribution.canonicalEntities,
    ],
    contracts: [...base.contracts, ...contribution.contracts],
    transforms: [...base.transforms, ...contribution.transforms],
  };
}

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

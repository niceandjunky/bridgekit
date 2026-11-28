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
import { config } from '../../env.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';
import { initializeAppPersistence } from '../persistence/database.js';
import {
  createProcessReactionRegistry,
  registerProcessReactionContributions,
} from '../../adapters/registry.js';
import {
  ActionOperationRegistry,
  serializableActionOperationContractSchema,
  type SerializableActionOperationContract,
} from '../contracts/action-operation.js';
import {
  getEntityPersistenceContribution,
  validateHostContribution,
  type HostContributionInput,
} from '../contracts/host-contribution.js';
import {
  emptyEntityPersistenceContribution,
  createEntityPersistenceContribution,
  mergeEntityPersistenceContributions,
  type EntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import {
  createContractRegistry,
} from '../../systems/contracts/registry.js';
import type {
  RegistryConfiguration,
} from '../../systems/contracts/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ProcessingWorkerData {
  dbPath: string;
  driver?: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  operationContracts: readonly SerializableActionOperationContract[];
  processReactionModule?: string;
  processReactionModules?: readonly string[];
  entityPersistenceModules?: readonly string[];
  contractRegistryModules?: readonly string[];
}

const processingWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
  driver: z.enum(['sqlite', 'postgres', 'mysql', 'mariadb']).optional(),
  operationContracts: z.array(serializableActionOperationContractSchema),
  processReactionModule: z.string().min(1).optional(),
  processReactionModules: z.array(z.string().min(1)).optional(),
  entityPersistenceModules: z.array(z.string().min(1)).optional(),
  contractRegistryModules: z.array(z.string().min(1)).optional(),
});

/**
 * Main worker function executed by Bree on each interval.
 */
async function runProcessingWorker(
  configData?: ProcessingWorkerData,
): Promise<number> {
  const dbPath = configData?.dbPath
    || path.join(__dirname, '../../../.data/app.db');
  const contributions: Array<
    ReturnType<typeof validateHostContribution>
  > = [];
  let registryConfiguration: RegistryConfiguration = {
    systems: [],
    canonicalEntities: [],
    contracts: [],
    transforms: [],
  };
  for (const modulePath of configData?.contractRegistryModules ?? []) {
    const registryModule = await import(modulePath) as {
      default: RegistryConfiguration;
    };
    registryConfiguration = mergeRegistryConfigurations(
      registryConfiguration,
      registryModule.default,
    );
  }
  let entityPersistence: EntityPersistenceContribution =
    emptyEntityPersistenceContribution;
  for (const modulePath of configData?.entityPersistenceModules ?? []) {
    const contributionModule = await import(modulePath) as {
      default: EntityPersistenceContribution;
    };
    entityPersistence = mergeEntityPersistenceContributions(
      entityPersistence,
      createEntityPersistenceContribution(contributionModule.default),
    );
  }
  const processReactionModules = [
    ...(configData?.processReactionModules ?? []),
    ...(configData?.processReactionModule === undefined
      ? []
      : [configData.processReactionModule]),
  ];
  for (const modulePath of processReactionModules) {
    const contributionModule = await import(modulePath) as {
      default: HostContributionInput;
    };
    const contribution = validateHostContribution(
      contributionModule.default,
      registryConfiguration,
    );
    contributions.push(contribution);
    registryConfiguration = mergeRegistryConfigurations(
      registryConfiguration,
      contribution,
    );
    entityPersistence = mergeEntityPersistenceContributions(
      entityPersistence,
      getEntityPersistenceContribution(contribution),
    );
  }
  const contractRegistry = createContractRegistry(registryConfiguration);
  const db = initializeAppPersistence({
    connection: dbPath,
    driver: configData?.driver ?? 'sqlite',
    entityPersistence,
  }, contractRegistry);
  try {
    if (configData?.operationContracts === undefined) {
      throw new Error('Operation contracts are required for processing workers');
    }
    const processReactionRegistry =
      createProcessReactionRegistry();
    for (const contribution of contributions) {
      registerProcessReactionContributions(
        processReactionRegistry,
        contribution.processes,
      );
    }
    const processor = new TriggerProcessor(db, {
      appClient: new AppDatabaseClient(db, entityPersistence),
      maxAttempts: config.triggerProcessingMaxAttempts,
      processReactionRegistry,
      operationRegistry: ActionOperationRegistry.deserialize(
        configData.operationContracts,
      ),
      entityPersistence,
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
    console.error('[processing-worker] FAILED while processing triggers:', error);
  });
}

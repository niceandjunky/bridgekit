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
import { initializeAppPersistence } from '../persistence/database.js';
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
  getEntityPersistenceContribution,
  getSyncPersistenceContributionsFactory,
  validateHostContribution,
  type HostContributionInput,
  type RegistryConfiguration,
} from '../contracts/host-contribution.js';
import {
  canonicalEntityDefinitionSchema,
  mappingTransformDefinitionSchema,
  systemDefinitionSchema,
  systemEntityContractSchema,
} from '../contracts/contract-schemas.js';
import {
  createEntityPersistenceContribution,
  mergeEntityPersistenceContributions,
  type EntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import { errorCategory } from '../error-category.js';
import type {
  SyncPersistenceContributionsFactory,
} from '../contracts/sync-persistence.js';
import {
  composeSyncPersistenceContributionFactories,
} from '../contracts/sync-persistence.js';

export interface ProcessingWorkerData {
  dbPath: string;
  driver: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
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
  dbPath: z.string().min(1),
  driver: z.enum(['sqlite', 'postgres', 'mysql', 'mariadb']),
  processingIntervalSeconds: z.number().int().positive(),
  operationContracts: z.array(serializableActionOperationContractSchema),
  processReactionModules: z.array(z.string().min(1)),
  contractRegistryModules: z.array(z.string().min(1)).optional(),
  triggerProcessingMaxAttempts: z.number().int().positive(),
  stuckThresholdSeconds: z.number().int().positive(),
  registryConfiguration: z.object({
    systems: z.array(systemDefinitionSchema),
    canonicalEntities: z.array(canonicalEntityDefinitionSchema),
    contracts: z.array(systemEntityContractSchema),
    transforms: z.array(mappingTransformDefinitionSchema),
  }).strict(),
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
  const contributions: Array<
    ReturnType<typeof validateHostContribution>
  > = [];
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
  let entityPersistence: EntityPersistenceContribution =
    createEntityPersistenceContribution({
      mappingSystemIds: config.mappingSystemIds,
    });
  for (const modulePath of config.processReactionModules) {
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
  const syncPersistenceContributions: SyncPersistenceContributionsFactory[] =
    contributions.flatMap((contribution) => {
      const factory = getSyncPersistenceContributionsFactory(contribution);
      return factory === undefined ? [] : [factory];
    });
  const db = initializeAppPersistence({
    connection: config.dbPath,
    driver: config.driver,
    entityPersistence,
    syncContributions: composeSyncPersistenceContributionFactories(
      syncPersistenceContributions,
    ),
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
      appClient: new AppDatabaseClient(db, entityPersistence),
      maxAttempts: config.triggerProcessingMaxAttempts,
      claimTimeoutMs: config.stuckThresholdSeconds * 1000,
      processReactionRegistry,
      operationRegistry: ActionOperationRegistry.deserialize(
        config.operationContracts,
      ),
      entityPersistence,
    });
    const processed = await processor.processPending();
    console.log(`[processing-worker] Processed ${processed} trigger(s)`);
    return processed;
  } catch (error) {
    console.error(
      '[processing-worker] FAILED while processing triggers; ' +
        `reason=${errorCategory(error)}; message=${
          error instanceof Error ? error.message : String(error)
        }`,
    );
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
      console.error(
        '[processing-worker] FAILED while processing triggers; ' +
          `reason=${errorCategory(error)}; message=${
            error instanceof Error ? error.message : String(error)
          }`,
      );
  });
}

// SPDX-License-Identifier: Apache-2.0
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { ActionDelivery } from '../webhooks/action-delivery.js';
import { AppDatabaseClient } from '../webhooks/app-client.js';
import {
  createActionDeliveryDriverRegistry,
  systemConnectionAvailabilitySchema,
  systemConnectionsSchema,
  type ActionDeliveryDriverContribution,
  type SystemConnectionAvailability,
  type SystemConnections,
} from '../contracts/action-delivery-driver.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';
import { initializeAppPersistence } from '../persistence/database.js';
import {
  ActionOperationRegistry,
  serializableActionOperationContractSchema,
  type SerializableActionOperationContract,
} from '../contracts/action-operation.js';
import {
  getEntityPersistenceContribution,
  getSyncPersistenceContributionsFactory,
  type HostContribution,
  validateHostDriverContributions,
} from '../contracts/host-contribution.js';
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
import { createContractRegistry } from '../contracts/contract-registry.js';

export interface ActionDeliveryWorkerData {
  dbPath: string;
  driver: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  systemConnections: SystemConnections;
  actionDeliveryDriverModules: readonly string[];
  hostContributionModules: readonly string[];
  mockOutbound: boolean;
  actionDeliveryMaxAttempts: number;
  stuckThresholdSeconds: number;
  systemConnectionAvailability: SystemConnectionAvailability;
  mappingSystemIds: Readonly<Record<string, string>>;
  operationContracts: readonly SerializableActionOperationContract[];
}

const actionDeliveryWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
  driver: z.enum(['sqlite', 'postgres', 'mysql', 'mariadb']),
  systemConnections: systemConnectionsSchema,
  mappingSystemIds: z.record(z.string(), z.string()),
  actionDeliveryDriverModules: z.array(z.string().min(1)).min(1),
  hostContributionModules: z.array(z.string().min(1)),
  mockOutbound: z.boolean(),
  actionDeliveryMaxAttempts: z.number().int().positive(),
  stuckThresholdSeconds: z.number().int().positive(),
  systemConnectionAvailability: systemConnectionAvailabilitySchema,
  operationContracts: z.array(serializableActionOperationContractSchema),
});

export async function runActionDeliveryWorker(
  configData?: ActionDeliveryWorkerData,
): Promise<number> {
  if (configData === undefined) {
    throw new Error('Action Delivery worker configuration is required');
  }
  const config = actionDeliveryWorkerDataSchema.parse(configData);
  const connectionTypes = Object.fromEntries(
    Object.entries(config.systemConnections)
      .map(([system, connection]) => [system, connection.type]),
  );
  const contributions: ActionDeliveryDriverContribution[] = [];
  for (const modulePath of config.actionDeliveryDriverModules) {
    const contributionModule = await import(
      modulePath
    ) as { default: unknown };
    contributions.push(
      ...validateHostDriverContributions(contributionModule.default),
    );
  }
  if (contributions.length === 0) {
    throw new Error(
      'Action Delivery Driver contribution modules must declare at least one Driver',
    );
  }
  const driverRegistry = createActionDeliveryDriverRegistry(
    contributions,
    config.systemConnections,
    config.mockOutbound,
  );
  let entityPersistence: EntityPersistenceContribution =
    createEntityPersistenceContribution({
      mappingSystemIds: config.mappingSystemIds,
    });
  const syncPersistenceContributions: SyncPersistenceContributionsFactory[] = [];
  const hostContributions: HostContribution[] = [];
  for (const modulePath of config.hostContributionModules) {
    const contributionModule = await import(modulePath) as {
      default: HostContribution;
    };
    hostContributions.push(contributionModule.default);
    entityPersistence = mergeEntityPersistenceContributions(
      entityPersistence,
      getEntityPersistenceContribution(contributionModule.default),
    );
    const factory = getSyncPersistenceContributionsFactory(
      contributionModule.default,
    );
    if (factory !== undefined) syncPersistenceContributions.push(factory);
  }
  const db = initializeAppPersistence(
    {
      connection: config.dbPath,
      driver: config.driver,
      entityPersistence: syncPersistenceContributions.length === 0
        ? createEntityPersistenceContribution({
            mappingSystemIds: config.mappingSystemIds,
          })
        : entityPersistence,
      syncContributions: composeSyncPersistenceContributionFactories(
        syncPersistenceContributions,
      ),
    },
    syncPersistenceContributions.length === 0
      ? undefined
      : createContractRegistry({
          systems: hostContributions.flatMap(({ systems }) => systems),
          canonicalEntities:
            hostContributions.flatMap(({ canonicalEntities }) =>
              canonicalEntities),
          contracts: hostContributions.flatMap(({ contracts }) => contracts),
          transforms: hostContributions.flatMap(({ transforms }) => transforms),
        }),
  );
  try {
    const delivery = new ActionDelivery(db, {
      appClient: new AppDatabaseClient(db, entityPersistence),
      mockOutbound: config.mockOutbound,
      connectionTypes,
      connectionAvailability:
        config.systemConnectionAvailability,
      driverRegistry,
      claimTimeoutMs: config.stuckThresholdSeconds * 1000,
      maxAttempts: config.actionDeliveryMaxAttempts,
      operationRegistry: ActionOperationRegistry.deserialize(
        config.operationContracts,
      ),
    });
    const delivered = await delivery.processPending();
    console.log(`[action-delivery-worker] Completed ${delivered} Action attempt(s)`);
    return delivered;
  } catch (error) {
    console.error(
      '[action-delivery-worker] FAILED while delivering actions; ' +
        `reason=${errorCategory(error)}; message=${
          error instanceof Error ? error.message : String(error)
        }`,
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
        '[action-delivery-worker] FAILED while delivering actions; ' +
          `reason=${errorCategory(error)}; message=${
            error instanceof Error ? error.message : String(error)
          }`,
      );
    });
}

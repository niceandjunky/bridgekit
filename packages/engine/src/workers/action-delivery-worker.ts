// SPDX-License-Identifier: Apache-2.0
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { ActionDelivery } from '../webhooks/action-delivery.js';
import { AppDatabaseClient } from '../webhooks/app-client.js';
import {
  createActionDeliveryDriverRegistry,
  databaseSystemConnectionSchema,
  systemConnectionAvailabilitySchema,
  systemConnectionsSchema,
  type ActionDeliveryDriverContribution,
  type DatabaseSystemConnection,
  type SystemConnectionAvailability,
  type SystemConnections,
} from '../contracts/action-delivery-driver.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';
import {
  openAsyncAppPersistence,
} from '../persistence/database.js';
import {
  ActionOperationRegistry,
  serializableActionOperationContractSchema,
  type SerializableActionOperationContract,
} from '../contracts/action-operation.js';
import {
  validateHostDriverContributions,
} from '../contracts/host-contribution.js';
import {
  createAsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import { errorCategory } from '../error-category.js';
import { createContractRegistry } from '../contracts/contract-registry.js';
import type {
  RegistryConfiguration,
} from '../contracts/host-contribution.js';
import {
  composeWorkerContributions,
  loadWorkerHostContributions,
  workerRegistryConfigurationSchema,
} from '../worker-contribution-composition.js';
import { logWorkerInfo } from './worker-logger.js';

export interface ActionDeliveryWorkerData {
  workerInfoLogsEnabled?: boolean;
  dbPath: string;
  driver: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  appDatabase?: DatabaseSystemConnection;
  databaseSessionModule?: string;
  systemConnections: SystemConnections;
  actionDeliveryDriverModules: readonly string[];
  hostContributionModules: readonly string[];
  mockOutbound: boolean;
  actionDeliveryMaxAttempts: number;
  stuckThresholdSeconds: number;
  systemConnectionAvailability: SystemConnectionAvailability;
  mappingSystemIds: Readonly<Record<string, string>>;
  registryConfiguration?: RegistryConfiguration;
  operationContracts: readonly SerializableActionOperationContract[];
}

const actionDeliveryWorkerDataSchema = z.object({
  workerInfoLogsEnabled: z.boolean().default(true),
  dbPath: z.string().min(1),
  driver: z.enum(['sqlite', 'postgres', 'mysql', 'mariadb']),
  appDatabase: databaseSystemConnectionSchema.optional(),
  databaseSessionModule: z.string().min(1).optional(),
  systemConnections: systemConnectionsSchema,
  mappingSystemIds: z.record(z.string(), z.string()),
  registryConfiguration: workerRegistryConfigurationSchema.optional(),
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
  const hostContributions = await loadWorkerHostContributions(
    config.hostContributionModules,
    config.registryConfiguration,
  );
  const composed = composeWorkerContributions(
    hostContributions,
    createAsyncEntityPersistenceContribution({
      mappingSystemIds: config.mappingSystemIds,
    }),
    config.registryConfiguration,
  );
  const db = await openAsyncAppPersistence(
    {
      connection: config.dbPath,
      driver: config.driver,
      entityPersistence: !composed.hasSyncContributions
        ? createAsyncEntityPersistenceContribution({
            mappingSystemIds: config.mappingSystemIds,
          })
        : composed.entityPersistence,
      syncContributions: composed.syncContributions,
      databaseConfiguration: config.appDatabase,
      sessionModule: config.databaseSessionModule,
    },
    !composed.hasSyncContributions
      ? undefined
      : createContractRegistry(composed.registryConfiguration),
  );
  try {
    const delivery = new ActionDelivery(db, {
      appClient: new AppDatabaseClient(db, composed.entityPersistence),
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
    logWorkerInfo(
      `[action-delivery-worker] Completed ${delivered} Action attempt(s)`,
      config.workerInfoLogsEnabled,
    );
    return delivered;
  } catch (error) {
    console.error(
      '[action-delivery-worker] FAILED while delivering actions; ' +
        `reason=${errorCategory(error)}; message=${
          error instanceof Error ? error.message : String(error)
        }`,
    );
    await recordWorkerFailureBestEffort(db, 'action-delivery', error);
    throw error;
  } finally {
    await db.close();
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

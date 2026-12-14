// SPDX-License-Identifier: Apache-2.0
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { ActionDelivery } from '../workflows/action-delivery.js';
import { AppDatabaseClient } from '../workflows/app-client.js';
import {
  createActionDeliveryDriverRegistry,
  systemConnectionAvailabilitySchema,
  systemConnectionsSchema,
  type SystemConnectionAvailability,
  type SystemConnections,
} from '../contracts/action-delivery-driver.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';
import {
  openAsyncAppPersistence,
} from '../persistence/app-persistence.js';
import {
  ActionOperationRegistry,
  serializableActionOperationContractSchema,
  type SerializableActionOperationContract,
} from '../contracts/action-operation.js';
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
  loadWorkerDriverContributions,
  loadWorkerHostContributions,
  workerRegistryConfigurationSchema,
} from '../worker-contribution-composition.js';
import { logWorkerInfo } from './worker-logger.js';
import {
  requiredWorkerAppDatabaseInputSchema,
  workerAppPersistenceOptions,
  type WorkerAppDatabaseDriver,
  type WorkerAppDatabaseInput,
} from './worker-app-database.js';
import {
  closeExternalSystemConnections,
  externalDatabaseSessions,
  externalSystemConnectionAvailability,
  initializeExternalSystemConnections,
  type ExternalSystemConnectionState,
} from '../external-system-connections.js';

export interface ActionDeliveryWorkerData extends WorkerAppDatabaseInput {
  workerInfoLogsEnabled?: boolean;
  driver: WorkerAppDatabaseDriver;
  systemConnections: SystemConnections;
  actionDeliveryDriverModules: readonly string[];
  externalDatabaseSessionModule?: string;
  hostContributionModules: readonly string[];
  mockOutbound: boolean;
  actionDeliveryMaxAttempts: number;
  stuckThresholdSeconds: number;
  systemConnectionAvailability: SystemConnectionAvailability;
  mappingSystemIds: Readonly<Record<string, string>>;
  registryConfiguration?: RegistryConfiguration;
  operationContracts: readonly SerializableActionOperationContract[];
}

const actionDeliveryWorkerDataSchema =
  requiredWorkerAppDatabaseInputSchema.extend({
  workerInfoLogsEnabled: z.boolean().default(true),
  systemConnections: systemConnectionsSchema,
  mappingSystemIds: z.record(z.string(), z.string()),
  registryConfiguration: workerRegistryConfigurationSchema.optional(),
  actionDeliveryDriverModules: z.array(z.string().min(1)).min(1),
  externalDatabaseSessionModule: z.string().min(1).optional(),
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
  const contributions = await loadWorkerDriverContributions(
    config.actionDeliveryDriverModules,
  );
  if (contributions.length === 0) {
    throw new Error(
      'Action Delivery Driver contribution modules must declare at least one Driver',
    );
  }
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
      ...workerAppPersistenceOptions(config),
      entityPersistence: !composed.hasSyncContributions
        ? createAsyncEntityPersistenceContribution({
            mappingSystemIds: config.mappingSystemIds,
          })
        : composed.entityPersistence,
      syncContributions: composed.syncContributions,
    },
    !composed.hasSyncContributions
      ? undefined
      : createContractRegistry(composed.registryConfiguration),
  );
  let connections:
    Readonly<Record<string, ExternalSystemConnectionState>> = {};
  try {
    connections = await initializeExternalSystemConnections(
      config.systemConnections,
      {
        mockOutbound: config.mockOutbound,
        sessionModule: config.externalDatabaseSessionModule,
        availability: config.systemConnectionAvailability,
      },
    );
    const driverRegistry = createActionDeliveryDriverRegistry(
      contributions,
      config.systemConnections,
      config.mockOutbound,
      externalDatabaseSessions(connections),
    );
    const delivery = new ActionDelivery(db, {
      appClient: new AppDatabaseClient(db, composed.entityPersistence),
      mockOutbound: config.mockOutbound,
      connectionTypes,
      connectionAvailability:
        externalSystemConnectionAvailability(connections),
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
    try {
      await closeExternalSystemConnections(connections);
    } finally {
      await db.close();
    }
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

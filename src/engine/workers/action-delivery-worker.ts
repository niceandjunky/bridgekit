// SPDX-License-Identifier: Apache-2.0
import path from 'path';
import { fileURLToPath } from 'url';
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { ActionDelivery } from '../webhooks/action-delivery.js';
import { AppDatabaseClient } from '../webhooks/app-client.js';
import {
  createActionDeliveryDriverRegistry,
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
  type HostContribution,
  validateHostDriverContributions,
} from '../contracts/host-contribution.js';
import {
  createEntityPersistenceContribution,
  emptyEntityPersistenceContribution,
  mergeEntityPersistenceContributions,
  type EntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import { errorCategory } from '../error-category.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ActionDeliveryWorkerData {
  dbPath: string;
  driver?: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  systemConnections?: SystemConnections;
  actionDeliveryDriverModules?: readonly string[];
  hostContributionModules?: readonly string[];
  mockOutbound?: boolean;
  actionDeliveryMaxAttempts?: number;
  stuckThresholdSeconds?: number;
  systemConnectionAvailability?: SystemConnectionAvailability;
  mappingSystemIds?: Readonly<Record<string, string>>;
  operationContracts: readonly SerializableActionOperationContract[];
}

const actionDeliveryWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
  driver: z.enum(['sqlite', 'postgres', 'mysql', 'mariadb']).optional(),
  systemConnections: z.record(
    z.string(),
    z.discriminatedUnion('type', [
      z.object({
        type: z.literal('api'),
        apiUrl: z.url(),
        apiToken: z.string().min(1),
      }).strict(),
      z.object({
        type: z.literal('sqlite'),
        connectionString: z.string().min(1),
      }).strict(),
    ]),
  ).optional(),
  mappingSystemIds: z.record(z.string(), z.string()).optional(),
  actionDeliveryDriverModules: z.array(z.string().min(1)).optional(),
  hostContributionModules: z.array(z.string().min(1)).optional(),
  mockOutbound: z.boolean().optional(),
  actionDeliveryMaxAttempts: z.number().int().positive().optional(),
  stuckThresholdSeconds: z.number().int().positive().optional(),
  systemConnectionAvailability: z.record(
    z.string(),
    z.discriminatedUnion('status', [
      z.object({ status: z.literal('connected') }).strict(),
      z.object({
        status: z.literal('unavailable'),
        error: z.string().min(1),
      }).strict(),
    ]),
  ).optional(),
  operationContracts: z.array(serializableActionOperationContractSchema),
});

export async function runActionDeliveryWorker(
  configData?: ActionDeliveryWorkerData,
): Promise<number> {
  const dbPath = configData?.dbPath
    || path.join(__dirname, '../../../.data/app.db');
  const db = initializeAppPersistence({
    connection: dbPath,
    driver: configData?.driver ?? 'sqlite',
  });
  try {
    if (configData?.operationContracts === undefined) {
      throw new Error('Operation contracts are required for delivery workers');
    }
    const systemConnections = configData?.systemConnections ?? {};
    const connectionTypes = Object.fromEntries(
      Object.entries(systemConnections)
        .map(([system, connection]) => [system, connection.type]),
    );
    const contributions: ActionDeliveryDriverContribution[] = [];
    for (const modulePath of configData?.actionDeliveryDriverModules ?? []) {
      const contributionModule = await import(
        modulePath
      ) as { default: unknown };
      contributions.push(
        ...validateHostDriverContributions(contributionModule.default),
      );
    }
    const driverRegistry = createActionDeliveryDriverRegistry(
      contributions,
      systemConnections,
      configData?.mockOutbound
        ?? (await import('../../env.js')).config.mockOutbound === 'true',
    );
    let entityPersistence: EntityPersistenceContribution =
      configData?.mappingSystemIds === undefined
        ? emptyEntityPersistenceContribution
        : createEntityPersistenceContribution({
            mappingSystemIds: configData.mappingSystemIds,
          });
    for (const modulePath of configData?.hostContributionModules ?? []) {
      const contributionModule = await import(modulePath) as {
        default: HostContribution;
      };
      entityPersistence = mergeEntityPersistenceContributions(
        entityPersistence,
        getEntityPersistenceContribution(contributionModule.default),
      );
    }
    const delivery = new ActionDelivery(db, {
      appClient: new AppDatabaseClient(db, entityPersistence),
      mockOutbound: configData?.mockOutbound
        ?? (await import('../../env.js')).config.mockOutbound === 'true',
      connectionTypes,
      connectionAvailability:
        configData.systemConnectionAvailability,
      driverRegistry,
      claimTimeoutMs: configData.stuckThresholdSeconds === undefined
        ? undefined
        : configData.stuckThresholdSeconds * 1000,
      maxAttempts: configData.actionDeliveryMaxAttempts
        ?? (await import('../../env.js')).config.actionDeliveryMaxAttempts,
      operationRegistry: ActionOperationRegistry.deserialize(
        configData.operationContracts,
      ),
    });
    const delivered = await delivery.processPending();
    console.log(`[action-delivery-worker] Completed ${delivered} Action attempt(s)`);
    return delivered;
  } catch (error) {
    console.error(
      '[action-delivery-worker] FAILED while delivering actions; ' +
        `reason=${errorCategory(error)}`,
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
          `reason=${errorCategory(error)}`,
      );
    });
}

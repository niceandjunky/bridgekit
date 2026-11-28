// SPDX-License-Identifier: Apache-2.0
import path from 'path';
import { fileURLToPath } from 'url';
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { ActionDelivery } from '../webhooks/action-delivery.js';
import { AppDatabaseClient } from '../webhooks/app-client.js';
import {
  createActionDeliveryDriverRegistry,
  createCompatibilityActionDeliveryDriverContributions,
  type ActionDeliveryDriverContribution,
} from '../targets/action-delivery-driver.js';
import { config, type SystemConfigs } from '../env.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';
import { initializeAppPersistence } from '../db/database.js';
import {
  ActionOperationRegistry,
  serializableActionOperationContractSchema,
  type SerializableActionOperationContract,
} from '../engine/contracts/action-operation.js';
import {
  validateHostContribution,
  type HostContributionInput,
} from '../engine/contracts/host-contribution.js';
import { personEmployeeRegistryConfiguration } from '../systems/contracts/person-employee.registry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ActionDeliveryWorkerData {
  dbPath: string;
  driver?: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  systemConnections?: SystemConfigs;
  actionDeliveryDriverModules?: readonly string[];
  mockOutbound?: boolean;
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
  actionDeliveryDriverModules: z.array(z.string().min(1)).optional(),
  mockOutbound: z.boolean().optional(),
  operationContracts: z.array(serializableActionOperationContractSchema),
});

export async function runActionDeliveryWorker(
  configData?: ActionDeliveryWorkerData,
): Promise<number> {
  const dbPath = configData?.dbPath
    || path.join(__dirname, '../../.data/app.db');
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
    const contributions: ActionDeliveryDriverContribution[] = [
      ...createCompatibilityActionDeliveryDriverContributions(),
    ];
    for (const modulePath of configData?.actionDeliveryDriverModules ?? []) {
      const contributionModule = await import(
        modulePath
      ) as { default: HostContributionInput };
      const contribution = validateHostContribution(
        contributionModule.default,
        personEmployeeRegistryConfiguration,
      );
      contributions.push(...contribution.drivers);
    }
    const driverRegistry = createActionDeliveryDriverRegistry(
      contributions,
      systemConnections,
      configData?.mockOutbound ?? config.mockOutbound === 'true',
    );
    const delivery = new ActionDelivery(db, {
      appClient: new AppDatabaseClient(db),
      mockOutbound: configData?.mockOutbound
        ?? config.mockOutbound === 'true',
      connectionTypes,
      driverRegistry,
      maxAttempts: config.actionDeliveryMaxAttempts,
      operationRegistry: ActionOperationRegistry.deserialize(
        configData.operationContracts,
      ),
    });
    const delivered = await delivery.processPending();
    console.log(`[action-delivery-worker] Completed ${delivered} Action attempt(s)`);
    return delivered;
  } catch (error) {
    console.error(
      '[action-delivery-worker] FAILED while delivering actions:',
      error,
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
        '[action-delivery-worker] FAILED while delivering actions:',
        error,
      );
    });
}

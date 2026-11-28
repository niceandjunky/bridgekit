// SPDX-License-Identifier: Apache-2.0
import path from 'path';
import { fileURLToPath } from 'url';
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { ActionDelivery } from '../webhooks/action-delivery.js';
import { AppDatabaseClient } from '../webhooks/app-client.js';
import {
  ActionDeliveryDriverRegistry,
  type ActionDeliveryConnectionType,
} from '../targets/action-delivery-driver.js';
import { LearningApiDriver } from '../targets/learning-client.js';
import { LearningSqliteDriver } from '../targets/learning-sqlite-driver.js';
import { config } from '../env.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';
import { initializeAppPersistence } from '../db/database.js';
import {
  ActionOperationRegistry,
  serializableActionOperationContractSchema,
  type SerializableActionOperationContract,
} from '../engine/contracts/action-operation.js';
import {
  createPersonEmployeeActionOperationRegistry,
} from '../systems/contracts/person-employee.registry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ActionDeliveryWorkerData {
  dbPath: string;
  driver?: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  systemConnectionTypes?: Readonly<
    Record<string, ActionDeliveryConnectionType>
  >;
  learningConnectionType?: ActionDeliveryConnectionType;
  learningApiUrl?: string;
  learningApiToken?: string;
  learningConnectionString?: string;
  mockOutbound?: boolean;
  operationContracts?: readonly SerializableActionOperationContract[];
}

const actionDeliveryWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
  driver: z.enum(['sqlite', 'postgres', 'mysql', 'mariadb']).optional(),
  systemConnectionTypes: z.record(
    z.string(),
    z.enum(['sqlite', 'api']),
  ).optional(),
  learningConnectionType: z.enum(['sqlite', 'api']).optional(),
  learningApiUrl: z.url().optional(),
  learningApiToken: z.string().min(1).optional(),
  learningConnectionString: z.string().min(1).optional(),
  mockOutbound: z.boolean().optional(),
  operationContracts: z.array(
    serializableActionOperationContractSchema,
  ).optional(),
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
    const learningApiUrl = configData?.learningApiUrl;
    const learningApiToken = configData?.learningApiToken;
    const connectionTypes = configData?.systemConnectionTypes
      ?? (configData?.learningConnectionType
        ? { learning: configData.learningConnectionType }
        : learningApiUrl && learningApiToken
          ? { learning: 'api' as const }
          : {});
    const learningConnectionType = connectionTypes.learning;
    const driverRegistry = new ActionDeliveryDriverRegistry();
    if (
      learningConnectionType === 'api'
      && learningApiUrl
      && learningApiToken
    ) {
      driverRegistry.register('learning', 'api', new LearningApiDriver({
        baseUrl: learningApiUrl,
        token: learningApiToken,
        mockOutbound: configData?.mockOutbound
          ?? config.mockOutbound === 'true',
      }));
    }
    if (
      learningConnectionType === 'sqlite'
      && configData?.learningConnectionString
    ) {
      driverRegistry.register(
        'learning',
        'sqlite',
        new LearningSqliteDriver({
          connectionString: configData.learningConnectionString,
        }),
      );
    }
    const delivery = new ActionDelivery(db, {
      appClient: new AppDatabaseClient(db),
      mockOutbound: configData?.mockOutbound
        ?? config.mockOutbound === 'true',
      connectionTypes,
      driverRegistry,
      maxAttempts: config.actionDeliveryMaxAttempts,
      operationRegistry: configData?.operationContracts === undefined
        ? createPersonEmployeeActionOperationRegistry()
        : ActionOperationRegistry.deserialize(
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

// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  RegistryConfiguration,
} from './contracts/contract-types.js';
import type {
  SystemConnectionAvailability,
} from './contracts/action-delivery-driver.js';
import type {
  SyncScheduleDefinition,
} from './contracts/sync-schedule.js';
import type { EngineConfiguration } from './engine-configuration.js';

export interface EngineWorkerJob {
  name: string;
  path: string;
  interval: number;
  worker?: {
    execArgv?: string[];
    workerData: Readonly<Record<string, unknown>>;
  };
}

export interface EngineWorkerJobOptions {
  runtimeEnvironment: EngineConfiguration['runtimeEnvironment'];
  appDatabase: EngineConfiguration['appDatabase'];
  systemConnections: EngineConfiguration['systemConnections'];
  policy: EngineConfiguration['policy'];
  operationContracts: readonly unknown[];
  systemConnectionAvailability: SystemConnectionAvailability;
  registryConfiguration: RegistryConfiguration;
  mappingSystemIds: Readonly<Record<string, string>>;
  processReactionModules: readonly string[];
  actionDeliveryDriverModules: readonly string[];
  hostContributionModules: readonly string[];
  syncSchedules: readonly SyncScheduleDefinition[];
  syncBootstrapProcessModule?: string;
  syncProcessModule?: string;
  databaseSessionModule?: string;
}

const modulePath = fileURLToPath(import.meta.url);
const workerExtension = path.extname(modulePath);

export const engineWorkerRoot = path.join(
  path.dirname(modulePath),
  'workers',
);

export function createEngineWorkerJobs(
  options: EngineWorkerJobOptions,
): readonly EngineWorkerJob[] {
  const { policy } = options;
  const workerInfoLogsEnabled =
    options.runtimeEnvironment !== 'production';
  const jobs: EngineWorkerJob[] = [
    {
      name: 'processing-worker',
      path: path.join(
        engineWorkerRoot,
        `processing-worker${workerExtension}`,
      ),
      interval: policy.processingIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          workerInfoLogsEnabled,
          dbPath: options.appDatabase.connectionString,
          driver: options.appDatabase.type,
          ...(options.appDatabase.type === 'sqlite'
            ? {}
            : { appDatabase: options.appDatabase }),
          ...(options.databaseSessionModule === undefined
            ? {}
            : { databaseSessionModule: options.databaseSessionModule }),
          processingIntervalSeconds: policy.processingIntervalSeconds,
          operationContracts: options.operationContracts,
          triggerProcessingMaxAttempts:
            policy.triggerProcessingMaxAttempts,
          stuckThresholdSeconds: policy.stuckThresholdSeconds,
          registryConfiguration: options.registryConfiguration,
          mappingSystemIds: options.mappingSystemIds,
          processReactionModules: options.processReactionModules,
        },
      },
    },
    {
      name: 'action-delivery-worker',
      path: path.join(
        engineWorkerRoot,
        `action-delivery-worker${workerExtension}`,
      ),
      interval: policy.processingIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          workerInfoLogsEnabled,
          dbPath: options.appDatabase.connectionString,
          driver: options.appDatabase.type,
          ...(options.appDatabase.type === 'sqlite'
            ? {}
            : { appDatabase: options.appDatabase }),
          ...(options.databaseSessionModule === undefined
            ? {}
            : { databaseSessionModule: options.databaseSessionModule }),
          systemConnections: options.systemConnections,
          actionDeliveryDriverModules: options.actionDeliveryDriverModules,
          hostContributionModules: options.hostContributionModules,
          registryConfiguration: options.registryConfiguration,
          mockOutbound: policy.mockOutbound,
          operationContracts: options.operationContracts,
          actionDeliveryMaxAttempts: policy.actionDeliveryMaxAttempts,
          stuckThresholdSeconds: policy.stuckThresholdSeconds,
          systemConnectionAvailability:
            options.systemConnectionAvailability,
          mappingSystemIds: options.mappingSystemIds,
        },
      },
    },
    {
      name: 'cleanup-worker',
      path: path.join(
        engineWorkerRoot,
        `cleanup-worker${workerExtension}`,
      ),
      interval: policy.cleanupIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          workerInfoLogsEnabled,
          dbPath: options.appDatabase.connectionString,
          driver: options.appDatabase.type,
          ...(options.appDatabase.type === 'sqlite'
            ? {}
            : { appDatabase: options.appDatabase }),
          ...(options.databaseSessionModule === undefined
            ? {}
            : { databaseSessionModule: options.databaseSessionModule }),
          retentionDays: policy.retentionDays,
          syncRetentionDays: policy.syncLogRetentionDays,
        },
      },
    },
  ];
  if (options.syncSchedules.length > 0) {
    jobs.push({
      name: 'sync-schedule-worker',
      path: path.join(
        engineWorkerRoot,
        `sync-schedule-worker${workerExtension}`,
      ),
      interval: policy.processingIntervalSeconds * 1000,
      worker: {
        ...(workerExtension === '.ts' ? { execArgv: ['--import=tsx'] } : {}),
        workerData: {
          workerInfoLogsEnabled,
          dbPath: options.appDatabase.connectionString,
          ...(options.appDatabase.type === 'sqlite'
            ? {}
            : { appDatabase: options.appDatabase }),
          ...(options.databaseSessionModule === undefined
            ? {}
            : { databaseSessionModule: options.databaseSessionModule }),
          driver: options.appDatabase.type,
          schedules: options.syncSchedules,
          hostContributionModules: options.hostContributionModules,
          systemConnections: options.systemConnections,
          bootstrapProcessModule: options.syncBootstrapProcessModule,
          syncProcessModule: options.syncProcessModule,
          registryConfiguration: options.registryConfiguration,
        },
      },
    });
  }
  return jobs;
}

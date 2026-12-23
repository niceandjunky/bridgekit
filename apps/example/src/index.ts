// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  defineEngineConfiguration,
  type EngineConfiguration,
} from '@niceandjunky/bridgekit-engine';
import {
  envSchema,
  validateSystemConfigs,
} from './env.js';
import {
  bridgekitSyncSchedules,
  bridgekitSystemContribution,
  bridgekitSystemRegistry,
} from './systems/contribution.js';

export {
  config,
  envSchema,
  formatValidationError,
  validateSystemConfigs,
} from './env.js';
export type {
  ApiSystemConfig,
  DatabaseSystemConfig,
  SqliteSystemConfig,
  SystemConfig,
  SystemConfigs,
} from './env.js';
export {
  bridgekitSyncPolicies,
  bridgekitSyncSchedules,
  bridgekitSystemContribution,
  bridgekitSystemRegistry,
  createBridgekitProcessReactionRegistry,
} from './systems/contribution.js';
export {
  LearningApiDriver,
} from './drivers/cornerstone/learning-client.js';
export {
  coreHrEmployeePollingDriverContribution,
} from './drivers/core/hr-employee-polling-driver.js';

const modulePath = fileURLToPath(import.meta.url);
const moduleExtension = path.extname(modulePath);

function exampleModuleReference(relativePath: string): string {
  return pathToFileURL(path.join(
    path.dirname(modulePath),
    `${relativePath}${moduleExtension}`,
  )).href;
}

export function createExampleEngineConfiguration(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): EngineConfiguration {
  const parsed = envSchema.parse(environment);
  const systems = validateSystemConfigs(
    environment,
    bridgekitSystemRegistry,
  );
  const appDatabase = systems.app;
  if (appDatabase === undefined || appDatabase.type === 'api') {
    throw new Error('APP_CONNECTION_TYPE must configure a database');
  }

  return defineEngineConfiguration({
    runtimeEnvironment: parsed.NODE_ENV,
    policy: {
      role: 'all',
      processingIntervalSeconds: parsed.PROCESSING_INTERVAL_SECONDS,
      triggerProcessingMaxAttempts:
        parsed.TRIGGER_PROCESSING_MAX_ATTEMPTS,
      actionDeliveryMaxAttempts: parsed.ACTION_DELIVERY_MAX_ATTEMPTS,
      stuckThresholdSeconds: parsed.STUCK_THRESHOLD_SECONDS,
      cleanupIntervalSeconds: parsed.CLEANUP_INTERVAL_SECONDS,
      retentionDays: parsed.RETENTION_DAYS,
      syncLogRetentionDays: parsed.SYNC_LOG_RETENTION_DAYS,
      mockOutbound: parsed.MOCK_OUTBOUND === 'true',
    },
    appDatabase,
    systemConnections: Object.fromEntries(
      Object.entries(systems).filter(([name]) => name !== 'app'),
    ),
    integration: {
      contributionModule: exampleModuleReference(
        'systems/contribution',
      ),
      systems: bridgekitSystemContribution.systems,
      mappingSystemIds: bridgekitSystemContribution.mappingSystemIds,
      syncSchedules: bridgekitSyncSchedules,
      syncBootstrapProcessModule: exampleModuleReference(
        'systems/bootstrap-process',
      ),
      syncProcessModule: exampleModuleReference(
        'systems/learning/processes/hr-employee-sync',
      ),
    },
  });
}

// SPDX-License-Identifier: Apache-2.0
import type { FastifyInstance } from 'fastify';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import {
  envSchema,
  validateSystemConfigs,
} from './env.js';
import {
  bootstrap,
  type BootstrapContext,
} from './systems/bootstrap.js';
import type { EngineConfiguration } from './engine/engine-configuration.js';
import { defineEngineConfiguration } from './engine/engine-configuration.js';
import {
  createEngineRuntime,
} from './engine/engine-runtime.js';
import type {
  SyncScheduleDefinition,
} from './engine/contracts/sync-schedule.js';
import {
  bridgekitSyncPolicies,
  bridgekitSyncSchedules,
  bridgekitSystemContribution,
  bridgekitSystemRegistry,
} from './systems/contribution.js';
import type { SyncPolicy } from './systems/registry.js';

export {
  createEngine,
  type CreateEngineOptions,
} from './engine/engine-runtime.js';

const modulePath = fileURLToPath(import.meta.url);
const moduleExtension = path.extname(modulePath);

function compatibilityModuleReference(
  relativePath: string,
): string {
  return pathToFileURL(path.join(
    path.dirname(modulePath),
    `${relativePath}${moduleExtension}`,
  )).href;
}

export function createCompatibilityEngineConfiguration(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): EngineConfiguration {
  const parsed = envSchema.parse(environment);
  const systems = validateSystemConfigs(
    environment,
    bridgekitSystemRegistry,
  );
  const appDatabase = systems.app;
  if (appDatabase === undefined || appDatabase.type !== 'sqlite') {
    throw new Error('APP_CONNECTION_TYPE must configure an SQLite database');
  }
  const systemConnections = Object.fromEntries(
    Object.entries(systems).filter(([name]) => name !== 'app'),
  );

  return defineEngineConfiguration({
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
    systemConnections,
    integration: {
      contributionModule: compatibilityModuleReference(
        'systems/contribution',
      ),
      systems: bridgekitSystemContribution.systems,
      mappingSystemIds: bridgekitSystemContribution.mappingSystemIds,
      syncSchedules: bridgekitSyncSchedules,
      syncBootstrapProcessModule: compatibilityModuleReference(
        'systems/bootstrap-process',
      ),
      syncProcessModule: compatibilityModuleReference(
        'systems/learning/processes/hr-employee-sync',
      ),
    },
  });
}

export interface MainOptions {
  bootstrapApplication?: (
    options: {
      startWorkers: false;
      validatedConfiguration: EngineConfiguration;
      policies: readonly SyncPolicy[];
      syncSchedules?: readonly SyncScheduleDefinition[];
    },
  ) => Promise<BootstrapContext>;
  configuration?: EngineConfiguration;
  environment?: Readonly<Record<string, string | undefined>>;
  createServer?: () => FastifyInstance;
  host?: string;
  port?: number;
  registerSignalHandlers?: boolean;
  syncSchedules?: readonly SyncScheduleDefinition[];
}

export interface ServerRuntime {
  bootstrapContext: BootstrapContext;
  fastify: FastifyInstance;
  close(): Promise<void>;
}

/**
 * Main server initialization function
 */
export async function main(
  options: MainOptions = {},
): Promise<ServerRuntime> {
  const suppliedEnvironment = {
    ...process.env,
    ...options.environment,
  };
  const compatibilityEnvironment = options.bootstrapApplication !== undefined
    ? {
        HMAC_VERIFY: 'false',
        ...suppliedEnvironment,
        APP_CONNECTION_TYPE:
          suppliedEnvironment.APP_CONNECTION_TYPE ?? 'sqlite',
        APP_CONNECTION_STRING:
          suppliedEnvironment.APP_CONNECTION_STRING ?? ':memory:',
      }
    : suppliedEnvironment;
  const configuration = options.configuration
    ?? createCompatibilityEngineConfiguration(compatibilityEnvironment);
  const parsedEnvironment = envSchema.parse(compatibilityEnvironment);
  const bootstrapOptions = {
    startWorkers: false as const,
    validatedConfiguration: configuration,
    policies: bridgekitSyncPolicies,
    ...(options.syncSchedules ?? bridgekitSyncSchedules).length > 0
      ? {
          syncSchedules:
            options.syncSchedules ?? bridgekitSyncSchedules,
        }
      : {},
  };
  const runtime = createEngineRuntime(configuration, {
    ...options,
    port: options.port ?? parsedEnvironment.PORT,
    webhookSecrets: {
      hr: parsedEnvironment.HR_WEBHOOK_SECRET ?? '',
    },
    hmacVerify: parsedEnvironment.HMAC_VERIFY === 'true',
    syncSchedules: options.syncSchedules ?? bridgekitSyncSchedules,
    initialize: options.bootstrapApplication !== undefined
      ? () => options.bootstrapApplication!(bootstrapOptions)
      : () => bootstrap(bootstrapOptions),
  });
  const engine = runtime.engine;
  let removeSignalHandlers = (): void => {};

  const close = async (): Promise<void> => {
    removeSignalHandlers();
    await engine.stop();
  };

  try {
    await engine.start();
    const bootstrapContext =
      runtime.bootstrapContext() as BootstrapContext;
    const httpRuntime = runtime.httpRuntime();

    if (options.registerSignalHandlers !== false) {
      const gracefulShutdown = async (signal: string): Promise<void> => {
        console.log(`\n[bootstrap] Received ${signal}, shutting down gracefully...`);
        try {
          await close();
          console.log('[bootstrap] Server and database closed cleanly');
          process.exit(0);
        } catch (error) {
          console.error('[bootstrap] Error during shutdown:', error);
          process.exit(1);
        }
      };
      const handleSigterm = (): void => {
        void gracefulShutdown('SIGTERM');
      };
      const handleSigint = (): void => {
        void gracefulShutdown('SIGINT');
      };
      process.on('SIGTERM', handleSigterm);
      process.on('SIGINT', handleSigint);
      removeSignalHandlers = (): void => {
        process.off('SIGTERM', handleSigterm);
        process.off('SIGINT', handleSigint);
      };
    }

    return {
      bootstrapContext,
      fastify: httpRuntime.fastify,
      close,
    };
  } catch (error) {
    try {
      await close();
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        'Server startup failed and cleanup also failed',
        { cause: closeError },
      );
    }
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(modulePath)) {
  main().catch((error) => {
    console.error('[bootstrap] Unhandled error:', error);
    process.exit(1);
  });
}

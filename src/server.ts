// SPDX-License-Identifier: Apache-2.0
import path from 'path';
import { fileURLToPath } from 'url';
import {
  envSchema,
  bridgekitSyncSchedules,
  createExampleEngineConfiguration,
} from '@niceandjunky/bridgekit-example';
import {
  createEngine,
  FastifyBreeRuntimeHost,
  type EngineConfiguration,
} from '@niceandjunky/bridgekit-engine';
import type {
  SyncScheduleDefinition,
} from '@niceandjunky/bridgekit-engine';
import {
  createDatabaseAdapter,
} from '@niceandjunky/bridgekit-baseline';

export {
  createEngine,
  FastifyBreeRuntimeHost,
  type CreateEngineOptions,
} from '@niceandjunky/bridgekit-engine';
export {
  createExampleEngineConfiguration,
} from '@niceandjunky/bridgekit-example';

const modulePath = fileURLToPath(import.meta.url);

interface MainOptions {
  configuration?: EngineConfiguration;
  environment?: Readonly<Record<string, string | undefined>>;
  host?: string;
  port?: number;
  registerSignalHandlers?: boolean;
  syncSchedules?: readonly SyncScheduleDefinition[];
}

export interface ServerRuntime {
  baseUrl: string;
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
  const configuration = options.configuration
    ?? createExampleEngineConfiguration(suppliedEnvironment);
  const parsedEnvironment = envSchema.parse(suppliedEnvironment);
  const runtimeHost = new FastifyBreeRuntimeHost({
    port: options.port ?? parsedEnvironment.PORT,
    host: options.host,
  });
  const engine = createEngine(configuration, runtimeHost, {
    webhookSecrets: {
      hr: parsedEnvironment.HR_WEBHOOK_SECRET ?? '',
    },
    hmacVerify: parsedEnvironment.HMAC_VERIFY === 'true',
    syncSchedules: options.syncSchedules ?? bridgekitSyncSchedules,
    databaseSessionFactory: createDatabaseAdapter,
    databaseSessionModule: '@niceandjunky/bridgekit-baseline',
  });
  let removeSignalHandlers = (): void => {};

  const close = async (): Promise<void> => {
    removeSignalHandlers();
    await engine.stop();
  };

  try {
    await engine.start();
    const baseUrl = engine.httpBaseUrl();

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
      baseUrl,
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

// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createEngine,
  FastifyBreeRuntimeHost,
  type EngineConfiguration,
} from '@niceandjunky/bridgekit-engine';
import {
  createBlankEngineConfiguration,
  envSchema,
} from './index.js';
import {
  createDatabaseAdapter,
} from '@niceandjunky/bridgekit-baseline';

const modulePath = fileURLToPath(import.meta.url);

interface MainOptions {
  readonly configuration?: EngineConfiguration;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly host?: string;
  readonly port?: number;
  readonly registerSignalHandlers?: boolean;
}

export interface ServerRuntime {
  readonly baseUrl: string;
  close(): Promise<void>;
}

export async function main(
  options: MainOptions = {},
): Promise<ServerRuntime> {
  const environment = {
    ...process.env,
    ...options.environment,
  };
  const env = envSchema.parse(environment);
  const runtimeHost = new FastifyBreeRuntimeHost({
    host: options.host,
    port: options.port ?? env.PORT,
  });
  const engine = createEngine(
    options.configuration ?? createBlankEngineConfiguration(environment),
    runtimeHost,
    {
      hmacVerify: false,
      webhookSecrets: {},
      databaseSessionFactory: createDatabaseAdapter,
      databaseSessionModule: '@niceandjunky/bridgekit-baseline',
    },
  );
  let closed = false;
  let removeSignalHandlers = (): void => {};

  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    removeSignalHandlers();
    await engine.stop();
  };

  try {
    await engine.start();
    if (options.registerSignalHandlers !== false) {
      const shutdown = (signal: string): void => {
        void close()
          .then(() => {
            console.log(`[server] stopped after ${signal}`);
            process.exitCode = 0;
          })
          .catch((error: unknown) => {
            console.error('[server] shutdown failed', error);
            process.exitCode = 1;
          });
      };
      const handleSigterm = (): void => shutdown('SIGTERM');
      const handleSigint = (): void => shutdown('SIGINT');
      process.on('SIGTERM', handleSigterm);
      process.on('SIGINT', handleSigint);
      removeSignalHandlers = (): void => {
        process.off('SIGTERM', handleSigterm);
        process.off('SIGINT', handleSigint);
      };
    }
    return {
      baseUrl: engine.httpBaseUrl(),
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

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(modulePath)
) {
  main().catch((error: unknown) => {
    console.error('[server] startup failed', error);
    process.exitCode = 1;
  });
}

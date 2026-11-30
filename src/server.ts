// SPDX-License-Identifier: Apache-2.0
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from './env.js';
import { PayloadValidator } from './engine/webhooks/payload-validator.js';
import { DeduplicationEngine } from './engine/webhooks/deduplication-engine.js';
import { TARLogger } from './engine/webhooks/tar-logger.js';
import { WebhookHandler } from './engine/webhooks/handler.js';
import { RequestOrchestrator } from './engine/webhooks/request-orchestrator.js';
import { HealthCheck } from './engine/webhooks/health-check.js';
import {
  bootstrap,
  type BootstrapContext,
} from './systems/bootstrap.js';
import type { EngineConfiguration } from './engine/engine-configuration.js';
import {
  Engine,
  EngineLifecycle,
} from './engine/engine-runtime.js';
import type {
  SyncScheduleDefinition,
} from './engine/contracts/sync-schedule.js';
import {
  bridgekitSyncSchedules,
} from './systems/registry.js';

export interface MainOptions {
  bootstrapApplication?: (
    options: { startWorkers: false },
  ) => Promise<BootstrapContext>;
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

export interface CreateEngineOptions {
  host?: string;
  port?: number;
}

interface HttpRuntime {
  fastify: FastifyInstance;
  close(): Promise<void>;
}

interface RuntimeHost {
  lifecycle: {
    initialize(): Promise<void>;
    startHttp(): Promise<void>;
    startWorkers(): Promise<void>;
    close(): Promise<void>;
  };
  bootstrapContext(): BootstrapContext;
  httpRuntime(): HttpRuntime;
}

async function startHttpRuntime(
  bootstrapContext: BootstrapContext,
  options: Pick<MainOptions, 'createServer' | 'host' | 'port'>,
): Promise<HttpRuntime> {
  const { database: db } = bootstrapContext;
  const fastify = (options.createServer ?? (() => Fastify()))();
  const close = (): Promise<void> => fastify.close();

  try {
    console.log('[bootstrap] Creating Fastify server...');
    console.log('[bootstrap] Initializing webhook handler components...');

    const validator = new PayloadValidator();
    const deduplicationEngine = new DeduplicationEngine();
    const tarLogger = new TARLogger();
    const webhookHandler = new WebhookHandler(db, {
      webhookSecrets: config.webhookSecrets,
      hmacVerify: config.hmacVerify === 'true',
    }, validator, deduplicationEngine, tarLogger);
    const orchestrator = new RequestOrchestrator(webhookHandler);
    const healthCheck = new HealthCheck(db);

    fastify.get('/health', async (
      _request: FastifyRequest,
      reply: FastifyReply,
    ) => {
      const status = healthCheck.check();
      const statusCode = status.status === 'healthy' ? 200 : 503;
      return reply.status(statusCode).send(status);
    });

    fastify.post(
      '/webhooks/:system/:event',
      { bodyLimit: 1048576 },
      (request: FastifyRequest, reply: FastifyReply) =>
        orchestrator.handleWebhookRequest(request, reply),
    );

    const routesList = ['/health', '/webhooks/{system}/{event}'];
    console.log(`[bootstrap] Routes registered: ${routesList.join(', ')}`);

    const host = options.host ?? '0.0.0.0';
    const port = options.port ?? config.port;
    console.log(`[bootstrap] Starting Fastify server on http://${host}:${port}...`);
    await fastify.listen({ port, host });
    console.log(`[bootstrap] Fastify server listening on http://${host}:${port}`);

    return { fastify, close };
  } catch (error) {
    try {
      await close();
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        'HTTP startup failed and cleanup also failed',
        { cause: closeError },
      );
    }
    throw error;
  }
}

function createRuntimeHost(
  initializeBootstrap: () => Promise<BootstrapContext>,
  options: Pick<MainOptions, 'createServer' | 'host' | 'port'>,
): RuntimeHost {
  let bootstrapContext: BootstrapContext | undefined;
  let httpRuntime: HttpRuntime | undefined;
  let workersStarting = false;
  let closePromise: Promise<void> | undefined;

  const requireBootstrapContext = (): BootstrapContext => {
    if (bootstrapContext === undefined) {
      throw new Error('Engine resources must be initialized before startup');
    }
    return bootstrapContext;
  };

  return {
    lifecycle: {
      async initialize() {
        bootstrapContext = await initializeBootstrap();
      },
      async startHttp() {
        httpRuntime = await startHttpRuntime(
          requireBootstrapContext(),
          options,
        );
      },
      async startWorkers() {
        workersStarting = true;
        await requireBootstrapContext().scheduler.start();
      },
      close() {
        closePromise ??= (async () => {
          const errors: unknown[] = [];
          if (httpRuntime !== undefined) {
            try {
              await httpRuntime.close();
            } catch (error) {
              errors.push(error);
            }
          }
          if (bootstrapContext !== undefined && workersStarting) {
            try {
              await bootstrapContext.scheduler.stop();
            } catch (error) {
              errors.push(error);
            }
          }
          if (bootstrapContext !== undefined) {
            try {
              bootstrapContext.database.close();
            } catch (error) {
              errors.push(error);
            }
          }
          if (errors.length === 1) {
            throw errors[0];
          }
          if (errors.length > 1) {
            throw new AggregateError(
              errors,
              'Failed to close all Engine resources',
            );
          }
        })();
        return closePromise;
      },
    },
    bootstrapContext: requireBootstrapContext,
    httpRuntime() {
      if (httpRuntime === undefined) {
        throw new Error('HTTP resources are unavailable for this Engine role');
      }
      return httpRuntime;
    },
  };
}

export function createEngine(
  configuration: EngineConfiguration,
  options: CreateEngineOptions = {},
): Engine {
  const runtime = createRuntimeHost(
    () => bootstrap({
      validatedConfiguration: configuration,
      startWorkers: false,
    }),
    options,
  );
  return new Engine(configuration, runtime.lifecycle);
}

/**
 * Main server initialization function
 */
export async function main(
  options: MainOptions = {},
): Promise<ServerRuntime> {
  const bootstrapApplication = options.bootstrapApplication;
  const runtime = createRuntimeHost(
    bootstrapApplication !== undefined
      ? () => bootstrapApplication({ startWorkers: false })
      : () => bootstrap({
        syncSchedules: options.syncSchedules ?? bridgekitSyncSchedules,
        startWorkers: false,
      }),
    options,
  );
  const lifecycle = new EngineLifecycle('all', runtime.lifecycle);
  let removeSignalHandlers = (): void => {};

  const close = async (): Promise<void> => {
    removeSignalHandlers();
    await lifecycle.stop();
  };

  try {
    await lifecycle.start();
    const bootstrapContext = runtime.bootstrapContext();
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

const modulePath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(modulePath)) {
  main().catch((error) => {
    console.error('[bootstrap] Unhandled error:', error);
    process.exit(1);
  });
}

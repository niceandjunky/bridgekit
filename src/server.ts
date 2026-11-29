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
import type {
  SyncScheduleDefinition,
} from './engine/contracts/sync-schedule.js';

export interface MainOptions {
  bootstrapApplication?: () => Promise<BootstrapContext>;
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

const defaultSyncSchedules: readonly SyncScheduleDefinition[] = [{
  processName: 'hr-employees-learning',
  sourceSystem: 'hr',
  eventType: 'sync-schedule',
  recurrence: {
    type: 'daily',
    localTime: '01:00',
  },
  timeZone: 'UTC',
}];

/**
 * Main server initialization function
 */
export async function main(
  options: MainOptions = {},
): Promise<ServerRuntime> {
  const bootstrapContext = await (
    options.bootstrapApplication
      ?? (() => bootstrap({
        syncSchedules: options.syncSchedules ?? defaultSyncSchedules,
      }))
  )();
  const { database: db, scheduler } = bootstrapContext;
  const fastify = (options.createServer ?? (() => Fastify()))();
  let closePromise: Promise<void> | undefined;
  let removeSignalHandlers = (): void => {};

  const close = (): Promise<void> => {
    closePromise ??= (async () => {
      removeSignalHandlers();
      const errors: unknown[] = [];

      try {
        await fastify.close();
      } catch (error) {
        errors.push(error);
      }
      try {
        await scheduler.stop();
      } catch (error) {
        errors.push(error);
      }
      try {
        db.close();
      } catch (error) {
        errors.push(error);
      }

      if (errors.length === 1) {
        throw errors[0];
      }
      if (errors.length > 1) {
        throw new AggregateError(errors, 'Failed to close all server resources');
      }
    })();
    return closePromise;
  };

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

    // Register /health endpoint
    fastify.get('/health', async (_request: FastifyRequest, reply: FastifyReply) => {
      const status = healthCheck.check();
      const statusCode = status.status === 'healthy' ? 200 : 503;
      return reply.status(statusCode).send(status);
    });

    // Register webhook handler route
    fastify.post(
      '/webhooks/:system/:event',
      { bodyLimit: 1048576 },
      (req: FastifyRequest, reply: FastifyReply) =>
        orchestrator.handleWebhookRequest(req, reply)
    );

    const routesList = ['/health', '/webhooks/{system}/{event}'];
    console.log(`[bootstrap] Routes registered: ${routesList.join(', ')}`);

    const host = options.host ?? '0.0.0.0';
    const port = options.port ?? config.port;
    console.log(`[bootstrap] Starting Fastify server on http://${host}:${port}...`);
    await fastify.listen({ port, host });
    console.log(`[bootstrap] Fastify server listening on http://${host}:${port}`);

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
      fastify,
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

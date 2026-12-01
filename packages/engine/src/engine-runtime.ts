// SPDX-License-Identifier: Apache-2.0
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AddressInfo } from 'node:net';
import type { EngineConfiguration } from './engine-configuration.js';
import type {
  SyncScheduleDefinition,
} from './contracts/sync-schedule.js';
import { PayloadValidator } from './webhooks/payload-validator.js';
import { DeduplicationEngine } from './webhooks/deduplication-engine.js';
import { TARLogger } from './webhooks/tar-logger.js';
import { WebhookHandler } from './webhooks/handler.js';
import { RequestOrchestrator } from './webhooks/request-orchestrator.js';
import { HealthCheck } from './webhooks/health-check.js';
import {
  bootstrapEngine,
  type EngineBootstrapContext,
} from './engine-bootstrap.js';

export type EngineRuntimeRole = EngineConfiguration['policy']['role'];
export type { EngineBootstrapContext } from './engine-bootstrap.js';

export interface CreateEngineOptions {
  syncSchedules?: readonly SyncScheduleDefinition[];
  webhookSecrets?: Readonly<Record<string, string>>;
  hmacVerify?: boolean;
  host?: string;
  port?: number;
}

export interface EngineRuntimeHost {
  initialize(): Promise<void>;
  startHttp(): Promise<void>;
  startWorkers(): Promise<void>;
  httpBaseUrl?(): string;
  close(): Promise<void>;
}

export class EngineLifecycle {
  private startPromise?: Promise<void>;
  private stopPromise?: Promise<void>;
  private initialized = false;

  constructor(
    private readonly role: EngineRuntimeRole,
    private readonly host: EngineRuntimeHost,
  ) {}

  start(): Promise<void> {
    this.startPromise ??= this.startInternal();
    return this.startPromise;
  }

  stop(): Promise<void> {
    this.stopPromise ??= (async () => {
      if (this.startPromise !== undefined) {
        try {
          await this.startPromise;
        } catch {
          return;
        }
      }
      if (this.initialized) {
        await this.host.close();
      }
    })();
    return this.stopPromise;
  }

  private async startInternal(): Promise<void> {
    await this.host.initialize();
    this.initialized = true;

    try {
      if (this.role === 'workers' || this.role === 'all') {
        await this.host.startWorkers();
      }
      if (this.role === 'http' || this.role === 'all') {
        await this.host.startHttp();
      }
    } catch (error) {
      try {
        await this.host.close();
        this.initialized = false;
      } catch (closeError) {
        throw new AggregateError(
          [error, closeError],
          'Engine startup failed and cleanup also failed',
          { cause: closeError },
        );
      }
      throw error;
    }
  }
}

export class Engine extends EngineLifecycle {
  constructor(
    readonly configuration: EngineConfiguration,
    private readonly runtimeHost: EngineRuntimeHost,
  ) {
    super(configuration.policy.role, runtimeHost);
  }

  httpBaseUrl(): string {
    if (this.runtimeHost.httpBaseUrl === undefined) {
      throw new Error('HTTP resources are unavailable for this Engine');
    }
    return this.runtimeHost.httpBaseUrl();
  }
}

interface HttpRuntime {
  baseUrl: string;
  close(): Promise<void>;
}

export interface EngineRuntimeHandle {
  engine: Engine;
  bootstrapContext(): EngineBootstrapContext;
  httpRuntime(): HttpRuntime;
}

export interface CreateEngineRuntimeOptions extends CreateEngineOptions {
  initialize?: () => Promise<EngineBootstrapContext>;
  createServer?: () => FastifyInstance;
}

async function startHttpRuntime(
  bootstrapContext: EngineBootstrapContext,
  options: Pick<
    CreateEngineRuntimeOptions,
    'createServer' | 'host' | 'port' | 'webhookSecrets' | 'hmacVerify'
  >,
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
      webhookSecrets: options.webhookSecrets ?? {},
      hmacVerify: options.hmacVerify ?? false,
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
    const port = options.port ?? 3000;
    console.log(`[bootstrap] Starting Fastify server on http://${host}:${port}...`);
    await fastify.listen({ port, host });
    console.log(`[bootstrap] Fastify server listening on http://${host}:${port}`);

    const address = fastify.server.address();
    if (address === null) {
      throw new Error('HTTP server did not expose a bound address');
    }
    let addressHost: string;
    if (typeof address === 'string') {
      addressHost = address;
    } else {
      const boundAddress = address as AddressInfo;
      const host = boundAddress.address === '::'
        || boundAddress.address === '0.0.0.0'
        ? '127.0.0.1'
        : boundAddress.address;
      addressHost = `${host.includes(':') ? `[${host}]` : host}:${boundAddress.port}`;
    }

    return {
      baseUrl: `http://${addressHost}`,
      close,
    };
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
  initializeBootstrap: () => Promise<EngineBootstrapContext>,
  options: Pick<
    CreateEngineRuntimeOptions,
    'createServer' | 'host' | 'port' | 'webhookSecrets' | 'hmacVerify'
  >,
): {
  lifecycle: EngineRuntimeHost;
  bootstrapContext(): EngineBootstrapContext;
  httpRuntime(): HttpRuntime;
} {
  let bootstrapContext: EngineBootstrapContext | undefined;
  let httpRuntime: HttpRuntime | undefined;
  let closePromise: Promise<void> | undefined;

  const requireBootstrapContext = (): EngineBootstrapContext => {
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
        await requireBootstrapContext().scheduler.start();
      },
      httpBaseUrl() {
        return httpRuntime?.baseUrl
          ?? (() => {
            throw new Error('HTTP resources are unavailable for this Engine role');
          })();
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
          if (bootstrapContext !== undefined) {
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

function createEngineRuntime(
  configuration: EngineConfiguration,
  options: CreateEngineRuntimeOptions = {},
): EngineRuntimeHandle {
  const initialize = options.initialize
    ?? (() => bootstrapEngine(configuration, options.syncSchedules));
  const runtime = createRuntimeHost(initialize, options);
  const engine = new Engine(configuration, runtime.lifecycle);
  return {
    engine,
    bootstrapContext: runtime.bootstrapContext,
    httpRuntime: runtime.httpRuntime,
  };
}

export function createEngine(
  configuration: EngineConfiguration,
  options: CreateEngineOptions = {},
): Engine {
  return createEngineRuntime(configuration, options).engine;
}

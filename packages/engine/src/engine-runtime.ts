// SPDX-License-Identifier: Apache-2.0
import Fastify from 'fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AddressInfo } from 'node:net';
import type { EngineConfiguration } from './engine-configuration.js';
import type {
  SyncScheduleDefinition,
} from './contracts/sync-schedule.js';
import type {
  AsyncAppPersistenceSession,
  AsyncAppPersistenceSessionFactory,
} from './persistence/app-persistence-contract.js';
import { getEngineTar } from './persistence/engine-tar.js';
import { PayloadValidator } from './webhooks/payload-validator.js';
import { EngineWebhookAcceptor } from './webhooks/webhook-acceptor.js';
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
  appDatabaseSession?: AsyncAppPersistenceSession;
  appDatabaseSessionFactory?: AsyncAppPersistenceSessionFactory;
  appDatabaseSessionModule?: string;
  databaseSessionFactory?: AsyncAppPersistenceSessionFactory;
  databaseSessionModule?: string;
}

export interface EngineRuntimeHost {
  initialize(): Promise<void>;
  startHttp(): Promise<void>;
  startWorkers(): Promise<void>;
  httpBaseUrl?(): string;
  close(): Promise<void>;
}

const engineImplementation: unique symbol = Symbol('Engine implementation');

export abstract class Engine {
  abstract readonly [engineImplementation]: void;

  abstract readonly configuration: EngineConfiguration;

  abstract start(): Promise<void>;

  abstract stop(): Promise<void>;

  abstract httpBaseUrl(): string;
}

class RuntimeEngine extends Engine {
  readonly [engineImplementation] = undefined;
  private startPromise?: Promise<void>;
  private stopPromise?: Promise<void>;
  private initialized = false;

  constructor(
    readonly configuration: EngineConfiguration,
    private readonly runtimeHost: EngineRuntimeHost,
  ) {
    super();
  }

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
        await this.runtimeHost.close();
      }
    })();
    return this.stopPromise;
  }

  private async startInternal(): Promise<void> {
    try {
      await this.runtimeHost.initialize();
      this.initialized = true;

      if (this.stopPromise !== undefined) return;

      const role = this.configuration.policy.role;
      if (role === 'workers' || role === 'all') {
        await this.runtimeHost.startWorkers();
      }
      if (role === 'http' || role === 'all') {
        await this.runtimeHost.startHttp();
      }
    } catch (error) {
      try {
        await this.runtimeHost.close();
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

  httpBaseUrl(): string {
    if (this.runtimeHost.httpBaseUrl === undefined) {
      throw new Error('HTTP resources are unavailable for this Engine');
    }
    return this.runtimeHost.httpBaseUrl();
  }
}

export function createEngineWithRuntimeHost(
  configuration: EngineConfiguration,
  runtimeHost: EngineRuntimeHost,
): Engine {
  return new RuntimeEngine(configuration, runtimeHost);
}

interface HttpRuntime {
  baseUrl: string;
  close(): Promise<void>;
}

async function startHttpRuntime(
  bootstrapContext: EngineBootstrapContext,
  options: Pick<
    CreateEngineOptions,
    'host' | 'port' | 'webhookSecrets' | 'hmacVerify'
  >,
): Promise<HttpRuntime> {
  const { database: db } = bootstrapContext;
  const fastify = Fastify();
  const close = (): Promise<void> => fastify.close();

  try {
    console.log('[bootstrap] Creating Fastify server...');
    console.log('[bootstrap] Initializing webhook handler components...');

    const validator = new PayloadValidator();
    const acceptor = new EngineWebhookAcceptor(getEngineTar(db));
    const webhookHandler = new WebhookHandler({
      webhookSecrets: options.webhookSecrets ?? {},
      hmacVerify: options.hmacVerify ?? false,
    }, validator, acceptor);
    const orchestrator = new RequestOrchestrator(webhookHandler);
    const healthCheck = new HealthCheck(db);

    fastify.get('/health', async (
      _request: FastifyRequest,
      reply: FastifyReply,
    ) => {
      const status = await healthCheck.check();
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
    CreateEngineOptions,
    'host' | 'port' | 'webhookSecrets' | 'hmacVerify'
  >,
): EngineRuntimeHost {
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
            await bootstrapContext.database.close();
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
  };
}

export function createEngine(
  configuration: EngineConfiguration,
  options: CreateEngineOptions = {},
): Engine {
  const runtimeHost = createRuntimeHost(
    () => bootstrapEngine(
      configuration,
      options.syncSchedules,
      options.appDatabaseSession,
      options.appDatabaseSessionFactory,
      options.appDatabaseSessionModule,
      options.databaseSessionFactory,
      options.databaseSessionModule,
    ),
    options,
  );
  return createEngineWithRuntimeHost(configuration, runtimeHost);
}

// SPDX-License-Identifier: Apache-2.0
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
import type {
  EngineRuntimeHost,
  EngineRuntimeRoute,
} from './runtime-host.js';

export type EngineRuntimeRole = EngineConfiguration['policy']['role'];
export type { EngineBootstrapContext } from './engine-bootstrap.js';
export type {
  EngineRuntimeHost,
  EngineRuntimeJob,
  EngineRuntimeHttpMethod,
  EngineRuntimeRequest,
  EngineRuntimeResponse,
  EngineRuntimeRoute,
} from './runtime-host.js';

export interface CreateEngineOptions {
  syncSchedules?: readonly SyncScheduleDefinition[];
  webhookSecrets?: Readonly<Record<string, string>>;
  hmacVerify?: boolean;
  appDatabaseSession?: AsyncAppPersistenceSession;
  appDatabaseSessionFactory?: AsyncAppPersistenceSessionFactory;
  appDatabaseSessionModule?: string;
  databaseSessionFactory?: AsyncAppPersistenceSessionFactory;
  databaseSessionModule?: string;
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
  private closePromise?: Promise<void>;
  private bootstrapContext?: EngineBootstrapContext;

  constructor(
    readonly configuration: EngineConfiguration,
    private readonly runtimeHost: EngineRuntimeHost,
    private readonly options: CreateEngineOptions,
  ) {
    super();
  }

  start(): Promise<void> {
    this.startPromise ??= this.startInternal();
    return this.startPromise;
  }

  stop(): Promise<void> {
    this.stopPromise ??= (async () => {
      if (this.startPromise === undefined) return;
      try {
        await this.startPromise;
      } catch {
        return;
      }
      await this.close();
    })();
    return this.stopPromise;
  }

  httpBaseUrl(): string {
    return this.runtimeHost.httpBaseUrl();
  }

  private async startInternal(): Promise<void> {
    try {
      this.bootstrapContext = await bootstrapEngine(
        this.configuration,
        this.options.syncSchedules,
        this.options.appDatabaseSession,
        this.options.appDatabaseSessionFactory,
        this.options.appDatabaseSessionModule,
        this.options.databaseSessionFactory,
        this.options.databaseSessionModule,
      );

      if (this.stopPromise !== undefined) return;

      const role = this.configuration.policy.role;
      if (role === 'workers' || role === 'all') {
        await this.runtimeHost.startWorkers(this.bootstrapContext.jobs);
      }
      if (role === 'http' || role === 'all') {
        await this.runtimeHost.startHttp(
          createEngineRuntimeRoutes(
            this.bootstrapContext,
            this.options,
          ),
        );
      }
    } catch (error) {
      try {
        await this.close();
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

  private close(): Promise<void> {
    this.closePromise ??= (async () => {
      const errors: unknown[] = [];
      try {
        await this.runtimeHost.stop();
      } catch (error) {
        errors.push(error);
      }
      if (this.bootstrapContext !== undefined) {
        try {
          await this.bootstrapContext.close();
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
    return this.closePromise;
  }
}

export function createEngine(
  configuration: EngineConfiguration,
  runtimeHost: EngineRuntimeHost,
  options: CreateEngineOptions = {},
): Engine {
  return new RuntimeEngine(configuration, runtimeHost, options);
}

export function createEngineWithRuntimeHost(
  configuration: EngineConfiguration,
  runtimeHost: EngineRuntimeHost,
  options: CreateEngineOptions = {},
): Engine {
  return createEngine(configuration, runtimeHost, options);
}

function createEngineRuntimeRoutes(
  bootstrapContext: EngineBootstrapContext,
  options: CreateEngineOptions,
): readonly EngineRuntimeRoute[] {
  const { database } = bootstrapContext;
  const validator = new PayloadValidator();
  const acceptor = new EngineWebhookAcceptor(getEngineTar(database));
  const webhookHandler = new WebhookHandler({
    webhookSecrets: options.webhookSecrets ?? {},
    hmacVerify: options.hmacVerify ?? false,
  }, validator, acceptor);
  const orchestrator = new RequestOrchestrator(webhookHandler);
  const healthCheck = new HealthCheck(database);

  return [
    {
      method: 'GET',
      path: '/health',
      handler: async () => {
        const status = await healthCheck.check();
        return {
          statusCode: status.status === 'healthy' ? 200 : 503,
          body: status,
        };
      },
    },
    {
      method: 'POST',
      path: '/webhooks/{system}/{event}',
      bodyLimitBytes: 1048576,
      handler: (request) => orchestrator.handleWebhookRequest(request),
    },
  ];
}

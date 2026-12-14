// SPDX-License-Identifier: Apache-2.0
import Bree from 'bree';
import Fastify from 'fastify';
import type { AddressInfo } from 'node:net';
import { engineWorkerRoot } from './worker-jobs.js';
import type {
  EngineRuntimeHost,
  EngineRuntimeJob,
  EngineRuntimeRequest,
  EngineRuntimeRoute,
} from './runtime-host.js';

export interface FastifyBreeRuntimeHostOptions {
  readonly host?: string;
  readonly port?: number;
}

interface HttpRuntime {
  readonly baseUrl: string;
  close(): Promise<void>;
}

interface WorkerRuntime {
  start(): Promise<void>;
  stop(): Promise<void>;
}

export class FastifyBreeRuntimeHost implements EngineRuntimeHost {
  private httpRuntime?: HttpRuntime;
  private workerRuntime?: WorkerRuntime;
  private stopPromise?: Promise<void>;

  constructor(
    private readonly options: FastifyBreeRuntimeHostOptions = {},
  ) {}

  async startHttp(
    routes: readonly EngineRuntimeRoute[],
  ): Promise<void> {
    if (this.httpRuntime !== undefined) {
      throw new Error('HTTP runtime is already started');
    }

    const fastify = Fastify();
    this.stopPromise = undefined;

    try {
      for (const route of routes) {
        fastify.route({
          method: route.method,
          url: fastifyPath(route.path),
          ...(route.bodyLimitBytes === undefined
            ? {}
            : { bodyLimit: route.bodyLimitBytes }),
          handler: async (request, reply) => {
            const response = await route.handler(
              runtimeRequest(request),
            );
            return reply.status(response.statusCode).send(response.body);
          },
        });
      }

      const host = this.options.host ?? '0.0.0.0';
      const port = this.options.port ?? 3000;
      console.log(`[bootstrap] Starting Fastify server on http://${host}:${port}...`);
      await fastify.listen({ port, host });

      const address = fastify.server.address();
      if (address === null) {
        throw new Error('HTTP server did not expose a bound address');
      }
      const baseUrl = httpBaseUrl(address);
      console.log(`[bootstrap] Fastify server listening on ${baseUrl}`);
      this.httpRuntime = {
        baseUrl,
        close: () => fastify.close(),
      };
    } catch (error) {
      try {
        await fastify.close();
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

  startWorkers(
    jobs: readonly EngineRuntimeJob[],
  ): Promise<void> {
    if (this.workerRuntime !== undefined) {
      throw new Error('Worker runtime is already started');
    }

    this.stopPromise = undefined;
    const scheduler = new Bree({
      root: engineWorkerRoot,
      jobs: [...jobs],
    });
    this.workerRuntime = {
      start: scheduler.start.bind(scheduler),
      stop: scheduler.stop.bind(scheduler),
    };
    return this.workerRuntime.start();
  }

  httpBaseUrl(): string {
    if (this.httpRuntime === undefined) {
      throw new Error('HTTP resources are unavailable for this Engine role');
    }
    return this.httpRuntime.baseUrl;
  }

  stop(): Promise<void> {
    this.stopPromise ??= this.stopInternal();
    return this.stopPromise;
  }

  private async stopInternal(): Promise<void> {
    const errors: unknown[] = [];
    if (this.httpRuntime !== undefined) {
      try {
        await this.httpRuntime.close();
      } catch (error) {
        errors.push(error);
      } finally {
        this.httpRuntime = undefined;
      }
    }
    if (this.workerRuntime !== undefined) {
      try {
        await this.workerRuntime.stop();
      } catch (error) {
        errors.push(error);
      } finally {
        this.workerRuntime = undefined;
      }
    }
    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(
        errors,
        'Failed to stop all Engine runtime resources',
      );
    }
  }
}

function fastifyPath(path: string): string {
  return path.replace(/\{([A-Za-z0-9_]+)\}/gu, ':$1');
}

function runtimeRequest(
  request: Parameters<
    Parameters<ReturnType<typeof Fastify>['route']>[0]['handler']
  >[0],
): EngineRuntimeRequest {
  const headers: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) {
      headers[name.toLowerCase()] =
        Array.isArray(value) ? value.join(', ') : value;
    }
  }
  const params = request.params as Record<string, string>;
  return {
    params: { ...params },
    headers,
    body: request.body,
    rawBody: JSON.stringify(request.body),
  };
}

function httpBaseUrl(address: string | AddressInfo): string {
  if (typeof address === 'string') {
    return `http://${address}`;
  }
  const host = address.address === '::' || address.address === '0.0.0.0'
    ? '127.0.0.1'
    : address.address;
  const formattedHost = host.includes(':') ? `[${host}]` : host;
  return `http://${formattedHost}:${address.port}`;
}

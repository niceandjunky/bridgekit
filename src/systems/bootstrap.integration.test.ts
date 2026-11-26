// SPDX-License-Identifier: Apache-2.0
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from '../server.js';
import { bootstrap, type BootstrapContext } from './bootstrap.js';

const environment = {
  APP_DB_CONNECTION: ':memory:',
  HR_DB_CONNECTION: 'postgresql://hr.example.test/bridge',
  LEARNING_DB_CONNECTION: 'mysql://learning.example.test/bridge',
};
const inMemoryRegistry = {
  app: { type: 'sqlite', enabled: true },
  source: { type: 'sqlite', enabled: true },
  target: { type: 'sqlite', enabled: true },
} as const;
const inMemoryEnvironment = {
  APP_DB_CONNECTION: ':memory:',
  SOURCE_DB_CONNECTION: ':memory:',
  TARGET_DB_CONNECTION: ':memory:',
};

const runtimes: BootstrapContext[] = [];

afterEach(() => {
  for (const runtime of runtimes.splice(0)) {
    if (runtime.database.open) {
      runtime.database.close();
    }
    for (const connection of Object.values(runtime.connections)) {
      if (
        connection.status === 'connected'
        && isClosableConnection(connection.connection)
        && connection.connection.open
      ) {
        connection.connection.close();
      }
    }
  }
});

function isClosableConnection(
  connection: unknown,
): connection is { close(): void; open: boolean } {
  return typeof connection === 'object'
    && connection !== null
    && 'close' in connection
    && typeof connection.close === 'function'
    && 'open' in connection
    && typeof connection.open === 'boolean';
}

describe('bootstrap integration', () => {
  it('initializes APP and system schemas in in-memory SQLite databases', async () => {
    const context = await bootstrap({
      registry: inMemoryRegistry,
      policies: [],
      environment: inMemoryEnvironment,
      workerJobs: [],
      dependencies: {
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });
    runtimes.push(context);

    const tables = context.database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;

    expect(tables.map(({ name }) => name)).toEqual(expect.arrayContaining([
      'systems',
      'entities',
      'mappings',
      'sync_logs',
      'polling_runs',
      'reconciliation_runs',
    ]));
    expect(context.connections.source.status).toBe('connected');
    expect(context.connections.target.status).toBe('connected');
    expect(context.config.systems.app.connection).toBe(':memory:');
  });

  it('bootstraps before the server is created', async () => {
    const order: string[] = [];
    const runtime = await main({
      host: '127.0.0.1',
      port: 0,
      registerSignalHandlers: false,
      bootstrapApplication: async () => {
        order.push('bootstrap');
        const context = await bootstrap({
          environment,
          workerJobs: [],
          dependencies: {
            initializeSystemConnection: vi.fn().mockResolvedValue({ connected: true }),
            createWorkerScheduler: vi.fn().mockReturnValue({
              start: vi.fn(),
              stop: vi.fn(),
            }),
            logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
          },
        });
        return context;
      },
      createServer: () => {
        order.push('server');
        return Fastify();
      },
    });

    expect(order).toEqual(['bootstrap', 'server']);
    expect(runtime.fastify.server.listening).toBe(true);

    await runtime.close();
  });
});

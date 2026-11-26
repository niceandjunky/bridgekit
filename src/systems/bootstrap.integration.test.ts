// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from '../server.js';
import { bootstrap, type BootstrapContext } from './bootstrap.js';

const environment = {
  APP_CONNECTION_TYPE: 'sqlite',
  APP_CONNECTION_STRING: ':memory:',
};
const inMemoryRegistry = {
  app: { enabled: true },
  source: { enabled: true },
  target: { enabled: true },
} as const;

const runtimes: BootstrapContext[] = [];
const temporaryDirectories: string[] = [];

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
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true });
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
  it('does not create a configured external SQLite file during bootstrap', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'bridgekit-bootstrap-'));
    temporaryDirectories.push(directory);
    const missingPath = path.join(directory, 'missing.db');

    const context = await bootstrap({
      registry: {
        app: inMemoryRegistry.app,
        target: inMemoryRegistry.target,
      },
      policies: [],
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        TARGET_CONNECTION_TYPE: 'sqlite',
        TARGET_CONNECTION_STRING: missingPath,
      },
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

    expect(context.connections.target.status).toBe('unavailable');
    expect(existsSync(missingPath)).toBe(false);
  });

  it('opens existing external SQLite files without creating or migrating schemas', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'bridgekit-bootstrap-'));
    temporaryDirectories.push(directory);
    const sourcePath = path.join(directory, 'source.db');
    const targetPath = path.join(directory, 'target.db');
    new Database(sourcePath).close();
    new Database(targetPath).close();

    const context = await bootstrap({
      registry: inMemoryRegistry,
      policies: [],
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        SOURCE_CONNECTION_TYPE: 'sqlite',
        SOURCE_CONNECTION_STRING: sourcePath,
        TARGET_CONNECTION_TYPE: 'sqlite',
        TARGET_CONNECTION_STRING: targetPath,
      },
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
    expect(context.config.systems.app).toMatchObject({
      type: 'sqlite',
      connectionString: ':memory:',
    });
    const source = context.connections.source;
    if (source.status !== 'connected') {
      throw new Error(`Expected source connection: ${source.error}`);
    }
    const sourceTables = (source.connection as Database.Database)
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all();
    expect(sourceTables).toEqual([]);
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

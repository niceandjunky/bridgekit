// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { DatabaseConnection } from '../db/database.js';
import { bootstrap } from './bootstrap.js';

describe('bootstrap', () => {
  it('fails before environment validation when the registry is invalid', async () => {
    const validateSystemConfigs = vi.fn();

    await expect(bootstrap({
      dependencies: {
        validateRegistry: () => {
          throw new Error('APP system must always be enabled');
        },
        validateSystemConfigs,
      },
    })).rejects.toThrow(
      'Bootstrap step 1 (registry validation) failed: APP system must always be enabled',
    );

    expect(validateSystemConfigs).not.toHaveBeenCalled();
  });

  it('fails fast with a clear environment validation error', async () => {
    const initializeDatabase = vi.fn();

    await expect(bootstrap({
      dependencies: {
        validateSystemConfigs: () => {
          throw new Error('HR_DB_CONNECTION is required for enabled system hr');
        },
        initializeDatabase,
      },
    })).rejects.toThrow(
      'Bootstrap step 2 (environment validation) failed: HR_DB_CONNECTION is required for enabled system hr',
    );

    expect(initializeDatabase).not.toHaveBeenCalled();
  });

  it('validates environment variables for the injected registry', async () => {
    const database = {
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;

    const context = await bootstrap({
      registry: {
        app: { type: 'sqlite', enabled: true },
      },
      policies: [],
      environment: {
        APP_DB_CONNECTION: ':memory:',
      },
      workerJobs: [],
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection: vi.fn(),
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(Object.keys(context.config.systems)).toEqual(['app']);
  });

  it('initializes and probes the APP database from validated configuration', async () => {
    const queryProbe = vi.fn().mockReturnValue({ ok: 1 });
    const database = {
      prepare: vi.fn().mockReturnValue({ get: queryProbe }),
    } as unknown as DatabaseConnection;
    const initializeDatabase = vi.fn().mockReturnValue(database);

    const context = await bootstrap({
      environment: {
        APP_DB_CONNECTION: ':memory:',
        HR_DB_CONNECTION: 'postgresql://hr.example.test/bridge',
        LEARNING_DB_CONNECTION: 'mysql://learning.example.test/bridge',
      },
      dependencies: {
        initializeDatabase,
        initializeSystemConnection: vi.fn().mockResolvedValue({}),
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(initializeDatabase).toHaveBeenCalledWith(':memory:');
    expect(queryProbe).toHaveBeenCalledOnce();
    expect(context.database).toBe(database);
    expect(context.config.systems).toEqual({
      app: {
        type: 'sqlite',
        connection: ':memory:',
        ssl: false,
        sslCaPath: undefined,
        pollIntervalMinutes: 360,
      },
      hr: expect.objectContaining({
        type: 'postgres',
        connection: 'postgresql://hr.example.test/bridge',
      }),
      learning: expect.objectContaining({
        type: 'mysql',
        connection: 'mysql://learning.example.test/bridge',
      }),
    });
  });

  it('closes the APP database when its connectivity probe fails', async () => {
    const close = vi.fn();
    const database = {
      prepare: vi.fn().mockReturnValue({
        get: vi.fn(() => {
          throw new Error('database is read-only');
        }),
      }),
      close,
    } as unknown as DatabaseConnection;

    await expect(bootstrap({
      environment: {
        APP_DB_CONNECTION: ':memory:',
        HR_DB_CONNECTION: 'postgresql://hr.example.test/bridge',
        LEARNING_DB_CONNECTION: 'mysql://learning.example.test/bridge',
      },
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
      },
    })).rejects.toThrow(
      'Bootstrap step 3 (APP database initialization) failed: database is read-only',
    );

    expect(close).toHaveBeenCalledOnce();
  });

  it('records unavailable external systems without blocking startup', async () => {
    const database = {
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const initializeSystemConnection = vi.fn()
      .mockResolvedValueOnce({ client: 'hr' })
      .mockRejectedValueOnce(new Error('learning unavailable'));
    const warn = vi.fn();

    const context = await bootstrap({
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection,
        createWorkerScheduler: vi.fn().mockReturnValue({
          start: vi.fn(),
          stop: vi.fn(),
        }),
        logger: { info: vi.fn(), warn, error: vi.fn() },
      },
      environment: {
        APP_DB_CONNECTION: ':memory:',
        HR_DB_CONNECTION: 'postgresql://hr.example.test/bridge',
        LEARNING_DB_CONNECTION: 'mysql://learning.example.test/bridge',
      },
    });

    expect(initializeSystemConnection).toHaveBeenCalledTimes(2);
    expect(context.connections.hr).toEqual({
      status: 'connected',
      connection: { client: 'hr' },
    });
    expect(context.connections.learning).toEqual({
      status: 'unavailable',
      error: 'learning unavailable',
    });
    expect(warn).toHaveBeenCalledWith(
      '[bootstrap] System learning is unavailable: learning unavailable',
    );
  });

  it('starts configured workers and logs the startup summary', async () => {
    const database = {
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const start = vi.fn();
    const createWorkerScheduler = vi.fn().mockReturnValue({
      start,
      stop: vi.fn(),
    });
    const info = vi.fn();
    const workers = [
      { name: 'poll-hr', path: '/workers/poll-hr.ts', interval: 1000 },
      {
        name: 'reconcile-hr-learning',
        path: '/workers/reconcile-hr-learning.ts',
        interval: 2000,
      },
    ];

    const context = await bootstrap({
      environment: {
        APP_DB_CONNECTION: ':memory:',
        HR_DB_CONNECTION: 'postgresql://hr.example.test/bridge',
        LEARNING_DB_CONNECTION: 'mysql://learning.example.test/bridge',
      },
      workerJobs: workers,
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection: vi.fn().mockResolvedValue({}),
        createWorkerScheduler,
        logger: { info, warn: vi.fn(), error: vi.fn() },
      },
    });

    expect(createWorkerScheduler).toHaveBeenCalledWith({
      jobs: workers,
      root: expect.any(String),
    });
    expect(start).toHaveBeenCalledOnce();
    expect(context.scheduler).toEqual(expect.objectContaining({ start }));
    expect(context.workers).toEqual(workers);
    expect(info).toHaveBeenCalledWith(
      '[bootstrap] Enabled systems: app, hr, learning',
    );
    expect(info).toHaveBeenCalledWith(
      '[bootstrap] Sync policies: hr -> learning (Employee), hr -> crm (Employee)',
    );
    expect(info).toHaveBeenCalledWith(
      '[bootstrap] Workers: poll-hr (1000ms), reconcile-hr-learning (2000ms)',
    );
  });

  it('passes the validated APP database path to default workers', async () => {
    const database = {
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
    } as unknown as DatabaseConnection;
    const createWorkerScheduler = vi.fn().mockReturnValue({
      start: vi.fn(),
      stop: vi.fn(),
    });

    await bootstrap({
      environment: {
        APP_DB_CONNECTION: '/data/custom-bridgekit.db',
        HR_DB_CONNECTION: 'postgresql://hr.example.test/bridge',
        LEARNING_DB_CONNECTION: 'mysql://learning.example.test/bridge',
      },
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection: vi.fn().mockResolvedValue({}),
        createWorkerScheduler,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });

    const jobs = createWorkerScheduler.mock.calls[0][0].jobs;
    for (const worker of jobs) {
      expect(worker.worker.workerData).toEqual(expect.objectContaining({
        dbPath: '/data/custom-bridgekit.db',
      }));
    }
    expect(jobs.map((worker: { name: string }) => worker.name)).toEqual([
      'processing-worker',
      'action-delivery-worker',
      'cleanup-worker',
    ]);
    expect(jobs.find(
      (worker: { name: string }) => worker.name === 'action-delivery-worker',
    ).worker.workerData).toEqual(expect.objectContaining({
      dbPath: '/data/custom-bridgekit.db',
    }));
    expect(jobs.find(
      (worker: { name: string }) => worker.name === 'cleanup-worker',
    ).worker.workerData).toEqual({
      dbPath: '/data/custom-bridgekit.db',
      driver: 'sqlite',
      retentionDays: 30,
      cleanupIntervalMs: 3600000,
    });
  });

  it('closes the APP database when worker initialization fails', async () => {
    const close = vi.fn();
    const database = {
      prepare: vi.fn().mockReturnValue({ get: vi.fn() }),
      close,
    } as unknown as DatabaseConnection;

    await expect(bootstrap({
      environment: {
        APP_DB_CONNECTION: ':memory:',
        HR_DB_CONNECTION: 'postgresql://hr.example.test/bridge',
        LEARNING_DB_CONNECTION: 'mysql://learning.example.test/bridge',
      },
      dependencies: {
        initializeDatabase: vi.fn().mockReturnValue(database),
        initializeSystemConnection: vi.fn().mockResolvedValue({}),
        createWorkerScheduler: () => {
          throw new Error('Bree unavailable');
        },
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    })).rejects.toThrow(
      'Bootstrap step 5 (worker initialization) failed: Bree unavailable',
    );

    expect(close).toHaveBeenCalledOnce();
  });
});

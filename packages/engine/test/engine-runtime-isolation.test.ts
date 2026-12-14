// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import {
  defineEngineConfiguration,
  type EngineConfigurationInput,
} from '../src/engine-configuration.js';
import {
  createEngineWithRuntimeHost,
  type EngineRuntimeHost,
} from '../src/engine-runtime-test-support.js';

function configuration(): EngineConfigurationInput {
  return {
    policy: {
      role: 'http',
      processingIntervalSeconds: 5,
      triggerProcessingMaxAttempts: 3,
      actionDeliveryMaxAttempts: 3,
      stuckThresholdSeconds: 300,
      cleanupIntervalSeconds: 60,
      retentionDays: 30,
      syncLogRetentionDays: 7,
      mockOutbound: true,
    },
    appDatabase: {
      type: 'sqlite',
      connectionString: ':memory:',
    },
    systemConnections: {},
    integration: {},
  };
}

function runtimeHost(
  overrides: Partial<EngineRuntimeHost> = {},
): EngineRuntimeHost {
  return {
    startHttp: vi.fn(),
    startWorkers: vi.fn(),
    httpBaseUrl: vi.fn(() => 'http://127.0.0.1:3000'),
    stop: vi.fn(),
    ...overrides,
  };
}

describe('Engine lifecycle', () => {
  it('loads the public Engine lifecycle without Client Project modules', async () => {
    vi.resetModules();
    vi.doMock('../../../src/env.js', () => {
      throw new Error('Client Project environment was loaded');
    });
    vi.doMock('./support/fixture-contribution.js', () => {
      throw new Error('package-local contribution was loaded');
    });

    try {
      const engineModule = await import('../src/index.js');
      const engineConfiguration = engineModule.defineEngineConfiguration(
        configuration(),
      );
      const host = runtimeHost();
      const engine = engineModule.createEngine(engineConfiguration, host);

      expect(engineModule.createEngine).toBeTypeOf('function');
      await engine.start();
      await engine.stop();
      expect(host.startHttp).toHaveBeenCalledOnce();
    } finally {
      vi.doUnmock('../../../src/env.js');
      vi.doUnmock('./support/fixture-contribution.js');
      vi.resetModules();
    }
  });

  it('starts only HTTP in the HTTP role and passes generic routes', async () => {
    const host = runtimeHost();
    const engine = createEngineWithRuntimeHost(
      defineEngineConfiguration(configuration()),
      host,
    );

    await engine.start();
    await engine.stop();

    expect(host.startHttp).toHaveBeenCalledOnce();
    const routes = vi.mocked(host.startHttp).mock.calls[0]?.[0] ?? [];
    expect(routes.map(({ method, path }) => ({ method, path }))).toEqual([
      { method: 'GET', path: '/health' },
      { method: 'POST', path: '/webhooks/{system}/{event}' },
    ]);
    expect(host.startWorkers).not.toHaveBeenCalled();
    expect(host.stop).toHaveBeenCalledOnce();
  });

  it.each([
    ['workers', false, true],
    ['all', true, true],
  ] as const)(
    'starts the selected components in the %s role',
    async (role, startsHttp, startsWorkers) => {
      const host = runtimeHost();
      const input = configuration();
      input.policy.role = role;
      const engine = createEngineWithRuntimeHost(
        defineEngineConfiguration(input),
        host,
      );

      await engine.start();
      await engine.stop();

      expect(host.startHttp).toHaveBeenCalledTimes(startsHttp ? 1 : 0);
      expect(host.startWorkers).toHaveBeenCalledTimes(
        startsWorkers ? 1 : 0,
      );
      if (startsWorkers) {
        expect(
          vi.mocked(host.startWorkers).mock.calls[0]?.[0],
        ).not.toHaveLength(0);
      }
    },
  );

  it.each(['startHttp', 'startWorkers'] as const)(
    'cleans up an atomic combined start when %s fails',
    async (failingComponent) => {
      const failure = new Error(`${failingComponent} failed`);
      const host = runtimeHost({
        startHttp: vi.fn(async () => {
          if (failingComponent === 'startHttp') throw failure;
        }),
        startWorkers: vi.fn(async () => {
          if (failingComponent === 'startWorkers') throw failure;
        }),
      });
      const input = configuration();
      input.policy.role = 'all';
      const engine = createEngineWithRuntimeHost(
        defineEngineConfiguration(input),
        host,
      );

      await expect(engine.start()).rejects.toThrow(failure);
      await engine.stop();

      expect(host.stop).toHaveBeenCalledOnce();
    },
  );

  it('cleans up when initialization rejects and keeps stop idempotent', async () => {
    const failure = new Error('bootstrap failed');
    const host = runtimeHost();
    const engine = createEngineWithRuntimeHost(
      defineEngineConfiguration({
        ...configuration(),
        appDatabase: {
          type: 'postgres',
          connectionString: 'postgres://user:pass@database.example/db',
        },
      }),
      host,
      {
        appDatabaseSessionFactory: async () => {
          throw failure;
        },
      },
    );

    await expect(engine.start()).rejects.toThrow('APP database initialization');
    await Promise.all([engine.stop(), engine.stop()]);

    expect(host.startHttp).not.toHaveBeenCalled();
    expect(host.startWorkers).not.toHaveBeenCalled();
    expect(host.stop).toHaveBeenCalledOnce();
  });

  it('does not start components after stop is requested during bootstrap', async () => {
    let finishBootstrap = (): void => {
      throw new Error('Bootstrap completion was not configured');
    };
    const bootstrap = new Promise<void>((resolve) => {
      finishBootstrap = resolve;
    });
    const host = runtimeHost();
    const input = configuration();
    input.appDatabase = {
      type: 'postgres',
      connectionString: 'postgres://user:pass@database.example/db',
    };
    const engine = createEngineWithRuntimeHost(
      defineEngineConfiguration(input),
      host,
      {
        appDatabaseSessionFactory: async () => {
          await bootstrap;
          throw new Error('expected');
        },
      },
    );

    const start = engine.start();
    const stop = engine.stop();
    finishBootstrap();
    await expect(start).rejects.toThrow('expected');
    await stop;

    expect(host.startHttp).not.toHaveBeenCalled();
    expect(host.startWorkers).not.toHaveBeenCalled();
    expect(host.stop).toHaveBeenCalledOnce();
  });

  it('closes resources once across concurrent and repeated stop calls', async () => {
    const host = runtimeHost();
    const engine = createEngineWithRuntimeHost(
      defineEngineConfiguration(configuration()),
      host,
    );

    await engine.start();
    await Promise.all([engine.stop(), engine.stop(), engine.stop()]);
    await engine.stop();

    expect(host.stop).toHaveBeenCalledOnce();
  });
});

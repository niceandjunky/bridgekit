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
      const configuration = engineModule.defineEngineConfiguration({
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
      });
      const engine = engineModule.createEngine(configuration, {
        host: '127.0.0.1',
        port: 0,
      });

      expect(engineModule.createEngine).toBeTypeOf('function');
      await engine.start();
      await engine.stop();
    } finally {
      vi.doUnmock('../../../src/env.js');
      vi.doUnmock('./support/fixture-contribution.js');
      vi.resetModules();
    }
  });

  it('starts only the HTTP component in the HTTP role', async () => {
    const lifecycle: EngineRuntimeHost = {
      initialize: vi.fn(),
      startHttp: vi.fn(),
      startWorkers: vi.fn(),
      close: vi.fn(),
    };
    const engine = createEngineWithRuntimeHost(
      defineEngineConfiguration(configuration()),
      lifecycle,
    );

    await engine.start();
    await engine.stop();

    expect(lifecycle.initialize).toHaveBeenCalledOnce();
    expect(lifecycle.startHttp).toHaveBeenCalledOnce();
    expect(lifecycle.startWorkers).not.toHaveBeenCalled();
    expect(lifecycle.close).toHaveBeenCalledOnce();
  });

  it.each([
    ['workers', false, true],
    ['all', true, true],
  ] as const)(
    'starts the selected components in the %s role',
    async (role, startsHttp, startsWorkers) => {
      const lifecycle: EngineRuntimeHost = {
        initialize: vi.fn(),
        startHttp: vi.fn(),
        startWorkers: vi.fn(),
        close: vi.fn(),
      };
      const input = configuration();
      input.policy.role = role;
      const engine = createEngineWithRuntimeHost(
        defineEngineConfiguration(input),
        lifecycle,
      );

      await engine.start();
      await engine.stop();

      expect(lifecycle.initialize).toHaveBeenCalledOnce();
      expect(lifecycle.startHttp).toHaveBeenCalledTimes(
        startsHttp ? 1 : 0,
      );
      expect(lifecycle.startWorkers).toHaveBeenCalledTimes(
        startsWorkers ? 1 : 0,
      );
    },
  );

  it.each(['startHttp', 'startWorkers'] as const)(
    'cleans up an atomic combined start when %s fails',
    async (failingComponent) => {
      const failure = new Error(`${failingComponent} failed`);
      const lifecycle: EngineRuntimeHost = {
        initialize: vi.fn(),
        startHttp: vi.fn(async () => {
          if (failingComponent === 'startHttp') throw failure;
        }),
        startWorkers: vi.fn(async () => {
          if (failingComponent === 'startWorkers') throw failure;
        }),
        close: vi.fn(),
      };
      const input = configuration();
      input.policy.role = 'all';
      const engine = createEngineWithRuntimeHost(
        defineEngineConfiguration(input),
        lifecycle,
      );

      await expect(engine.start()).rejects.toThrow(failure);
      await engine.stop();

      expect(lifecycle.close).toHaveBeenCalledOnce();
    },
  );

  it('cleans up when initialization rejects and keeps stop idempotent', async () => {
    const failure = new Error('initialization failed');
    const lifecycle: EngineRuntimeHost = {
      initialize: vi.fn().mockRejectedValue(failure),
      startHttp: vi.fn(),
      startWorkers: vi.fn(),
      close: vi.fn(),
    };
    const engine = createEngineWithRuntimeHost(
      defineEngineConfiguration(configuration()),
      lifecycle,
    );

    await expect(engine.start()).rejects.toThrow(failure);
    await Promise.all([engine.stop(), engine.stop()]);

    expect(lifecycle.startHttp).not.toHaveBeenCalled();
    expect(lifecycle.startWorkers).not.toHaveBeenCalled();
    expect(lifecycle.close).toHaveBeenCalledOnce();
  });

  it('does not start components after stop is requested during initialization', async () => {
    let finishInitialization = (): void => {
      throw new Error('Initialization completion was not configured');
    };
    const initialization = new Promise<void>((resolve) => {
      finishInitialization = resolve;
    });
    const lifecycle: EngineRuntimeHost = {
      initialize: vi.fn(() => initialization),
      startHttp: vi.fn(),
      startWorkers: vi.fn(),
      close: vi.fn(),
    };
    const engine = createEngineWithRuntimeHost(
      defineEngineConfiguration(configuration()),
      lifecycle,
    );

    const start = engine.start();
    await vi.waitFor(() => expect(lifecycle.initialize).toHaveBeenCalledOnce());
    const stop = engine.stop();
    finishInitialization();
    await Promise.all([start, stop, engine.stop()]);

    expect(lifecycle.startHttp).not.toHaveBeenCalled();
    expect(lifecycle.startWorkers).not.toHaveBeenCalled();
    expect(lifecycle.close).toHaveBeenCalledOnce();
  });

  it('closes resources once across concurrent and repeated stop calls', async () => {
    const lifecycle: EngineRuntimeHost = {
      initialize: vi.fn(),
      startHttp: vi.fn(),
      startWorkers: vi.fn(),
      close: vi.fn(),
    };
    const engine = createEngineWithRuntimeHost(
      defineEngineConfiguration(configuration()),
      lifecycle,
    );

    await engine.start();
    await Promise.all([engine.stop(), engine.stop(), engine.stop()]);
    await engine.stop();

    expect(lifecycle.close).toHaveBeenCalledOnce();
  });
});

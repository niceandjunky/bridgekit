// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import {
  defineEngineConfiguration,
  type EngineConfigurationInput,
} from '../src/engine-configuration.js';
import {
  Engine,
  type EngineRuntimeHost,
} from '../src/engine-runtime.js';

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
  it('loads the public Engine lifecycle without compatibility modules', async () => {
    vi.resetModules();
    vi.doMock('../../../src/env.js', () => {
      throw new Error('compatibility environment was loaded');
    });
    vi.doMock('../../../../apps/hr-learning/src/systems/contribution.js', () => {
      throw new Error('compatibility contribution was loaded');
    });
    vi.doMock('../../../../apps/hr-learning/src/systems/bootstrap.js', () => {
      throw new Error('compatibility bootstrap was loaded');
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
      vi.doUnmock('../../../../apps/hr-learning/src/systems/contribution.js');
      vi.doUnmock('../../../../apps/hr-learning/src/systems/bootstrap.js');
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
    const engine = new Engine(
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
      const engine = new Engine(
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
      const engine = new Engine(
        defineEngineConfiguration(input),
        lifecycle,
      );

      await expect(engine.start()).rejects.toThrow(failure);
      await engine.stop();

      expect(lifecycle.close).toHaveBeenCalledOnce();
    },
  );

  it('closes resources once across concurrent and repeated stop calls', async () => {
    const lifecycle: EngineRuntimeHost = {
      initialize: vi.fn(),
      startHttp: vi.fn(),
      startWorkers: vi.fn(),
      close: vi.fn(),
    };
    const engine = new Engine(
      defineEngineConfiguration(configuration()),
      lifecycle,
    );

    await engine.start();
    await Promise.all([engine.stop(), engine.stop(), engine.stop()]);
    await engine.stop();

    expect(lifecycle.close).toHaveBeenCalledOnce();
  });
});

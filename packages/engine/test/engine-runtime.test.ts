// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  createAsyncAppPersistence,
  createAsyncEntityPersistenceContribution,
  createEngine,
  defineEngineConfiguration,
  runAsyncEntityPersistenceMigrations,
} from '@niceandjunky/bridgekit-engine';

describe('Engine package lifecycle', () => {
  it('exports the approved asynchronous persistence seam from the package root', () => {
    expect(createAsyncAppPersistence).toBeTypeOf('function');
    expect(createAsyncEntityPersistenceContribution).toBeTypeOf('function');
    expect(runAsyncEntityPersistenceMigrations).toBeTypeOf('function');
  });

  it('constructs, starts, and stops an HTTP runtime from the package root', async () => {
    const engine = createEngine(defineEngineConfiguration({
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
    }), {
      host: '127.0.0.1',
      port: 0,
    });

    expect(engine).not.toHaveProperty('fastify');
    expect(engine).not.toHaveProperty('scheduler');

    await engine.start();
    await engine.stop();
  });
});

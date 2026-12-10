// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import {
  createAsyncEntityPersistenceContribution,
  createEngine,
  defineEngineConfiguration,
  runAsyncEntityPersistenceMigrations,
  type AsyncAppPersistenceSession,
} from '@niceandjunky/bridgekit-engine';

describe('Engine package lifecycle', () => {
  it('exports the approved asynchronous persistence seam from the package root', () => {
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

  it('constructs, starts, and stops a PostgreSQL HTTP runtime', async () => {
    const execute = vi.fn<AsyncAppPersistenceSession['execute']>(
      async (sql) => ({
        rows: String(sql).includes('information_schema.tables')
          ? postgresTables().map((table_name) => ({ table_name }))
          : [],
        affectedRows: 0,
      }),
    );
    const session: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute,
      transaction: async (operation) => operation(session),
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: vi.fn().mockResolvedValue(undefined),
    };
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
        type: 'postgresql',
        connectionString:
          'postgres://bridgekit:secret@database.example.test/bridgekit',
      },
      systemConnections: {},
      integration: {},
    }), {
      host: '127.0.0.1',
      port: 0,
      appDatabaseSession: session,
    });

    await engine.start();
    await engine.stop();

    expect(session.close).toHaveBeenCalledOnce();
    expect(engine.configuration.appDatabase.type).toBe('postgres');
  });
});

function postgresTables(): readonly string[] {
  return [
    '_schema_version',
    'triggers',
    'actions',
    'results',
    'action_delivery_attempts',
    'dedup_cache',
    'systems',
    'entities',
    'mappings',
    'polling_runs',
    'reconciliation_runs',
    'sync_logs',
    'sync_schedules',
    'sync_runs',
    'sync_bootstrap_runs',
    'sync_bootstrap_outcomes',
    'sync_bootstrap_review_cases',
    'desire_observations',
  ];
}

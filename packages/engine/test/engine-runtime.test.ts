// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import {
  createAsyncEntityPersistenceContribution,
  createEngine,
  defineEngineConfiguration,
  FastifyBreeRuntimeHost,
  runAsyncEntityPersistenceMigrations,
  type AsyncAppPersistenceSession,
} from '@niceandjunky/bridgekit-engine';
import {
  mysqlSessionRows,
  postgresSessionRows,
} from './support/postgres-schema-fixture.js';

describe('Engine package lifecycle', () => {
  it('exports the approved asynchronous persistence seam from the package root', () => {
    expect(createAsyncEntityPersistenceContribution).toBeTypeOf('function');
    expect(runAsyncEntityPersistenceMigrations).toBeTypeOf('function');
  });
  it('constructs, starts, and stops an HTTP runtime from the package root', async () => {
    const runtimeHost = new FastifyBreeRuntimeHost({
      host: '127.0.0.1',
      port: 0,
    });
    const engine = createEngine(
      defineEngineConfiguration({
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
      }),
      runtimeHost,
    );

    expect(engine).not.toHaveProperty('fastify');
    expect(engine).not.toHaveProperty('scheduler');

    await engine.start();
    await engine.stop();
  });

  it('constructs, starts, and stops a PostgreSQL HTTP runtime', async () => {
    const execute = vi.fn<AsyncAppPersistenceSession['execute']>(
      async (sql) => ({
        rows: postgresSessionRows(sql),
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
    const runtimeHost = new FastifyBreeRuntimeHost({
      host: '127.0.0.1',
      port: 0,
    });
    const engine = createEngine(
      defineEngineConfiguration({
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
      }),
      runtimeHost,
      { appDatabaseSession: session },
    );

    await engine.start();
    await engine.stop();

    expect(session.close).toHaveBeenCalledOnce();
    expect(engine.configuration.appDatabase.type).toBe('postgres');
  });

  it.each(['mysql', 'mariadb'] as const)(
    'constructs, starts, and stops a %s HTTP runtime',
    async (type) => {
      const execute = vi.fn<AsyncAppPersistenceSession['execute']>(
        async (sql) => ({
          rows: mysqlSessionRows(sql),
          affectedRows: 0,
        }),
      );
      const session: AsyncAppPersistenceSession = {
        dialect: type,
        execute,
        transaction: async (operation) => operation(session),
        health: async () => ({ dialect: type, healthy: true }),
        close: vi.fn().mockResolvedValue(undefined),
      };
      const runtimeHost = new FastifyBreeRuntimeHost({
        host: '127.0.0.1',
        port: 0,
      });
      const engine = createEngine(
        defineEngineConfiguration({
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
            type,
            connectionString:
              `${type}://bridgekit:secret@database.example.test/bridgekit`,
          },
          systemConnections: {},
          integration: {},
        }),
        runtimeHost,
        { appDatabaseSession: session },
      );

      await engine.start();
      await engine.stop();

      expect(session.close).toHaveBeenCalledOnce();
      expect(engine.configuration.appDatabase.type).toBe(type);
    },
  );
});

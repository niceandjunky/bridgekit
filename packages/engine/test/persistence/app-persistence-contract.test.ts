// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import {
  createDatabaseAdapter,
} from '@niceandjunky/bridgekit-baseline';
import {
  openAsyncAppPersistence,
  openSyncPersistence,
  type AsyncAppPersistenceSession,
} from '../../src/persistence/database.js';
import {
  createAsyncEntityPersistenceContribution,
} from '../../src/contracts/entity-persistence.js';
import {
  postgresSessionRows as postgresRows,
} from '../support/postgres-schema-fixture.js';

describe('PostgreSQL APP persistence contract', () => {
  it('opens and migrates a fresh authoritative database', async () => {
    const execute = vi.fn<
      AsyncAppPersistenceSession['execute']
    >(async (sql) => ({
      rows: postgresRows(sql),
      affectedRows: 0,
    }));
    const session: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute,
      transaction: async (operation) => operation(session),
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const persistence = await openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session,
    });
    await expect(persistence.checkHealth()).resolves.toEqual({
      dialect: 'postgres',
      healthy: true,
    });
    const statements = execute.mock.calls.map(([sql]) => String(sql));
    expect(statements.join('\n')).toContain('pg_advisory_xact_lock');
    expect(statements.some((sql) =>
      /CREATE TABLE IF NOT EXISTS _schema_version/u.test(sql),
    )).toBe(true);
    expect(statements.some((sql) =>
      /INSERT INTO _schema_version/u.test(sql),
    )).toBe(true);
    await persistence.close();
  });

  it('persists independent TAR delivery state atomically', async () => {
    const execute = vi.fn<
      AsyncAppPersistenceSession['execute']
    >(async (sql) => {
      if (String(sql).includes('information_schema.tables')) {
        return {
          rows: postgresRows(sql),
          affectedRows: 0,
        };
      }
      const rows = postgresRows(sql);
      if (rows.length > 0) return { rows, affectedRows: 0 };
      if (String(sql).includes('RETURNING id')) {
        return { rows: [{ id: 'action-1' }], affectedRows: 1 };
      }
      return { rows: [], affectedRows: 1 };
    });
    const session: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute,
      transaction: async (operation) => operation(session),
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const persistence = await openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session,
    });

    await expect(persistence.tar.logAction(
      'trigger-1',
      0,
      'destination',
      { employee: 1 },
      'fixture.operation',
    )).resolves.toBe('action-1');
    await expect(persistence.tar.claimAction(
      'action-1',
      '2026-01-01T00:00:00.000Z',
    )).resolves.toBe(true);
    await persistence.tar.recordDeliveryAttempt({
      actionId: 'action-1',
      transactionId: 'trigger-1',
      actionIndex: 0,
      attemptNumber: 1,
      phase: 'DELIVERY',
      status: 'RETRY_PENDING',
      ambiguous: false,
      httpStatus: 503,
      responsePayload: { retry: true },
      message: 'retry',
      nextActionStatus: 'PENDING',
    });

    const statements = execute.mock.calls.map(([sql]) => String(sql));
    expect(statements.some((sql) =>
      sql.includes('INSERT INTO action_delivery_attempts'),
    )).toBe(true);
    expect(statements.some((sql) =>
      sql.includes('jsonb_array_elements_text'),
    )).toBe(true);
    expect(statements.some((sql) => sql.includes('?'))).toBe(false);
    await persistence.close();
  });

  it('records Client migration history through the same transaction seam', async () => {
    const execute = vi.fn<
      AsyncAppPersistenceSession['execute']
    >(async (sql) => ({
      rows: postgresRows(sql),
      affectedRows: 0,
    }));
    const session: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute,
      transaction: async (operation) => operation(session),
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const entityPersistence = createAsyncEntityPersistenceContribution({
      migrations: [{
        name: 'fixture-client-schema',
        version: 1,
        apply: (database) => database.execute(`
          CREATE TABLE client_records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            projection JSON
          )
        `),
      }],
    });

    const persistence = await openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session,
      entityPersistence,
    });

    const statements = execute.mock.calls.map(([sql]) => String(sql));
    const advisoryLockIndex = statements.findIndex((sql) =>
      sql.includes('pg_advisory_xact_lock'),
    );
    const clientMigrationIndex = statements.findIndex((sql) =>
      sql.includes('CREATE TABLE client_records'),
    );
    expect(advisoryLockIndex).toBeGreaterThanOrEqual(0);
    expect(clientMigrationIndex).toBeGreaterThan(advisoryLockIndex);
    expect(statements.some((sql) =>
      sql.includes('BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY'),
    )).toBe(true);
    expect(statements.some((sql) =>
      sql.includes('INSERT INTO _entity_schema_version (name, version)'),
    )).toBe(true);
    await persistence.close();
  });

  it('opens read-only inspection without migrations and rejects mutation', async () => {
    const execute = vi.fn<
      AsyncAppPersistenceSession['execute']
    >(async (sql) => ({
      rows: String(sql).includes('SELECT * FROM sync_schedules')
        ? [{
            process_name: 'fixture',
            source_system: 'source',
            event_type: 'event',
            bootstrap_policy: 'none',
            recurrence: '{"type":"interval","seconds":60}',
            time_zone: 'UTC',
            enabled: 1,
            next_due_at: '2026-01-01T00:01:00.000Z',
            last_occurrence_at: null,
            active_run_id: null,
            revision: 0,
          }]
        : [],
      affectedRows: 0,
    }));
    const session: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute,
      transaction: async (operation) => operation(session),
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const inspection = await openSyncPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      readonly: true,
      session,
    });

    await expect(Promise.resolve(inspection.enableSyncSchedule({
      processName: 'fixture',
      expectedRevision: 'expected',
    }))).rejects.toThrow(
      'Read-only APP Database inspection cannot mutate state',
    );
    const statements = execute.mock.calls.map(([sql]) => String(sql));
    expect(statements.some((sql) =>
      sql.includes('CREATE TABLE') || sql.includes('pg_advisory_xact_lock'),
    )).toBe(false);
    await inspection.close();
  });

  it('rejects a stale fenced Sync lease operation', async () => {
    const execute = vi.fn<
      AsyncAppPersistenceSession['execute']
    >(async (sql) => {
      const statement = String(sql);
      const migrationRows = postgresRows(sql);
      if (migrationRows.length > 0) {
        return { rows: migrationRows, affectedRows: 0 };
      }
      if (statement.includes(
        'SELECT phase, lease_owner, lease_expires_at',
      )) {
        return {
          rows: [{
            phase: 'POLLING',
            lease_owner: 'worker-new',
            lease_expires_at: '2026-01-01T00:00:00.000Z',
          }],
          affectedRows: 0,
        };
      }
      return { rows: [], affectedRows: 1 };
    });
    const session: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute,
      transaction: async (operation) => operation(session),
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const persistence = await openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session,
    });

    await expect(persistence.sync.advanceSyncProcess({
      syncRunId: 'sync-run-1',
      leaseOwner: 'worker-old',
      leaseFenceAt: '2026-01-01T00:00:01.000Z',
      phase: 'RECONCILING',
      pollingRunId: 'poll-1',
    })).rejects.toMatchObject({ code: 'LEASE_LOST' });
    await persistence.close();
  });

  it('rolls back Engine and Client migrations when a Client step fails', async () => {
    let committed = false;
    let rolledBack = false;
    const execute = vi.fn<
      AsyncAppPersistenceSession['execute']
    >(async (sql) => ({
      rows: postgresRows(sql),
      affectedRows: 0,
    }));
    const session: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute,
      transaction: async (operation) => {
        try {
          const result = await operation(session);
          committed = true;
          return result;
        } catch (error) {
          rolledBack = true;
          throw error;
        }
      },
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: vi.fn().mockResolvedValue(undefined),
    };

    await expect(openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session,
      entityPersistence: createAsyncEntityPersistenceContribution({
        migrations: [{
          name: 'failing-client-migration',
          apply: async () => {
            throw new Error('fixture Client migration failure');
          },
        }],
      }),
    })).rejects.toThrow('fixture Client migration failure');

    expect(committed).toBe(false);
    expect(rolledBack).toBe(true);
    expect(session.close).toHaveBeenCalledOnce();
  });

  it('runs the complete contract on fresh PostgreSQL 16', async () => {
    const port = await unusedPort();
    const databaseDir = path.join(
      process.cwd(),
      '.test-data',
      `postgres-app-contract-${process.pid}-${port}`,
    );
    const server = new EmbeddedPostgres({
      databaseDir,
      port,
      user: 'postgres',
      password: 'postgres-test',
      persistent: false,
      autoRehydrateSymlinks: true,
      onLog: () => undefined,
      onError: () => undefined,
    });
    const connection = {
      type: 'postgres' as const,
      connectionString:
        `postgres://postgres:postgres-test@127.0.0.1:${port}/postgres`,
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 5,
        acquisitionTimeoutMs: 5000,
        idleTimeoutMs: 1000,
      },
    };
    const entityPersistence = createAsyncEntityPersistenceContribution({
      migrations: [{
        name: 'postgres-client-records',
        version: 1,
        apply: (database) => database.execute(`
          CREATE TABLE client_records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            projection JSON NOT NULL
          )
        `),
        validate: async (database) => {
          const columns = await database.execute<{ name: string }>(
            'PRAGMA table_info(client_records)',
          );
          expect(columns.rows.map(({ name }) => name)).toEqual([
            'id',
            'projection',
          ]);
        },
      }],
    });

    try {
      await server.initialise();
      await server.start();
      const [first, second] = await Promise.all([
        openAsyncAppPersistence({
          driver: 'postgres',
          connection: connection.connectionString,
          databaseConfiguration: connection,
          entityPersistence,
          sessionFactory: createDatabaseAdapter,
        }),
        openAsyncAppPersistence({
          driver: 'postgres',
          connection: connection.connectionString,
          databaseConfiguration: connection,
          entityPersistence,
          sessionFactory: createDatabaseAdapter,
        }),
      ]);
      try {
        await first.transaction(async (transaction) => {
          await transaction.tar.logTrigger(
            'postgres-trigger',
            'fixture-source',
            'created',
            'postgres-source-1',
            { live: true },
          );
          await transaction.tar.logAction(
            'postgres-trigger',
            0,
            'fixture-destination',
            { live: true },
            'fixture.create',
          );
          await transaction.tar.logAction(
            'postgres-trigger',
            1,
            'fixture-destination',
            { live: false },
            'fixture.update',
          );
        });
        const version = await first.execute<{ server_version: string }>(
          'SHOW server_version',
        );
        expect(version.rows[0]?.server_version).toMatch(/^16\./u);
        expect((await first.execute(
          'SELECT COUNT(*)::integer AS count FROM actions ' +
            "WHERE transaction_id = 'postgres-trigger'",
        )).rows[0]).toEqual({ count: 2 });
        const history = await second.execute<{
          name: string;
          version: number;
        }>(
          'SELECT name, version FROM _entity_schema_version',
        );
        expect(history.rows).toEqual([{
          name: 'postgres-client-records',
          version: 1,
        }]);

        await expect(first.transaction(async (transaction) => {
          await transaction.execute(
            'INSERT INTO client_records (projection) VALUES (?)',
            [{ rolledBack: true }],
          );
          throw new Error('rollback fixture');
        })).rejects.toThrow('rollback fixture');
        expect((await first.execute(
          'SELECT COUNT(*)::integer AS count FROM client_records',
        )).rows[0]).toEqual({ count: 0 });
      } finally {
        await first.close();
        await second.close();
      }
    } finally {
      await server.stop().catch(() => undefined);
      fs.rmSync(databaseDir, { recursive: true, force: true });
    }
  }, 60_000);
});

function unusedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();
        reject(new Error('Unable to reserve a PostgreSQL test port'));
        return;
      }
      server.close((error) => {
        if (error) reject(error);
        else resolve(address.port);
      });
    });
  });
}

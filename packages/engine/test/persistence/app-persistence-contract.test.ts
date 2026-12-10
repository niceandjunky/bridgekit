// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import {
  openAsyncAppPersistence,
  openSyncPersistence,
  type AsyncAppPersistenceSession,
} from '../../src/persistence/database.js';
import {
  createAsyncEntityPersistenceContribution,
} from '../../src/contracts/entity-persistence.js';

describe('PostgreSQL APP persistence contract', () => {
  it('opens and migrates a fresh authoritative database', async () => {
    const execute = vi.fn<
      AsyncAppPersistenceSession['execute']
    >(async (sql) => ({
      rows: String(sql).includes('information_schema.tables')
        ? [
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
          ].map((table_name) => ({ table_name }))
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
          rows: [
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
          ].map((table_name) => ({ table_name })),
          affectedRows: 0,
        };
      }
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
      rows: String(sql).includes('information_schema.tables')
        ? postgresTables().map((table_name) => ({ table_name }))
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

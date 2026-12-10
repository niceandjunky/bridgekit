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

function postgresRows(sql: unknown): Array<Record<string, unknown>> {
  const statement = String(sql);
  if (statement.includes('information_schema.tables')) {
    return postgresTables().map((table_name) => ({ table_name }));
  }
  if (statement.includes('information_schema.columns')) {
    const columns = {
      triggers: [
        'id', 'source_system', 'event_type', 'source_id', 'raw_payload',
        'status', 'processing_started_at', 'processing_attempts',
        'processing_error',
      ],
      actions: [
        'id', 'transaction_id', 'action_index', 'target_system',
        'transformed_payload', 'status', 'delivery_attempts',
        'delivery_started_at', 'delivery_phase', 'dependency_action_indexes',
      ],
      results: [
        'id', 'transaction_id', 'action_index', 'http_status',
        'response_payload', 'status',
      ],
      mappings: [
        'id', 'entity_id', 'system_id', 'internal_id', 'external_id',
        'state', 'archived_at',
      ],
      sync_runs: [
        'id', 'process_name', 'phase', 'attempts', 'lease_owner',
        'lease_expires_at', 'completed_at',
      ],
    };
    return [
      { name: 'version' },
      ...Object.entries(columns).flatMap(([table_name, names]) =>
        names.map((column_name) => ({ table_name, column_name })),
      ),
    ];
  }
  if (statement.includes('FROM pg_indexes')) {
    return [
      'idx_actions_status',
      'idx_action_delivery_attempts_action',
      'idx_mappings_one_mapped_external_record',
      'idx_mappings_one_mapped_per_canonical',
      'idx_polling_runs_snapshot_identity',
      'idx_sync_runs_active',
      'idx_sync_bootstrap_waiting_start',
    ].map((indexname) => ({ indexname }));
  }
  if (statement.includes('information_schema.referential_constraints')) {
    return [
      ['actions', 'transaction_id', 'triggers'],
      ['action_delivery_attempts', 'action_id', 'actions'],
      ['mappings', 'entity_id', 'entities'],
      ['mappings', 'system_id', 'systems'],
      ['sync_runs', 'process_name', 'sync_schedules'],
      ['sync_runs', 'trigger_id', 'triggers'],
    ].map(([table_name, column_name, foreign_table_name]) => ({
      table_name,
      column_name,
      foreign_table_name,
    }));
  }
  if (statement.includes('SELECT version FROM _schema_version')) {
    return [
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
      15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
    ].map((version) => ({ version }));
  }
  return [];
}

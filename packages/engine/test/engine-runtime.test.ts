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

function postgresSessionRows(sql: unknown): Array<Record<string, unknown>> {
  const statement = String(sql);
  if (statement.includes('information_schema.tables')) {
    return postgresTables().map((table_name) => ({ table_name }));
  }
  if (statement.includes('information_schema.columns')) {
    const columns: Readonly<Record<string, readonly string[]>> = {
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

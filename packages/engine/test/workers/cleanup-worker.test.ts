// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { initializeDatabase, type DatabaseConnection } from '../../src/persistence/database.js';
import { runCleanupWorker } from '../../src/workers/cleanup-worker.js';

describe('cleanup worker', () => {
  const dbPaths = new Set<string>();

  afterEach(() => {
    for (const dbPath of dbPaths) {
      fs.rmSync(dbPath, { force: true });
      fs.rmSync(`${dbPath}-wal`, { force: true });
      fs.rmSync(`${dbPath}-shm`, { force: true });
    }
    dbPaths.clear();
  });

  function createDatabase(): {
    dbPath: string;
    database: DatabaseConnection;
  } {
    const dbPath = path.join(
      process.cwd(),
      `.test-data/cleanup-worker-${randomUUID()}.db`,
    );
    dbPaths.add(dbPath);
    return { dbPath, database: initializeDatabase(dbPath) };
  }

  it('deletes expired Trigger, Action, and Result records together', async () => {
    const { dbPath, database } = createDatabase();
    database.exec(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, created_at
      ) VALUES
        ('expired', 'hr', 'employee-updated', 'expired-source', '{}',
         datetime('now', '-40 days')),
        ('retained', 'hr', 'employee-updated', 'retained-source', '{}',
         datetime('now', '-1 day'));
      INSERT INTO actions (
        id, transaction_id, action_index, target_system, transformed_payload,
        status
      ) VALUES
        ('expired-action', 'expired', 0, 'learning', '{}', 'SUCCESS'),
        ('retained-action', 'retained', 0, 'learning', '{}', 'SUCCESS');
      INSERT INTO results (
        id, transaction_id, action_index, status
      ) VALUES
        ('expired-result', 'expired', 0, 'SUCCESS'),
        ('retained-result', 'retained', 0, 'SUCCESS');
      INSERT INTO action_delivery_attempts (
        id, action_id, attempt_number, phase, status
      ) VALUES
        ('expired-attempt', 'expired-action', 1, 'DELIVERY', 'SUCCESS'),
        ('retained-attempt', 'retained-action', 1, 'DELIVERY', 'SUCCESS');
    `);
    database.close();

    await runCleanupWorker({
      dbPath,
      retentionDays: 30,
    });

    const cleaned = initializeDatabase(dbPath);
    expect(cleaned.prepare(
      'SELECT id FROM triggers ORDER BY id',
    ).all()).toEqual([{ id: 'retained' }]);
    expect(cleaned.prepare(
      'SELECT id FROM actions ORDER BY id',
    ).all()).toEqual([{ id: 'retained-action' }]);
    expect(cleaned.prepare(
      'SELECT id FROM results ORDER BY id',
    ).all()).toEqual([{ id: 'retained-result' }]);
    expect(cleaned.prepare(
      'SELECT id FROM action_delivery_attempts ORDER BY id',
    ).all()).toEqual([{ id: 'retained-attempt' }]);
    cleaned.close();
  });

  it('keeps all records when none are expired', async () => {
    const { dbPath, database } = createDatabase();
    database.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, created_at
      ) VALUES (?, 'hr', 'employee-created', 'source', '{}', CURRENT_TIMESTAMP)
    `).run('recent-trigger');
    database.close();

    await expect(runCleanupWorker({
      dbPath,
      retentionDays: 30,
    })).resolves.toBeUndefined();

    const cleaned = initializeDatabase(dbPath);
    expect(cleaned.prepare(
      'SELECT id FROM triggers',
    ).all()).toEqual([{ id: 'recent-trigger' }]);
    cleaned.close();
  });

  it('applies Sync Log retention independently from TAR retention', async () => {
    const { dbPath, database } = createDatabase();
    database.exec(`
      INSERT INTO systems (id, name, type)
      VALUES
        ('system-hr', 'HR', 'api'),
        ('system-learning', 'Learning', 'api');
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('entity-employee', 'Employee', '{}');
      INSERT INTO sync_schedules (
        process_name, source_system, event_type, recurrence, time_zone,
        next_due_at
      ) VALUES (
        'hr-employees-learning', 'hr', 'sync-schedule', '{}', 'UTC',
        datetime('now', '+1 day')
      );
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, created_at
      ) VALUES (
        'terminal-trigger', 'hr', 'sync-schedule', 'terminal-run', '{}',
        datetime('now', '-40 days')
      );
      INSERT INTO sync_runs (
        id, process_name, scheduled_occurrence_at, trigger_id,
        completed_at
      ) VALUES (
        'terminal-run', 'hr-employees-learning',
        datetime('now', '-10 days'), 'terminal-trigger',
        datetime('now', '-10 days')
      );
      INSERT INTO polling_runs (
        id, system_id, entity_id, sync_run_id, started_at, completed_at,
        record_count, status
      ) VALUES (
        'expired-snapshot', 'system-hr', 'entity-employee', 'terminal-run',
        datetime('now', '-10 days'), datetime('now', '-10 days'),
        1, 'SUCCESS'
      ), (
        'latest-snapshot', 'system-hr', 'entity-employee', NULL,
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 1, 'SUCCESS'
      );
      INSERT INTO sync_logs (
        id, system_id, entity_id, external_id, identity_projection,
        transfer_projection, source_representation, sync_run_id,
        polling_run_id, created_at
      ) VALUES (
        'expired-log', 'system-hr', 'entity-employee', 'employee-1',
        '{}', '{}', '{}', 'sync-run-1', 'expired-snapshot',
        datetime('now', '-10 days')
      );
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, created_at
      ) VALUES (
        'recent-trigger', 'hr', 'employee-updated', 'recent-source',
        '{}', datetime('now', '-1 day')
      );
    `);
    database.close();

    await runCleanupWorker({
      dbPath,
      retentionDays: 30,
      syncRetentionDays: 7,
    });

    const cleaned = initializeDatabase(dbPath);
    expect(cleaned.prepare(
      'SELECT id FROM sync_logs',
    ).all()).toEqual([]);
    expect(cleaned.prepare(
      'SELECT id FROM polling_runs',
    ).all()).toEqual([{ id: 'latest-snapshot' }]);
    expect(cleaned.prepare(
      'SELECT id FROM sync_runs',
    ).all()).toEqual([]);
    expect(cleaned.prepare(
      'SELECT id FROM triggers ORDER BY id',
    ).all()).toEqual([{ id: 'recent-trigger' }]);
    cleaned.close();
  });

  it('retains old snapshots referenced by pending work or review', async () => {
    const { dbPath, database } = createDatabase();
    database.exec(`
      INSERT INTO systems (id, name, type)
      VALUES
        ('system-hr', 'HR', 'api'),
        ('system-learning', 'Learning', 'api');
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('entity-employee', 'Employee', '{}');
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, created_at
      ) VALUES (
        'pending-trigger', 'hr', 'sync-schedule', 'pending', '{}',
        datetime('now', '-40 days')
      );
      INSERT INTO sync_schedules (
        process_name, source_system, event_type, recurrence, time_zone,
        next_due_at
      ) VALUES (
        'hr-employees-learning', 'hr', 'sync-schedule', '{}', 'UTC',
        datetime('now', '+1 day')
      );
      INSERT INTO sync_runs (
        id, process_name, scheduled_occurrence_at, trigger_id
      ) VALUES (
        'pending-run', 'hr-employees-learning',
        datetime('now', '-10 days'), 'pending-trigger'
      );
      INSERT INTO polling_runs (
        id, system_id, entity_id, sync_run_id, started_at, completed_at,
        record_count, status
      ) VALUES
        (
          'pending-snapshot', 'system-hr', 'entity-employee', 'pending-run',
          datetime('now', '-10 days'), datetime('now', '-10 days'),
          1, 'SUCCESS'
        ),
        (
          'review-snapshot', 'system-hr', 'entity-employee', NULL,
          datetime('now', '-9 days'), datetime('now', '-9 days'),
          1, 'SUCCESS'
        ),
        (
          'latest-snapshot', 'system-hr', 'entity-employee', NULL,
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 1, 'SUCCESS'
        ),
        (
          'desired-snapshot', 'system-hr', 'entity-employee', NULL,
          datetime('now', '-8 days'), datetime('now', '-8 days'),
          1, 'SUCCESS'
        ),
        (
          'activation-snapshot', 'system-hr', 'entity-employee', NULL,
          datetime('now', '-7 days'), datetime('now', '-7 days'),
          1, 'SUCCESS'
        ),
        (
          'successful-snapshot', 'system-learning', 'entity-employee', NULL,
          datetime('now', '-8 days'), datetime('now', '-8 days'),
          1, 'SUCCESS'
        ),
        (
          'latest-learning-snapshot', 'system-learning', 'entity-employee',
          NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 1, 'SUCCESS'
        );
      INSERT INTO sync_logs (
        id, system_id, entity_id, external_id, identity_projection,
        transfer_projection, source_representation, sync_run_id,
        polling_run_id, reconciliation_state, created_at
      ) VALUES
        (
          'pending-log', 'system-hr', 'entity-employee', 'employee-1',
          '{}', '{}', '{}', 'pending-run', 'pending-snapshot', 'MAPPED',
          datetime('now', '-10 days')
        ),
        (
          'review-log', 'system-hr', 'entity-employee', 'employee-2',
          '{}', '{}', '{}', 'review-run', 'review-snapshot',
          'PENDING_MANUAL_REVIEW', datetime('now', '-9 days')
        );
      INSERT INTO actions (
        id, transaction_id, action_index, target_system, transformed_payload
      ) VALUES (
        'pending-action', 'pending-trigger', 0, 'learning', '{}'
      );
      CREATE TABLE desired_projections (
        entity_id TEXT NOT NULL,
        internal_id TEXT NOT NULL,
        source_system_id TEXT NOT NULL,
        source_external_id TEXT NOT NULL,
        target_system_id TEXT NOT NULL,
        projection JSON NOT NULL,
        source_present INTEGER NOT NULL,
        polling_run_id TEXT NOT NULL
      );
      INSERT INTO desired_projections (
        entity_id, internal_id, source_system_id, source_external_id,
        target_system_id, projection, source_present, polling_run_id
      ) VALUES (
        'entity-employee', 'canonical-1', 'system-hr', 'employee-1',
        'system-learning', '{}', 1, 'desired-snapshot'
      );
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, source_polling_run_id, target_polling_run_id, status
      ) VALUES (
        'activation-ready-bootstrap', 'hr-employees-learning',
        'system-hr', 'system-learning', 'entity-employee',
        'activation-bootstrap-run', 'activation-snapshot',
        'latest-snapshot', 'AWAITING_ACTIVATION'
      ), (
        'activated-bootstrap', 'hr-employees-learning',
        'system-hr', 'system-learning', 'entity-employee',
        'activated-bootstrap-run', 'latest-snapshot',
        'successful-snapshot', 'SUCCESS'
      );
    `);
    database.close();

    await runCleanupWorker({
      dbPath,
      retentionDays: 30,
      syncRetentionDays: 7,
    });

    const cleaned = initializeDatabase(dbPath);
    expect(cleaned.prepare(
      'SELECT id FROM polling_runs ORDER BY id',
    ).all()).toEqual([
      { id: 'activation-snapshot' },
      { id: 'desired-snapshot' },
      { id: 'latest-learning-snapshot' },
      { id: 'latest-snapshot' },
      { id: 'pending-snapshot' },
      { id: 'review-snapshot' },
      { id: 'successful-snapshot' },
    ]);
    expect(cleaned.prepare(
      'SELECT id FROM triggers WHERE id = ?',
    ).all('pending-trigger')).toEqual([{ id: 'pending-trigger' }]);
    cleaned.close();
  });
});

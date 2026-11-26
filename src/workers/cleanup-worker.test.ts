// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { initializeDatabase, type DatabaseConnection } from '../db/database.js';
import { runCleanupWorker } from './cleanup-worker.js';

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
        id, transaction_id, action_index, target_system, transformed_payload
      ) VALUES
        ('expired-action', 'expired', 0, 'learning', '{}'),
        ('retained-action', 'retained', 0, 'learning', '{}');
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
      cleanupIntervalMs: 1000,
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
      cleanupIntervalMs: 1000,
    })).resolves.toBeUndefined();

    const cleaned = initializeDatabase(dbPath);
    expect(cleaned.prepare(
      'SELECT id FROM triggers',
    ).all()).toEqual([{ id: 'recent-trigger' }]);
    cleaned.close();
  });
});

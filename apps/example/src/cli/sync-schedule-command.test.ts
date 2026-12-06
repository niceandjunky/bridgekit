// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { initializeDatabase } from '../../../../packages/engine/src/persistence/database.js';
import { runSyncCli } from './bootstrap.js';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function createWaitingDatabase(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'schedule-cli-'));
  directories.push(directory);
  const databasePath = path.join(directory, 'app.db');
  const database = initializeDatabase(databasePath);
  database.prepare(`
    INSERT INTO sync_schedules (
      process_name, source_system, event_type, recurrence,
      time_zone, bootstrap_policy, enabled, next_due_at
    ) VALUES ('hr-employees-learning', 'hr', 'sync-schedule',
      '{"type":"hourly","minute":15}', 'UTC', 'required-once', 1,
      '2026-01-01T00:15:00.000Z')
  `).run();
  database.prepare(`
    INSERT INTO sync_bootstrap_runs (
      id, process_name, source_system_id, target_system_id,
      entity_id, sync_run_id, status
    ) VALUES (
      'schedule-waiting', 'hr-employees-learning', 'system-hr',
      'system-learning', 'entity-employee', 'sync-schedule-waiting',
      'AWAITING_START'
    )
  `).run();
  database.close();
  return databasePath;
}

function createIo(): {
  io: { out(text: string): void; error(text: string): void };
  stdout: string[];
  stderr: string[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: {
      out: (text: string) => stdout.push(text),
      error: (text: string) => stderr.push(text),
    },
    stdout,
    stderr,
  };
}

function environment(databasePath: string): Record<string, string> {
  return {
    APP_CONNECTION_TYPE: 'sqlite',
    APP_CONNECTION_STRING: databasePath,
  };
}

describe('Sync schedule command', () => {
  it('exposes the awaiting Bootstrap start gate during inspection', async () => {
    const databasePath = createWaitingDatabase();
    const human = createIo();

    expect(await runSyncCli([
      'schedule',
      'inspect',
      '--process',
      'hr-employees-learning',
    ], environment(databasePath), human.io)).toBe(0);
    expect(human.stdout.join('\n')).toContain('AWAITING_START');
    expect(human.stdout.join('\n')).toContain(
      'sync bootstrap start --process hr-employees-learning ' +
        '--bootstrap-run-id schedule-waiting',
    );

    const json = createIo();
    expect(await runSyncCli([
      'schedule',
      'inspect',
      '--process',
      'hr-employees-learning',
      '--json',
    ], environment(databasePath), json.io)).toBe(0);
    expect(JSON.parse(json.stdout[0] ?? '{}')).toMatchObject({
      result: {
        bootstrapGate: {
          policy: 'required-once',
          required: true,
          phase: 'AWAITING_START',
          bootstrapRunId: 'schedule-waiting',
          guidance: {
            action: 'START',
            command: 'sync bootstrap start ' +
              '--process hr-employees-learning ' +
              '--bootstrap-run-id schedule-waiting',
          },
        },
      },
    });
  });
});

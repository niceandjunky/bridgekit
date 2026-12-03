// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  DatabaseConnection,
} from '../../../../packages/engine/src/persistence/database.js';
import {
  initializeDatabase,
} from '../../../../packages/engine/src/persistence/database.js';
import { runBootstrapCli } from './bootstrap.js';

interface BootstrapRunFixture {
  id: string;
  status?: string;
  startedAt?: string;
  sourcePollingRunId?: string | null;
  targetPollingRunId?: string | null;
  scheduleWasEnabled?: number | null;
}

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function insertBootstrapRun(
  database: DatabaseConnection,
  fixture: BootstrapRunFixture,
): void {
  database.prepare(`
    INSERT INTO sync_bootstrap_runs (
      id, process_name, source_system_id, target_system_id,
      entity_id, sync_run_id, status, started_at,
      source_polling_run_id, target_polling_run_id, schedule_was_enabled
    ) VALUES (?, ?, 'system-hr', 'system-learning',
      'entity-employee', ?, ?, ?, ?, ?, ?)
  `).run(
    fixture.id,
    'hr-employees-learning',
    `sync-${fixture.id}`,
    fixture.status ?? 'AWAITING_REVIEW',
    fixture.startedAt ?? '2026-01-10 01:00:00',
    fixture.sourcePollingRunId ?? null,
    fixture.targetPollingRunId ?? null,
    fixture.scheduleWasEnabled ?? null,
  );
}

function createFileDatabase(): {
  databasePath: string;
  database: DatabaseConnection;
} {
  const directory = mkdtempSync(path.join(tmpdir(), 'bootstrap-cli-'));
  directories.push(directory);
  const databasePath = path.join(directory, 'app.db');
  return { databasePath, database: initializeDatabase(databasePath) };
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

function cliEnv(databasePath: string): Record<string, string> {
  return {
    APP_CONNECTION_TYPE: 'sqlite',
    APP_CONNECTION_STRING: databasePath,
  };
}

describe('Bootstrap CLI', () => {
  it('prints operator-readable status for the implicit latest run', () => {
    const { databasePath, database } = createFileDatabase();
    insertBootstrapRun(database, {
      id: 'run-old',
      status: 'SUCCESS',
      startedAt: '2026-01-09 01:00:00',
    });
    insertBootstrapRun(database, {
      id: 'run-first-at-latest-time',
      startedAt: '2026-01-10 01:00:00',
    });
    insertBootstrapRun(database, {
      id: 'run-latest',
      startedAt: '2026-01-10 01:00:00',
      sourcePollingRunId: 'poll-source-1',
      targetPollingRunId: 'poll-target-1',
      scheduleWasEnabled: 1,
    });
    database.prepare(`
      INSERT INTO sync_schedules (
        process_name, source_system, event_type, recurrence,
        time_zone, enabled, next_due_at
      ) VALUES ('hr-employees-learning', 'hr', 'sync-schedule',
        '{"type":"daily","localTime":"01:00"}', 'UTC', 0,
        '2026-01-11 01:00:00')
    `).run();
    database.close();
    const { io, stdout, stderr } = createIo();

    const exitCode = runBootstrapCli(['status'], cliEnv(databasePath), io);

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    const output = stdout.join('\n');
    expect(output).toContain('run-latest');
    expect(output).not.toContain('run-first-at-latest-time');
    expect(output).toContain('hr-employees-learning');
    expect(output).toContain('AWAITING_REVIEW');
    expect(output).toContain('poll-source-1');
    expect(output).toContain('poll-target-1');
    expect(output).toMatch(/0 current \(0 open, 0 resolved\)/);
    expect(output).toContain('disabled');
    expect(output).toContain('2026-01-11 01:00:00');
  });

  it('prints sanitized cases for an explicit run', () => {
    const { databasePath, database } = createFileDatabase();
    insertBootstrapRun(database, {
      id: 'run-old',
      startedAt: '2026-01-09 01:00:00',
    });
    insertBootstrapRun(database, { id: 'run-latest' });
    database.prepare(`
      INSERT INTO sync_bootstrap_review_cases (
        id, bootstrap_run_id, system_id, external_id, reason,
        candidate_ids, state, outcome, required_for_activation,
        snapshot_status, proposal
      ) VALUES
        ('case-old', 'run-old', 'system-hr', '7',
         'AMBIGUOUS_MATCH', '["learning-1"]', 'OPEN',
         'PENDING_MANUAL_REVIEW', 1, 'CURRENT',
         '{"kind":"REVIEW_MAPPING","payload":{"email":"ada@example.com"}}'),
        ('case-stale', 'run-old', 'system-hr', '8',
         'AMBIGUOUS_MATCH', '[]', 'OPEN',
         'PENDING_MANUAL_REVIEW', 1, 'STALE',
         '{"kind":"REVIEW_MAPPING"}')
    `).run();
    database.close();
    const { io, stdout, stderr } = createIo();

    const exitCode = runBootstrapCli(
      ['cases', '--bootstrap-run-id', 'run-old'],
      cliEnv(databasePath),
      io,
    );

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    const output = stdout.join('\n');
    expect(output).toContain('case-old');
    expect(output).not.toContain('case-stale');
    expect(output).toContain('AMBIGUOUS_MATCH');
    expect(output).toContain('PENDING_MANUAL_REVIEW');
    expect(output).toContain('OPEN');
    expect(output).toContain('learning-1');
    expect(output).toContain('CURRENT');
    expect(output).toContain('REVIEW_MAPPING');
    expect(output).not.toContain('ada@example.com');
  });

  it('fails with usage for a missing or unknown command', () => {
    const { io, stderr } = createIo();

    expect(runBootstrapCli([], {}, io)).toBe(1);
    expect(runBootstrapCli(['inspect'], {}, io)).toBe(1);
    expect(stderr.join('\n')).toContain('Usage');
  });

  it('fails actionably when the APP connection is misconfigured', () => {
    const missingType = createIo();
    expect(runBootstrapCli(['status'], {}, missingType.io)).toBe(1);
    expect(missingType.stderr.join('\n'))
      .toContain('APP_CONNECTION_TYPE is required');

    const ambiguous = createIo();
    expect(runBootstrapCli(['status'], {
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: '/tmp/app.db',
      APP_API_URL: 'https://example.com',
    }, ambiguous.io)).toBe(1);
    expect(ambiguous.stderr.join('\n')).toContain('APP_API_URL');

    const inMemory = createIo();
    expect(runBootstrapCli(['status'], {
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
    }, inMemory.io)).toBe(1);
    expect(inMemory.stderr.join('\n')).toContain('in-memory');
  });

  it('fails actionably when the database file does not exist', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'bootstrap-cli-'));
    directories.push(directory);
    const { io, stderr } = createIo();

    const exitCode = runBootstrapCli(
      ['status'],
      cliEnv(path.join(directory, 'missing.db')),
      io,
    );

    expect(exitCode).toBe(1);
    expect(stderr.join('\n')).toContain('missing.db');
  });

  it('fails with a non-zero exit when no Bootstrap run exists', () => {
    const { databasePath, database } = createFileDatabase();
    database.close();
    const { io, stderr } = createIo();

    const exitCode = runBootstrapCli(['status'], cliEnv(databasePath), io);

    expect(exitCode).toBe(1);
    expect(stderr.join('\n'))
      .toContain('No hr-employees-learning Bootstrap run exists yet');
  });

  it('fails actionably on malformed Bootstrap data', () => {
    const { databasePath, database } = createFileDatabase();
    insertBootstrapRun(database, { id: 'run-latest' });
    database.prepare(`
      INSERT INTO sync_bootstrap_review_cases (
        id, bootstrap_run_id, system_id, external_id, reason,
        candidate_ids, state, required_for_activation, snapshot_status,
        proposal
      ) VALUES ('case-bad', 'run-latest', 'system-hr', '7',
        'AMBIGUOUS_MATCH', '[]', 'OPEN', 1, 'CURRENT', 'not-json')
    `).run();
    database.close();
    const { io, stderr } = createIo();

    const exitCode = runBootstrapCli(['cases'], cliEnv(databasePath), io);

    expect(exitCode).toBe(1);
    expect(stderr.join('\n')).toContain('Review case case-bad');
  });
});

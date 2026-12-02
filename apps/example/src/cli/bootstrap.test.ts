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
import {
  BootstrapInspectionError,
  getBootstrapStatus,
  listBootstrapReviewCases,
  runBootstrapCli,
} from './bootstrap.js';

interface BootstrapRunFixture {
  id: string;
  processName?: string;
  status?: string;
  syncRunId?: string;
  startedAt?: string;
  sourcePollingRunId?: string | null;
  targetPollingRunId?: string | null;
  scheduleWasEnabled?: number | null;
}

function createDatabase(): DatabaseConnection {
  return initializeDatabase(':memory:');
}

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
    fixture.processName ?? 'hr-employees-learning',
    fixture.syncRunId ?? `sync-${fixture.id}`,
    fixture.status ?? 'AWAITING_REVIEW',
    fixture.startedAt ?? '2026-01-10 01:00:00',
    fixture.sourcePollingRunId ?? null,
    fixture.targetPollingRunId ?? null,
    fixture.scheduleWasEnabled ?? null,
  );
}

describe('bootstrap status service', () => {
  it('selects the latest run by started_at and row order implicitly', () => {
    const database = createDatabase();
    insertBootstrapRun(database, {
      id: 'run-old',
      status: 'SUCCESS',
      startedAt: '2026-01-09 01:00:00',
    });
    insertBootstrapRun(database, {
      id: 'run-same-moment',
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
    database.prepare(`
      INSERT INTO sync_bootstrap_review_cases (
        id, bootstrap_run_id, system_id, external_id, reason,
        candidate_ids, state, required_for_activation, snapshot_status,
        proposal
      ) VALUES
        ('case-open', 'run-latest', 'system-hr', '3',
         'TARGET_CONTRACT_INVALID', '[]', 'OPEN', 1, 'CURRENT',
         '{"kind":"REVIEW_MAPPING"}'),
        ('case-resolved', 'run-latest', 'system-learning', 'learning-9',
         'TARGET_ONLY', '[]', 'RESOLVED', 1, 'CURRENT',
         '{"kind":"CLASSIFY_TARGET"}'),
        ('case-stale', 'run-latest', 'system-hr', '4',
         'AMBIGUOUS_MATCH', '[]', 'OPEN', 1, 'STALE',
         '{"kind":"REVIEW_MAPPING"}'),
        ('case-not-required', 'run-latest', 'system-hr', '6',
         'AMBIGUOUS_MATCH', '[]', 'OPEN', 0, 'CURRENT',
         '{"kind":"REVIEW_MAPPING"}'),
        ('case-other-run', 'run-old', 'system-hr', '5',
         'AMBIGUOUS_MATCH', '[]', 'OPEN', 1, 'CURRENT',
         '{"kind":"REVIEW_MAPPING"}')
    `).run();

    const status = getBootstrapStatus(database);

    expect(status).toEqual({
      bootstrapRunId: 'run-latest',
      processName: 'hr-employees-learning',
      phase: 'AWAITING_REVIEW',
      syncRunId: 'sync-run-latest',
      startedAt: '2026-01-10 01:00:00',
      completedAt: undefined,
      errorMessage: undefined,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      sourceSnapshotId: 'poll-source-1',
      targetSnapshotId: 'poll-target-1',
      reviewCounts: { current: 2, open: 1, resolved: 1 },
      schedule: {
        registered: true,
        enabled: false,
        nextDueAt: '2026-01-11 01:00:00',
        wasEnabledBeforeBootstrap: true,
      },
    });
  });

  it('selects an explicit run even when a newer run exists', () => {
    const database = createDatabase();
    insertBootstrapRun(database, {
      id: 'run-old',
      status: 'FAILED',
      startedAt: '2026-01-09 01:00:00',
    });
    insertBootstrapRun(database, {
      id: 'run-latest',
      startedAt: '2026-01-10 01:00:00',
    });

    const status = getBootstrapStatus(database, {
      bootstrapRunId: 'run-old',
    });

    expect(status.bootstrapRunId).toBe('run-old');
    expect(status.phase).toBe('FAILED');
    expect(status.schedule.registered).toBe(false);
  });

  it('fails actionably when the explicit run does not exist', () => {
    const database = createDatabase();
    insertBootstrapRun(database, { id: 'run-latest' });

    expect(() => getBootstrapStatus(database, {
      bootstrapRunId: 'run-missing',
    })).toThrow(BootstrapInspectionError);
    expect(() => getBootstrapStatus(database, {
      bootstrapRunId: 'run-missing',
    })).toThrow(/run-missing was not found/);
  });

  it('fails actionably when no bootstrap run exists at all', () => {
    const database = createDatabase();

    expect(() => getBootstrapStatus(database))
      .toThrow(/No hr-employees-learning Bootstrap run exists yet/);
  });
});

describe('bootstrap review cases service', () => {
  it('lists only the selected run\'s current cases without payloads', () => {
    const database = createDatabase();
    insertBootstrapRun(database, {
      id: 'run-old',
      status: 'SUCCESS',
      startedAt: '2026-01-09 01:00:00',
    });
    insertBootstrapRun(database, { id: 'run-latest' });
    database.prepare(`
      INSERT INTO sync_bootstrap_review_cases (
        id, bootstrap_run_id, system_id, external_id, reason,
        candidate_ids, state, outcome, required_for_activation,
        snapshot_status, proposal, evidence
      ) VALUES
        ('case-open', 'run-latest', 'system-hr', '3',
         'AMBIGUOUS_MATCH', '["learning-1","learning-2"]', 'OPEN',
         'PENDING_MANUAL_REVIEW', 1, 'CURRENT',
         '{"kind":"REVIEW_MAPPING","payload":{"email":"ada@example.com"}}',
         '{"sourceRecord":{"email":"ada@example.com"}}'),
        ('case-resolved', 'run-latest', 'system-learning', 'learning-9',
         'TARGET_ONLY', '[]', 'RESOLVED', 'UNMANAGED', 1, 'CURRENT',
         '{"kind":"CLASSIFY_TARGET"}', '{}'),
        ('case-stale', 'run-latest', 'system-hr', '4',
         'AMBIGUOUS_MATCH', '[]', 'OPEN', 'PENDING_MANUAL_REVIEW', 1,
         'STALE', '{"kind":"REVIEW_MAPPING"}', '{}'),
        ('case-not-required', 'run-latest', 'system-hr', '6',
         'AMBIGUOUS_MATCH', '[]', 'OPEN', 'PENDING_MANUAL_REVIEW', 0,
         'CURRENT', '{"kind":"REVIEW_MAPPING"}', '{}'),
        ('case-other-run', 'run-old', 'system-hr', '5',
         'AMBIGUOUS_MATCH', '[]', 'OPEN', 'PENDING_MANUAL_REVIEW', 1,
         'CURRENT', '{"kind":"REVIEW_MAPPING"}', '{}')
    `).run();

    const cases = listBootstrapReviewCases(database);

    expect(cases).toEqual([
      {
        caseId: 'case-open',
        bootstrapRunId: 'run-latest',
        systemId: 'system-hr',
        externalId: '3',
        reason: 'AMBIGUOUS_MATCH',
        outcome: 'PENDING_MANUAL_REVIEW',
        state: 'OPEN',
        candidateRecordIds: ['learning-1', 'learning-2'],
        snapshotStatus: 'CURRENT',
        proposalKind: 'REVIEW_MAPPING',
      },
      {
        caseId: 'case-resolved',
        bootstrapRunId: 'run-latest',
        systemId: 'system-learning',
        externalId: 'learning-9',
        reason: 'TARGET_ONLY',
        outcome: 'UNMANAGED',
        state: 'RESOLVED',
        candidateRecordIds: [],
        snapshotStatus: 'CURRENT',
        proposalKind: 'CLASSIFY_TARGET',
      },
    ]);
    expect(JSON.stringify(cases)).not.toContain('ada@example.com');
  });

  it('supports explicit run selection for cases', () => {
    const database = createDatabase();
    insertBootstrapRun(database, {
      id: 'run-old',
      startedAt: '2026-01-09 01:00:00',
    });
    insertBootstrapRun(database, { id: 'run-latest' });
    database.prepare(`
      INSERT INTO sync_bootstrap_review_cases (
        id, bootstrap_run_id, system_id, external_id, reason,
        candidate_ids, state, required_for_activation, snapshot_status,
        proposal
      ) VALUES ('case-old', 'run-old', 'system-hr', '7',
        'AMBIGUOUS_MATCH', '[]', 'OPEN', 1, 'CURRENT',
        '{"kind":"REVIEW_MAPPING"}')
    `).run();

    const cases = listBootstrapReviewCases(database, {
      bootstrapRunId: 'run-old',
    });

    expect(cases.map((reviewCase) => reviewCase.caseId))
      .toEqual(['case-old']);
  });

  it('fails actionably on malformed review case data', () => {
    const database = createDatabase();
    insertBootstrapRun(database, { id: 'run-latest' });
    database.prepare(`
      INSERT INTO sync_bootstrap_review_cases (
        id, bootstrap_run_id, system_id, external_id, reason,
        candidate_ids, state, required_for_activation, snapshot_status,
        proposal
      ) VALUES ('case-bad', 'run-latest', 'system-hr', '3',
        'AMBIGUOUS_MATCH', '[]', 'OPEN', 1, 'CURRENT', 'not-json')
    `).run();

    expect(() => listBootstrapReviewCases(database))
      .toThrow(BootstrapInspectionError);
    expect(() => listBootstrapReviewCases(database))
      .toThrow(/case-bad/);
  });
});



describe('bootstrap CLI', () => {
  const directories: string[] = [];

  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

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

  it('prints operator-readable status and exits zero', () => {
    const { databasePath, database } = createFileDatabase();
    insertBootstrapRun(database, {
      id: 'run-latest',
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

    const exitCode = runBootstrapCli(
      ['status'],
      cliEnv(databasePath),
      io,
    );

    expect(stderr).toEqual([]);
    expect(exitCode).toBe(0);
    const output = stdout.join('\n');
    expect(output).toContain('run-latest');
    expect(output).toContain('hr-employees-learning');
    expect(output).toContain('AWAITING_REVIEW');
    expect(output).toContain('poll-source-1');
    expect(output).toContain('poll-target-1');
    expect(output).toMatch(/0 current \(0 open, 0 resolved\)/);
    expect(output).toContain('disabled');
    expect(output).toContain('2026-01-11 01:00:00');
  });

  it('prints sanitized cases for an explicit run and exits zero', () => {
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
      ) VALUES ('case-old', 'run-old', 'system-hr', '7',
        'AMBIGUOUS_MATCH', '["learning-1"]', 'OPEN',
        'PENDING_MANUAL_REVIEW', 1, 'CURRENT',
        '{"kind":"REVIEW_MAPPING","payload":{"email":"ada@example.com"}}')
    `).run();
    database.close();
    const { io, stdout, stderr } = createIo();

    const exitCode = runBootstrapCli(
      ['cases', '--bootstrap-run-id', 'run-old'],
      cliEnv(databasePath),
      io,
    );

    expect(stderr).toEqual([]);
    expect(exitCode).toBe(0);
    const output = stdout.join('\n');
    expect(output).toContain('case-old');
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

  it('fails with a non-zero exit when no bootstrap run exists', () => {
    const { databasePath, database } = createFileDatabase();
    database.close();
    const { io, stderr } = createIo();

    const exitCode = runBootstrapCli(['status'], cliEnv(databasePath), io);

    expect(exitCode).toBe(1);
    expect(stderr.join('\n'))
      .toContain('No hr-employees-learning Bootstrap run exists yet');
  });
});

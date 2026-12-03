// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import type {
  DatabaseConnection,
} from '../../../../packages/engine/src/persistence/database.js';
import {
  initializeDatabase,
} from '../../../../packages/engine/src/persistence/database.js';
import {
  getPersonEmployeeRegistry,
} from '../systems/contracts/person-employee.registry.js';
import {
  runEmployeeBootstrap,
} from '../systems/app/sync/employee-bootstrap.js';
import {
  approveBootstrapMapping,
  classifyBootstrapLearningOnly,
} from '../systems/app/sync/bootstrap-review.js';
import {
  personEmployeeEntityPersistence,
} from '../systems/app/entity-persistence.js';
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

function createFileDatabase(
  withEmployeePersistence = false,
): {
  databasePath: string;
  database: DatabaseConnection;
} {
  const directory = mkdtempSync(path.join(tmpdir(), 'bootstrap-cli-'));
  directories.push(directory);
  const databasePath = path.join(directory, 'app.db');
  return {
    databasePath,
    database: withEmployeePersistence
      ? initializeDatabase(
          databasePath,
          getPersonEmployeeRegistry(),
          personEmployeeEntityPersistence,
        )
      : initializeDatabase(databasePath),
  };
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

function createSnapshotDatabase(
  rows: readonly Record<string, unknown>[],
): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'bootstrap-snapshot-'));
  directories.push(directory);
  const databasePath = path.join(directory, 'snapshot.db');
  const database = new Database(databasePath);
  database.exec(`
    CREATE TABLE employees (
      id,
      employeeId,
      firstName,
      lastName,
      email,
      department
    )
  `);
  const insert = database.prepare(`
    INSERT INTO employees (
      id, employeeId, firstName, lastName, email, department
    ) VALUES (
      @id, @employeeId, @firstName, @lastName, @email, @department
    )
  `);
  for (const row of rows) {
    insert.run({
      id: row.id,
      employeeId: row.employeeId ?? null,
      firstName: row.firstName ?? null,
      lastName: row.lastName ?? null,
      email: row.email ?? null,
      department: row.department ?? null,
    });
  }
  database.close();
  return databasePath;
}

describe('Bootstrap CLI', () => {
  it('prints operator-readable status for the implicit latest run', async () => {
    const { databasePath, database } = createFileDatabase(true);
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

    const exitCode = await runBootstrapCli(['status'], cliEnv(databasePath), io);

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

  it('prints sanitized cases for an explicit run', async () => {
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

    const exitCode = await runBootstrapCli(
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

  it('refreshes source and target snapshots with retained opposites', async () => {
    const { databasePath, database } = createFileDatabase(true);
    insertBootstrapRun(database, {
      id: 'historical-bootstrap',
      status: 'AWAITING_REVIEW',
      startedAt: '2000-01-01 00:00:00',
    });
    const hrPath = createSnapshotDatabase([{
      id: 9,
      employeeId: 'EMP-9',
      firstName: 'Lin',
      lastName: 'Chen',
      email: 'hr@example.com',
      department: 'Sales',
    }]);
    const learningPath = createSnapshotDatabase([
      {
        id: 'learning-generated-9',
        employeeId: 'EMP-9',
        firstName: 'Lin',
        lastName: 'Chen',
        email: 'learning@example.com',
      },
      {
        id: 'learning-only',
        firstName: 'Target',
        lastName: 'Only',
        email: 'target-only@example.com',
      },
    ]);
    const initial = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      bootstrapRunId: 'cli-refresh',
      syncRunId: 'cli-refresh-initial',
      hrEmployeeSource: {
        listEmployees: () => [{
          id: 9,
          employeeId: 'EMP-9',
          firstName: 'Lin',
          lastName: 'Chen',
          email: 'hr@example.com',
          department: 'Sales',
        }],
      },
      learningEmployeeSource: {
        listEmployees: () => [
          {
            id: 'learning-generated-9',
            employeeId: 'EMP-9',
            firstName: 'Lin',
            lastName: 'Chen',
            email: 'learning@example.com',
          },
          {
            id: 'learning-only',
            firstName: 'Target',
            lastName: 'Only',
            email: 'target-only@example.com',
          },
        ],
      },
    });
    approveBootstrapMapping(database, {
      bootstrapRunId: initial.bootstrapRunId,
      sourceSystemRecordId: '9',
      targetSystemRecordId: 'learning-generated-9',
      reviewer: 'operator',
      reason: 'Identity verified.',
    });
    classifyBootstrapLearningOnly(database, {
      bootstrapRunId: initial.bootstrapRunId,
      targetSystemRecordId: 'learning-only',
      classification: 'UNMANAGED',
      reviewer: 'ownership-operator',
      reason: 'Target-only record is unmanaged.',
    });
    database.close();
    const hr = new Database(hrPath);
    hr.prepare('UPDATE employees SET department = ?').run('Engineering');
    hr.close();
    const { io, stdout, stderr } = createIo();

    const exitCode = await runBootstrapCli(['refresh', '--source'], {
      ...cliEnv(databasePath),
      HR_CONNECTION_TYPE: 'sqlite',
      HR_CONNECTION_STRING: hrPath,
      LEARNING_CONNECTION_TYPE: 'sqlite',
      LEARNING_CONNECTION_STRING: learningPath,
    }, io);

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    const output = stdout.join('\n');
    expect(output).toContain('Bootstrap refresh source');
    expect(output).toContain(initial.bootstrapRunId);
    expect(output).not.toContain('historical-bootstrap');
    expect(output).toContain(
      `Target snapshot:  ${initial.targetPollingRunId} -> ` +
        initial.targetPollingRunId,
    );
    expect(output).toContain('Outcomes:');
    expect(output).toContain('Review cases');
    expect(output).not.toContain('hr@example.com');
    expect(output).not.toContain('target-only@example.com');
    const refreshed = initializeDatabase(databasePath);
    const afterSource = refreshed.prepare(`
      SELECT source_polling_run_id, target_polling_run_id
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(initial.bootstrapRunId) as {
      source_polling_run_id: string;
      target_polling_run_id: string;
    };
    expect(afterSource.source_polling_run_id)
      .not.toBe(initial.sourcePollingRunId);
    expect(afterSource.target_polling_run_id)
      .toBe(initial.targetPollingRunId);
    const approvalsAfterSource = refreshed.prepare(`
      SELECT external_id, state, approval_valid
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND external_id IN ('9', 'learning-only')
        AND required_for_activation = 1
      ORDER BY external_id
    `).all(initial.bootstrapRunId);
    expect(approvalsAfterSource).toEqual([
      {
        external_id: '9',
        state: 'OPEN',
        approval_valid: 0,
      },
      {
        external_id: 'learning-only',
        state: 'RESOLVED',
        approval_valid: 1,
      },
    ]);
    refreshed.close();

    const learning = new Database(learningPath);
    learning.prepare(`
      UPDATE employees
      SET email = 'updated-learning@example.com'
      WHERE id = 'learning-generated-9'
    `).run();
    learning.close();
    const targetIo = createIo();
    const targetExitCode = await runBootstrapCli(
      ['refresh', '--target'],
      {
        ...cliEnv(databasePath),
        HR_CONNECTION_TYPE: 'invalid-unrelated-branch',
        LEARNING_CONNECTION_TYPE: 'sqlite',
        LEARNING_CONNECTION_STRING: learningPath,
      },
      targetIo.io,
    );

    expect(targetExitCode).toBe(0);
    expect(targetIo.stderr).toEqual([]);
    const targetOutput = targetIo.stdout.join('\n');
    expect(targetOutput).toContain('Bootstrap refresh target');
    expect(targetOutput).not.toContain('updated-learning@example.com');
    const afterTarget = initializeDatabase(databasePath);
    const finalSnapshots = afterTarget.prepare(`
      SELECT source_polling_run_id, target_polling_run_id
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(initial.bootstrapRunId) as {
      source_polling_run_id: string;
      target_polling_run_id: string;
    };
    expect(finalSnapshots.source_polling_run_id)
      .toBe(afterSource.source_polling_run_id);
    expect(finalSnapshots.target_polling_run_id)
      .not.toBe(afterSource.target_polling_run_id);
    afterTarget.close();
  });

  it('fails with usage for a missing or unknown command', async () => {
    const { io, stderr } = createIo();

    expect(await runBootstrapCli([], {}, io)).toBe(1);
    expect(await runBootstrapCli(['inspect'], {}, io)).toBe(1);
    expect(await runBootstrapCli(['refresh'], {}, io)).toBe(1);
    expect(await runBootstrapCli(
      ['refresh', '--source', '--target'],
      {},
      io,
    )).toBe(1);
    expect(stderr.join('\n')).toContain('Usage');
  });

  it('fails actionably when the APP connection is misconfigured', async () => {
    const missingType = createIo();
    expect(await runBootstrapCli(['status'], {}, missingType.io)).toBe(1);
    expect(missingType.stderr.join('\n'))
      .toContain('APP_CONNECTION_TYPE is required');

    const ambiguous = createIo();
    expect(await runBootstrapCli(['status'], {
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: '/tmp/app.db',
      APP_API_URL: 'https://example.com',
    }, ambiguous.io)).toBe(1);
    expect(ambiguous.stderr.join('\n')).toContain('APP_API_URL');

    const inMemory = createIo();
    expect(await runBootstrapCli(['status'], {
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
    }, inMemory.io)).toBe(1);
    expect(inMemory.stderr.join('\n')).toContain('in-memory');
  });

  it('fails actionably when the database file does not exist', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'bootstrap-cli-'));
    directories.push(directory);
    const { io, stderr } = createIo();

    const exitCode = await runBootstrapCli(
      ['status'],
      cliEnv(path.join(directory, 'missing.db')),
      io,
    );

    expect(exitCode).toBe(1);
    expect(stderr.join('\n')).toContain('missing.db');
  });

  it('fails with a non-zero exit when no Bootstrap run exists', async () => {
    const { databasePath, database } = createFileDatabase();
    database.close();
    const { io, stderr } = createIo();

    const exitCode = await runBootstrapCli(
      ['status'],
      cliEnv(databasePath),
      io,
    );

    expect(exitCode).toBe(1);
    expect(stderr.join('\n'))
      .toContain('No hr-employees-learning Bootstrap run exists yet');
  });

  it('fails actionably on malformed Bootstrap data', async () => {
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

    const exitCode = await runBootstrapCli(
      ['cases'],
      cliEnv(databasePath),
      io,
    );

    expect(exitCode).toBe(1);
    expect(stderr.join('\n')).toContain('Review case case-bad');
  });
});

// SPDX-License-Identifier: Apache-2.0
import { createHrEmployeePollingDriverFixture } from '../../test/fixtures/hr-employee-polling-driver.js';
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
  createLocalSyncBootstrapOperatorPersistenceGateway,
  SyncBootstrapOperatorService,
} from '../../../../packages/engine/src/sync/bootstrap-operator.js';
import {
  AppDatabaseClient,
} from '../../../../packages/engine/src/workflows/app-client.js';
import {
  ActionDelivery,
} from '../../../../packages/engine/src/workflows/action-delivery.js';
import {
  createPersonEmployeeActionOperationRegistry,
  getPersonEmployeeRegistry,
} from '../systems/contracts/person-employee.registry.js';
import {
  runEmployeeBootstrap,
} from '../systems/app/sync/employee-bootstrap.js';
import {
  approveBootstrapMapping,
  classifyBootstrapTargetOnly,
} from '../systems/app/sync/bootstrap-review.js';
import {
  personEmployeeEntityPersistence,
} from '../systems/app/entity-persistence.js';
import { runSyncCli } from './bootstrap.js';

interface BootstrapRunFixture {
  id: string;
  status?: string;
  startedAt?: string;
  sourcePollingRunId?: string | null;
  targetPollingRunId?: string | null;
  scheduleWasEnabled?: number | null;
}

const directories: string[] = [];

async function authorizeReplacementBootstrap(
  database: DatabaseConnection,
  bootstrapRunId: string,
  syncRunId: string,
): Promise<void> {
  const waiting = database.sync.beginBootstrap({
    bootstrapRunId,
    syncRunId,
    processName: 'hr-employees-learning',
    sourceSystemId: 'system-hr',
    targetSystemId: 'system-learning',
    entityId: 'entity-employee',
  });
  const outcome = await new SyncBootstrapOperatorService(
    createLocalSyncBootstrapOperatorPersistenceGateway(database.sync),
  ).execute({
    kind: 'START',
    processName: waiting.processName,
    bootstrapRunId: waiting.bootstrapRunId,
    expectedRevision: waiting.revision,
  });
  if (!outcome.ok) throw outcome.error;
}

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
  registerProcess = true,
): {
  databasePath: string;
  database: DatabaseConnection;
} {
  const directory = mkdtempSync(path.join(tmpdir(), 'bootstrap-cli-'));
  directories.push(directory);
  const databasePath = path.join(directory, 'app.db');
  const result = {
    databasePath,
    database: withEmployeePersistence
      ? initializeDatabase(
          databasePath,
          getPersonEmployeeRegistry(),
          personEmployeeEntityPersistence,
        )
      : initializeDatabase(databasePath),
  };
  if (registerProcess) {
    result.database.prepare(`
      INSERT INTO sync_schedules (
        process_name, source_system, event_type, recurrence,
        time_zone, enabled, next_due_at
      ) VALUES ('hr-employees-learning', 'hr', 'sync-schedule',
        '{"type":"hourly","minute":15}', 'UTC', 1,
        '2026-01-01T00:15:00.000Z')
    `).run();
  }
  return result;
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

function runBootstrapCli(
  argv: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  io: { out(text: string): void; error(text: string): void },
): Promise<number> {
  return runSyncCli([
    'bootstrap',
    ...argv,
    '--process',
    'hr-employees-learning',
  ], environment, io);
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
  it('requires grouped commands and an explicit process', async () => {
    const flat = createIo();
    expect(await runSyncCli(['status'], {}, flat.io)).toBe(1);
    expect(flat.stderr.join('\n')).toContain('Usage: sync');

    const missingProcess = createIo();
    expect(await runSyncCli(
      ['schedule', 'inspect', '--json'],
      {},
      missingProcess.io,
    )).toBe(1);
    expect(JSON.parse(missingProcess.stderr[0] ?? '{}')).toMatchObject({
      ok: false,
    });
    expect(missingProcess.stderr[0]).toContain('--process');
  });

  it('reports schedule inspection as structured JSON', async () => {
    const { databasePath, database } = createFileDatabase(false, false);
    database.prepare(`
      INSERT INTO sync_schedules (
        process_name, source_system, event_type, recurrence,
        time_zone, enabled, next_due_at
      ) VALUES ('hr-employees-learning', 'hr', 'sync-schedule',
        '{"type":"hourly","minute":15}', 'UTC', 1,
        '2026-01-01T00:15:00.000Z')
    `).run();
    database.close();
    const { io, stdout, stderr } = createIo();

    const exitCode = await runSyncCli([
      'schedule',
      'inspect',
      '--process',
      'hr-employees-learning',
      '--json',
    ], cliEnv(databasePath), io);

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({
      ok: true,
      command: 'schedule inspect',
      result: {
        processName: 'hr-employees-learning',
        enabled: true,
        recurrence: { type: 'hourly', minute: 15 },
      },
    });
  });

  it('translates schedule run-now rejection reasons at the CLI boundary',
    async () => {
      const { databasePath, database } = createFileDatabase(false, false);
      const environment = cliEnv(databasePath);
      const args = [
        'schedule',
        'run-now',
        '--process',
        'hr-employees-learning',
        '--json',
      ];

      const unregistered = createIo();
      expect(await runSyncCli(args, environment, unregistered.io)).toBe(1);
      expect(JSON.parse(unregistered.stderr[0] ?? '{}')).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          'Sync Schedule hr-employees-learning is not registered',
        ),
      });

      database.prepare(`
        INSERT INTO sync_schedules (
          process_name, source_system, event_type, recurrence,
          time_zone, bootstrap_policy, enabled, next_due_at
        ) VALUES ('hr-employees-learning', 'hr', 'sync-schedule',
          '{"type":"hourly","minute":15}', 'UTC', 'required-once', 1,
          '2026-01-01T00:15:00.000Z')
      `).run();
      database.close();

      const bootstrapRequired = createIo();
      expect(await runSyncCli(
        args,
        environment,
        bootstrapRequired.io,
      )).toBe(1);
      expect(JSON.parse(bootstrapRequired.stderr[0] ?? '{}')).toMatchObject({
        ok: false,
        error: expect.stringContaining('complete Bootstrap'),
      });
    });

  it('controls schedules and reports actionable run-now failures', async () => {
    const { databasePath, database } = createFileDatabase(false, false);
    database.prepare(`
      INSERT INTO sync_schedules (
        process_name, source_system, event_type, recurrence,
        time_zone, enabled, next_due_at
      ) VALUES ('hr-employees-learning', 'hr', 'sync-schedule',
        '{"type":"hourly","minute":15}', 'UTC', 0,
        '2026-01-01T00:15:00.000Z')
    `).run();
    database.close();
    const environment = cliEnv(databasePath);
    const baseArgs = [
      'schedule',
      '--process',
      'hr-employees-learning',
      '--json',
    ];

    const disabled = createIo();
    expect(await runSyncCli([
      ...baseArgs.slice(0, 1),
      'run-now',
      ...baseArgs.slice(1),
    ], environment, disabled.io)).toBe(1);
    expect(JSON.parse(disabled.stderr[0] ?? '{}')).toMatchObject({
      ok: false,
      error: expect.stringContaining('disabled'),
    });

    const enable = createIo();
    expect(await runSyncCli([
      'schedule',
      'enable',
      ...baseArgs.slice(1),
    ], environment, enable.io)).toBe(0);
    expect(JSON.parse(enable.stdout[0] ?? '{}')).toMatchObject({
      ok: true,
      result: { enabled: true },
    });

    const unconfirmed = createIo();
    expect(await runSyncCli([
      'schedule',
      'disable',
      ...baseArgs.slice(1),
    ], environment, unconfirmed.io)).toBe(1);
    expect(unconfirmed.stderr[0]).toContain('--confirm');

    const accepted = createIo();
    expect(await runSyncCli([
      'schedule',
      'run-now',
      ...baseArgs.slice(1),
    ], environment, accepted.io)).toBe(0);
    const acceptedOutput = JSON.parse(accepted.stdout[0] ?? '{}') as {
      result: { runId: string };
    };

    const active = createIo();
    expect(await runSyncCli([
      'schedule',
      'run-now',
      ...baseArgs.slice(1),
    ], environment, active.io)).toBe(1);
    expect(active.stderr[0]).toContain(acceptedOutput.result.runId);

    const inspection = createIo();
    expect(await runSyncCli([
      'schedule',
      'inspect',
      ...baseArgs.slice(1),
    ], environment, inspection.io)).toBe(0);
    expect(JSON.parse(inspection.stdout[0] ?? '{}')).toMatchObject({
      result: { activeRunId: acceptedOutput.result.runId },
    });

    const disable = createIo();
    expect(await runSyncCli([
      'schedule',
      'disable',
      ...baseArgs.slice(1),
      '--confirm',
    ], environment, disable.io)).toBe(0);
    expect(JSON.parse(disable.stdout[0] ?? '{}')).toMatchObject({
      result: { enabled: false },
    });
  });

  it('rejects Bootstrap commands for an unregistered process', async () => {
    const { databasePath, database } = createFileDatabase(false, false);
    insertBootstrapRun(database, { id: 'unregistered-run' });
    database.close();
    const { io, stdout, stderr } = createIo();

    expect(await runBootstrapCli(
      ['status'],
      cliEnv(databasePath),
      io,
    )).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr.join('\n')).toContain(
      'Sync Schedule hr-employees-learning is not registered',
    );
  });

  it('starts the latest awaiting Bootstrap run without inline polling', async () => {
    const { databasePath, database } = createFileDatabase();
    insertBootstrapRun(database, {
      id: 'awaiting-start',
      status: 'AWAITING_START',
      startedAt: '2026-01-10 01:00:00',
    });
    database.close();
    const { io, stdout, stderr } = createIo();

    const exitCode = await runBootstrapCli(
      ['start', '--json'],
      cliEnv(databasePath),
      io,
    );

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    expect(JSON.parse(stdout[0] ?? '{}')).toMatchObject({
      ok: true,
      command: 'bootstrap start',
      processName: 'hr-employees-learning',
      result: {
        processName: 'hr-employees-learning',
        bootstrapRunId: 'awaiting-start',
        previousPhase: 'AWAITING_START',
        phase: 'BOOTSTRAPPING',
        guidance: {
          action: 'WAIT_FOR_WORKER',
          transitionComplete: true,
          workerOwnsPolling: true,
          inlinePolling: false,
          nextPhases: [
            'AWAITING_REVIEW',
            'AWAITING_ACTIVATION',
            'FAILED',
          ],
        },
        revision: expect.any(String),
      },
    });
    const started = new Database(databasePath);
    expect(started.prepare(`
      SELECT status
      FROM sync_bootstrap_runs
      WHERE id = 'awaiting-start'
    `).get()).toEqual({ status: 'BOOTSTRAPPING' });
    started.close();
    const humanStart = createIo();
    expect(await runBootstrapCli(
      ['status', '--bootstrap-run-id', 'awaiting-start'],
      cliEnv(databasePath),
      humanStart.io,
    )).toBe(0);
    expect(humanStart.stdout.join('\n')).toContain(
      'existing worker owns polling',
    );
  });

  it('guides operators to start an awaiting Bootstrap run', async () => {
    const { databasePath, database } = createFileDatabase();
    insertBootstrapRun(database, {
      id: 'guidance-waiting',
      status: 'AWAITING_START',
    });
    database.close();

    const human = createIo();
    expect(await runBootstrapCli(
      ['status'],
      cliEnv(databasePath),
      human.io,
    )).toBe(0);
    expect(human.stdout.join('\n')).toContain(
      'sync bootstrap start --process hr-employees-learning ' +
        '--bootstrap-run-id guidance-waiting',
    );

    const json = createIo();
    expect(await runBootstrapCli(
      ['status', '--json'],
      cliEnv(databasePath),
      json.io,
    )).toBe(0);
    expect(JSON.parse(json.stdout[0] ?? '{}')).toMatchObject({
      result: {
        phase: 'AWAITING_START',
        guidance: {
          action: 'START',
          command: 'sync bootstrap start --process hr-employees-learning ' +
            '--bootstrap-run-id guidance-waiting',
        },
      },
    });
  });

  it('guides operators while an existing worker owns Bootstrap polling',
    async () => {
      const { databasePath, database } = createFileDatabase();
      insertBootstrapRun(database, {
        id: 'worker-owned-bootstrap',
        status: 'BOOTSTRAPPING',
      });
      database.close();

      const human = createIo();
      expect(await runBootstrapCli(
        ['status', '--bootstrap-run-id', 'worker-owned-bootstrap'],
        cliEnv(databasePath),
        human.io,
      )).toBe(0);
      const humanOutput = human.stdout.join('\n');
      expect(humanOutput).toContain('existing worker owns polling');
      expect(humanOutput).toContain('CLI did not poll inline');
      expect(humanOutput).toContain(
        'sync bootstrap status --process hr-employees-learning ' +
          '--bootstrap-run-id worker-owned-bootstrap',
      );
      expect(humanOutput).toContain('AWAITING_REVIEW');
      expect(humanOutput).toContain('AWAITING_ACTIVATION');
      expect(humanOutput).toContain('FAILED');

      const json = createIo();
      expect(await runBootstrapCli([
        'status',
        '--bootstrap-run-id',
        'worker-owned-bootstrap',
        '--json',
      ], cliEnv(databasePath), json.io)).toBe(0);
      expect(JSON.parse(json.stdout[0] ?? '{}')).toMatchObject({
        result: {
          phase: 'BOOTSTRAPPING',
          guidance: {
            action: 'WAIT_FOR_WORKER',
            message:
              'Bootstrap start is complete; an existing worker owns ' +
              'polling; the CLI did not poll inline.',
            transitionComplete: true,
            workerOwnsPolling: true,
            inlinePolling: false,
            command:
              'sync bootstrap status --process hr-employees-learning ' +
              '--bootstrap-run-id worker-owned-bootstrap',
            nextPhases: [
              'AWAITING_REVIEW',
              'AWAITING_ACTIVATION',
              'FAILED',
            ],
          },
        },
      });
    });

  it('tags invalid Bootstrap start arguments as command failures', async () => {
    const { databasePath, database } = createFileDatabase();
    database.close();
    const { io, stdout, stderr } = createIo();

    expect(await runBootstrapCli(
      ['start', '--revision', '', '--json'],
      cliEnv(databasePath),
      io,
    )).toBe(1);
    expect(stdout).toEqual([]);
    expect(JSON.parse(stderr[0] ?? '{}')).toMatchObject({
      ok: false,
      command: 'bootstrap start',
      failure: 'INVALID_COMMAND',
    });
  });

  it('starts an exact Bootstrap run with a committed revision', async () => {
    const { databasePath, database } = createFileDatabase();
    insertBootstrapRun(database, {
      id: 'exact-start',
      status: 'AWAITING_START',
    });
    database.close();
    const inspectionIo = createIo();
    expect(await runBootstrapCli(
      ['status', '--bootstrap-run-id', 'exact-start', '--json'],
      cliEnv(databasePath),
      inspectionIo.io,
    )).toBe(0);
    const revision = (
      JSON.parse(inspectionIo.stdout[0] ?? '{}') as {
        result: { revision: string };
      }
    ).result.revision;
    const { io, stdout, stderr } = createIo();

    expect(await runBootstrapCli([
      'start',
      '--bootstrap-run-id',
      'exact-start',
      '--revision',
      revision,
    ], cliEnv(databasePath), io)).toBe(0);

    expect(stderr).toEqual([]);
    expect(stdout.join('\n')).toContain(
      'Started Bootstrap for process hr-employees-learning',
    );
    expect(stdout.join('\n')).toContain('Bootstrap run:    exact-start');
    expect(stdout.join('\n')).toContain('Previous phase:   AWAITING_START');
    expect(stdout.join('\n')).toContain('New phase:        BOOTSTRAPPING');
    expect(stdout.join('\n')).toMatch(/Revision:\s+\S+/);
  });

  it('fails closed for missing, historical, stale, and wrong-phase starts',
    async () => {
      const missingFixture = createFileDatabase();
      missingFixture.database.close();
      const missing = createIo();
      expect(await runBootstrapCli(
        ['start', '--json'],
        cliEnv(missingFixture.databasePath),
        missing.io,
      )).toBe(1);
      expect(JSON.parse(missing.stderr[0] ?? '{}')).toMatchObject({
        failure: 'MISSING_RUN',
      });

      const historicalFixture = createFileDatabase();
      insertBootstrapRun(historicalFixture.database, {
        id: 'historical-waiting',
        status: 'SUCCESS',
        startedAt: '2026-01-09 01:00:00',
      });
      insertBootstrapRun(historicalFixture.database, {
        id: 'current-waiting',
        status: 'AWAITING_START',
        startedAt: '2026-01-10 01:00:00',
      });
      historicalFixture.database.close();
      const historical = createIo();
      expect(await runBootstrapCli([
        'start',
        '--bootstrap-run-id',
        'historical-waiting',
        '--json',
      ], cliEnv(historicalFixture.databasePath), historical.io)).toBe(1);
      expect(JSON.parse(historical.stderr[0] ?? '{}')).toMatchObject({
        failure: 'STALE_EVIDENCE',
      });
      const unchangedHistorical = new Database(
        historicalFixture.databasePath,
      );
      expect(unchangedHistorical.prepare(`
        SELECT id, status
        FROM sync_bootstrap_runs
        ORDER BY started_at DESC, rowid DESC
      `).all()).toEqual([
        { id: 'current-waiting', status: 'AWAITING_START' },
        { id: 'historical-waiting', status: 'SUCCESS' },
      ]);
      unchangedHistorical.close();

      const staleRevisionFixture = createFileDatabase();
      insertBootstrapRun(staleRevisionFixture.database, {
        id: 'stale-revision',
        status: 'AWAITING_START',
      });
      staleRevisionFixture.database.close();
      const staleRevision = createIo();
      expect(await runBootstrapCli([
        'start',
        '--revision',
        'not-the-current-revision',
        '--json',
      ], cliEnv(staleRevisionFixture.databasePath), staleRevision.io)).toBe(1);
      expect(JSON.parse(staleRevision.stderr[0] ?? '{}')).toMatchObject({
        failure: 'STALE_REVISION',
      });

      const wrongPhaseFixture = createFileDatabase();
      insertBootstrapRun(wrongPhaseFixture.database, {
        id: 'already-started',
        status: 'BOOTSTRAPPING',
      });
      wrongPhaseFixture.database.close();
      const wrongPhase = createIo();
      expect(await runBootstrapCli(
        ['start', '--json'],
        cliEnv(wrongPhaseFixture.databasePath),
        wrongPhase.io,
      )).toBe(1);
      expect(JSON.parse(wrongPhase.stderr[0] ?? '{}')).toMatchObject({
        failure: 'INVALID_PHASE',
      });
    });

  it('fails a concurrent or repeated Bootstrap start with a tagged error',
    async () => {
      const { databasePath, database } = createFileDatabase();
      insertBootstrapRun(database, {
        id: 'single-start',
        status: 'AWAITING_START',
      });
      database.close();
      const first = createIo();
      expect(await runBootstrapCli(
        ['start', '--json'],
        cliEnv(databasePath),
        first.io,
      )).toBe(0);

      const second = createIo();
      expect(await runBootstrapCli(
        ['start', '--json'],
        cliEnv(databasePath),
        second.io,
      )).toBe(1);
      expect(JSON.parse(second.stderr[0] ?? '{}')).toMatchObject({
        failure: 'INVALID_PHASE',
      });
    });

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
      UPDATE sync_schedules
      SET recurrence = '{"type":"daily","localTime":"01:00"}',
          enabled = 0,
          next_due_at = '2026-01-11 01:00:00'
      WHERE process_name = 'hr-employees-learning'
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
         'AMBIGUOUS_MATCH', '["learning-1","learning-2"]', 'OPEN',
         'PENDING_MANUAL_REVIEW', 1, 'CURRENT',
         '{"kind":"REVIEW_MAPPING","payload":{"email":"ada@example.com"}}'),
        ('case-stale', 'run-old', 'system-hr', '8',
         'AMBIGUOUS_MATCH', '[]', 'OPEN',
         'PENDING_MANUAL_REVIEW', 1, 'STALE',
         '{"kind":"REVIEW_MAPPING"}'),
        ('case-target-only', 'run-old', 'system-learning', 'learning-only-1',
         'TARGET_ONLY', '[]', 'OPEN',
         'UNMANAGED', 1, 'CURRENT',
         '{"kind":"CLASSIFY_TARGET",
           "payload":{"email":"target-only@example.com"}}')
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
    expect(output).toContain(
      'Source System record ID 7 \u2194 ' +
        'Destination System record ID learning-1',
    );
    expect(output).toContain(
      'Source System record ID 7 \u2194 ' +
        'Destination System record ID learning-2',
    );
    expect(output).toContain('CURRENT');
    expect(output).toContain('REVIEW_MAPPING');
    expect(output).toMatch(/Case group:\s+case-group-[a-f0-9]{16}/);
    expect(output).toContain('case-target-only');
    expect(output).toContain('Outcome:     UNMANAGED (proposed)');
    expect(output).toContain('Pairings:    (none)');
    expect(output).toContain('CLASSIFY_TARGET');
    expect(output).not.toContain('ada@example.com');
    expect(output).not.toContain('target-only@example.com');

    const json = createIo();
    expect(await runBootstrapCli(
      ['cases', '--bootstrap-run-id', 'run-old', '--json'],
      cliEnv(databasePath),
      json.io,
    )).toBe(0);
    expect(JSON.parse(json.stdout[0] ?? '{}')).toMatchObject({
      result: {
        cases: [
          {
            caseId: 'case-old',
            caseGroupId: expect.stringMatching(/^case-group-[a-f0-9]{16}$/),
            state: 'OPEN',
            reason: 'AMBIGUOUS_MATCH',
            outcome: 'PENDING_MANUAL_REVIEW',
            candidateRecordIds: ['learning-1', 'learning-2'],
            snapshotStatus: 'CURRENT',
            proposalKind: 'REVIEW_MAPPING',
            pairings: [{
              sourceSystemRecordId: '7',
              targetSystemRecordId: 'learning-1',
            }, {
              sourceSystemRecordId: '7',
              targetSystemRecordId: 'learning-2',
            }],
          },
          {
            caseId: 'case-target-only',
            caseGroupId: expect.stringMatching(/^case-group-[a-f0-9]{16}$/),
            state: 'OPEN',
            reason: 'TARGET_ONLY',
            outcome: 'UNMANAGED',
            candidateRecordIds: [],
            snapshotStatus: 'CURRENT',
            proposalKind: 'CLASSIFY_TARGET',
            pairings: [],
          },
        ],
      },
    });
  });

  it('approves an exact pairing and reports activation readiness', async () => {
    const { databasePath, database } = createFileDatabase(true);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      bootstrapRunId: 'cli-review-approval',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 21,
          employeeId: 'EMP-21',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-generated-21',
          employeeId: 'EMP-21',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'different@example.com',
        }],
      },
    });
    database.close();
    const { io, stdout, stderr } = createIo();

    const exitCode = await runBootstrapCli([
      'approve',
      '--bootstrap-run-id',
      report.bootstrapRunId,
      '--source-system-record-id',
      '21',
      '--target-system-record-id',
      'learning-generated-21',
      '--source-snapshot-id',
      report.sourcePollingRunId,
      '--target-snapshot-id',
      report.targetPollingRunId,
      '--reviewer',
      'identity-operator',
      '--reason',
      'Matched the generated record IDs in both systems.',
    ], cliEnv(databasePath), io);

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout.join('\n')).toContain(
      'Approved pairing 21 -> learning-generated-21',
    );
    expect(stdout.join('\n')).toContain('Resolved linked cases: 2');
    const statusIo = createIo();
    expect(await runBootstrapCli(
      ['status', '--bootstrap-run-id', report.bootstrapRunId],
      cliEnv(databasePath),
      statusIo.io,
    )).toBe(0);
    expect(statusIo.stdout.join('\n')).toContain('AWAITING_ACTIVATION');
  });

  it('approves all eligible proposals and explains the remaining review work',
    async () => {
      const { databasePath, database } = createFileDatabase();
      database.exec(`
        INSERT INTO sync_bootstrap_runs (
          id, process_name, source_system_id, target_system_id, entity_id,
          sync_run_id, source_polling_run_id, target_polling_run_id, status
        ) VALUES (
          'cli-approve-all', 'hr-employees-learning', 'system-hr',
          'system-learning', 'entity-employee', 'sync-cli-approve-all',
          'poll-source-approve-all', 'poll-target-approve-all',
          'AWAITING_REVIEW'
        );
        INSERT INTO sync_bootstrap_outcomes (
          bootstrap_run_id, system_id, external_id, outcome, reason,
          candidate_ids, evidence, proposal
        ) VALUES (
          'cli-approve-all', 'system-hr', 'employee-31', 'AUTO_MATCH',
          'EXACT_MATCH', '["learning-31"]', '{}',
          '{"kind":"APPROVE_MAPPING","sourceSystemRecordId":"employee-31","targetSystemRecordId":"learning-31"}'
        ), (
          'cli-approve-all', 'system-learning', 'learning-31', 'AUTO_MATCH',
          'EXACT_MATCH', '["employee-31"]', '{}',
          '{"kind":"APPROVE_MAPPING","sourceSystemRecordId":"employee-31","targetSystemRecordId":"learning-31"}'
        ), (
          'cli-approve-all', 'system-hr', 'employee-ambiguous',
          'PENDING_MANUAL_REVIEW', 'AMBIGUOUS',
          '["learning-a","learning-b"]', '{}',
          '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["learning-a","learning-b"]}'
        );
        INSERT INTO sync_bootstrap_review_cases (
          id, bootstrap_run_id, system_id, external_id, reason,
          candidate_ids, evidence, proposal, outcome,
          required_for_activation, snapshot_status
        ) VALUES (
          'case-ambiguous', 'cli-approve-all', 'system-hr',
          'employee-ambiguous', 'AMBIGUOUS', '["learning-a","learning-b"]',
          '{}',
          '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["learning-a","learning-b"]}',
          'PENDING_MANUAL_REVIEW', 1, 'CURRENT'
        );
      `);
      database.close();
      const { io, stdout, stderr } = createIo();

      const exitCode = await runBootstrapCli([
        'approve-all',
        '--bootstrap-run-id',
        'cli-approve-all',
        '--source-snapshot-id',
        'poll-source-approve-all',
        '--target-snapshot-id',
        'poll-target-approve-all',
        '--reviewer',
        'identity-operator',
        '--reason',
        'Accept every definite proposal.',
      ], cliEnv(databasePath), io);

      expect(exitCode).toBe(0);
      expect(stderr).toEqual([]);
      expect(stdout.join('\n')).toContain('Accepted proposal groups: 1');
      expect(stdout.join('\n')).toContain('Auto matches: 1');
      expect(stdout.join('\n')).toContain('Ambiguous skips: 1');
      expect(stdout.join('\n')).toContain(
        'Previously decided and ambiguous proposal groups remain unchanged.',
      );
      expect(stdout.join('\n')).toContain(
        'Unresolved cases still require individual review before activation.',
      );

      const unexpectedConfirm = createIo();
      expect(await runBootstrapCli([
        'approve-all',
        '--bootstrap-run-id',
        'cli-approve-all',
        '--source-snapshot-id',
        'poll-source-approve-all',
        '--target-snapshot-id',
        'poll-target-approve-all',
        '--reviewer',
        'identity-operator',
        '--reason',
        'Confirmation is not part of bulk acceptance.',
        '--confirm',
        '--json',
      ], cliEnv(databasePath), unexpectedConfirm.io)).toBe(1);
      expect(JSON.parse(unexpectedConfirm.stderr[0] ?? '{}')).toMatchObject({
        ok: false,
        command: 'bootstrap approve-all',
        failure: 'INVALID_COMMAND',
        error: expect.stringContaining('does not accept --confirm'),
      });

      const repeated = createIo();
      expect(await runBootstrapCli([
        'approve-all',
        '--bootstrap-run-id',
        'cli-approve-all',
        '--source-snapshot-id',
        'poll-source-approve-all',
        '--target-snapshot-id',
        'poll-target-approve-all',
        '--reviewer',
        'second-operator',
        '--reason',
        'Repeat bulk acceptance after inspection.',
        '--json',
      ], cliEnv(databasePath), repeated.io)).toBe(0);
      expect(JSON.parse(repeated.stdout[0] ?? '{}')).toMatchObject({
        ok: true,
        command: 'bootstrap approve-all',
        processName: 'hr-employees-learning',
        result: {
          reviewer: 'second-operator',
          acceptedProposalGroupCount: 0,
          acceptedCounts: {
            autoMatches: 0,
            plannedCreates: 0,
            oneCandidateMappings: 0,
            unmanaged: 0,
          },
          userDecidedSkipCount: 1,
          ambiguousSkipCount: 1,
          after: {
            status: {
              bootstrapRunId: 'cli-approve-all',
              phase: 'AWAITING_REVIEW',
            },
            cases: {
              bootstrapRunId: 'cli-approve-all',
            },
          },
        },
      });
    });

  it('rejects bulk acceptance with stale evidence as no partial success',
    async () => {
      const { databasePath, database } = createFileDatabase();
      insertBootstrapRun(database, {
        id: 'cli-approve-all-stale',
        sourcePollingRunId: 'current-source',
        targetPollingRunId: 'current-target',
      });
      database.close();
      const { io, stdout, stderr } = createIo();

      const exitCode = await runBootstrapCli([
        'approve-all',
        '--bootstrap-run-id',
        'cli-approve-all-stale',
        '--source-snapshot-id',
        'displayed-source',
        '--target-snapshot-id',
        'current-target',
        '--reviewer',
        'identity-operator',
        '--reason',
        'Accept the displayed snapshot pair.',
        '--json',
      ], cliEnv(databasePath), io);

      expect(exitCode).toBe(1);
      expect(stdout).toEqual([]);
      expect(JSON.parse(stderr[0] ?? '{}')).toMatchObject({
        ok: false,
        command: 'bootstrap approve-all',
        failure: 'STALE_EVIDENCE',
        error: expect.stringContaining('snapshot versions do not match'),
      });
      expect(stderr[0]).not.toContain('"result"');
    });

  it('applies reviewed snapshots through the operator activation path', async () => {
    const { databasePath, database } = createFileDatabase(true);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      bootstrapRunId: 'cli-apply',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 21,
          employeeId: 'EMP-21',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-generated-21',
          employeeId: 'EMP-21',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'different@example.com',
        }],
      },
    });
    database.close();
    const applyArguments = [
      'apply',
      '--bootstrap-run-id',
      report.bootstrapRunId,
      '--source-snapshot-id',
      report.sourcePollingRunId,
      '--target-snapshot-id',
      report.targetPollingRunId,
      '--maximum-snapshot-age-ms',
      '60000',
      '--reviewer',
      'release-operator',
      '--reason',
      'Approved the reviewed Employee snapshot pair.',
    ];
    const unreviewed = createIo();
    expect(await runBootstrapCli(
      [...applyArguments, '--confirm'],
      { ...cliEnv(databasePath), MOCK_OUTBOUND: 'true' },
      unreviewed.io,
    )).toBe(1);
    expect(unreviewed.stderr.join('\n'))
      .toContain('unresolved bootstrap review cases');

    const { io: reviewIo, stdout: reviewOutput } = createIo();
    expect(await runBootstrapCli([
      'approve',
      '--bootstrap-run-id',
      report.bootstrapRunId,
      '--source-system-record-id',
      '21',
      '--target-system-record-id',
      'learning-generated-21',
      '--source-snapshot-id',
      report.sourcePollingRunId,
      '--target-snapshot-id',
      report.targetPollingRunId,
      '--reviewer',
      'identity-operator',
      '--reason',
      'Verified the generated record IDs in both systems.',
    ], cliEnv(databasePath), reviewIo)).toBe(0);
    expect(reviewOutput.join('\n')).toContain('AWAITING_ACTIVATION');

    const unconfirmed = createIo();
    expect(await runBootstrapCli(
      applyArguments,
      { ...cliEnv(databasePath), MOCK_OUTBOUND: 'true' },
      unconfirmed.io,
    )).toBe(1);
    expect(unconfirmed.stderr.join('\n')).toContain('--confirm');

    const stale = createIo();
    const staleArguments = [...applyArguments];
    staleArguments[6] = 'not-the-reviewed-target-snapshot';
    expect(await runBootstrapCli([
      ...staleArguments,
      '--confirm',
    ], { ...cliEnv(databasePath), MOCK_OUTBOUND: 'true' }, stale.io)).toBe(1);
    expect(stale.stderr.join('\n'))
      .toContain('snapshot versions do not match');

    const { io, stdout, stderr } = createIo();
    expect(await runBootstrapCli(
      [...applyArguments, '--confirm'],
      { ...cliEnv(databasePath), MOCK_OUTBOUND: 'true' },
      io,
    )).toBe(0);
    expect(stderr).toEqual([]);
    const output = stdout.join('\n');
    expect(output).toContain(`Bootstrap run ${report.bootstrapRunId}`);
    expect(output).toContain(
      `Source snapshot:  ${report.sourcePollingRunId}`,
    );
    expect(output).toContain(
      `Target snapshot:  ${report.targetPollingRunId}`,
    );
    expect(output).toContain(`Trigger ID:       ${report.bootstrapRunId}`);
    expect(output).toContain('Action count:     1');
    expect(output).toContain('Bootstrap delivery: PENDING');
    expect(output).toContain('Schedule enabled: yes');
    expect(output).toContain('Next due at:      2026-01-01T00:15:00.000Z');

    const pendingStatus = createIo();
    expect(await runBootstrapCli(
      ['status', '--bootstrap-run-id', report.bootstrapRunId],
      cliEnv(databasePath),
      pendingStatus.io,
    )).toBe(0);
    const pendingOutput = pendingStatus.stdout.join('\n');
    expect(pendingOutput).toContain(
      `Trigger ID:       ${report.bootstrapRunId}`,
    );
    expect(pendingOutput).toContain('Action count:     1');
    expect(pendingOutput).toContain('PENDING: 1');
    expect(pendingOutput).toContain('PROCESSING: 0');
    expect(pendingOutput).toContain('SUCCESS: 0');
    expect(pendingOutput).toContain('FAILED: 0');
    const pendingJson = createIo();
    expect(await runBootstrapCli([
      'status',
      '--bootstrap-run-id',
      report.bootstrapRunId,
      '--json',
    ], cliEnv(databasePath), pendingJson.io)).toBe(0);
    expect(JSON.parse(pendingJson.stdout[0] ?? '{}')).toMatchObject({
      result: {
        triggerId: report.bootstrapRunId,
        actionCount: 1,
        actionCounts: {
          pending: 1,
          processing: 0,
          success: 0,
          failed: 0,
        },
        deliveryStatus: 'PENDING',
      },
    });

    const activated = new Database(databasePath);
    expect(activated.prepare(`
      SELECT status, activated_source_polling_run_id,
             activated_target_polling_run_id, delivery_status
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(report.bootstrapRunId)).toEqual({
      status: 'SUCCESS',
      activated_source_polling_run_id: report.sourcePollingRunId,
      activated_target_polling_run_id: report.targetPollingRunId,
      delivery_status: 'PENDING',
    });
    expect(activated.prepare(`
      SELECT source_system, event_type, status
      FROM triggers
      WHERE id = ?
    `).get(report.bootstrapRunId)).toEqual({
      source_system: 'hr',
      event_type: 'employee-bootstrap-activated',
      status: 'processed',
    });
    expect(activated.prepare(`
      SELECT COUNT(*) AS count
      FROM actions
      WHERE transaction_id = ?
    `).get(report.bootstrapRunId)).toEqual({ count: 1 });
    expect(activated.prepare(`
      SELECT COUNT(*) AS count
      FROM mappings
      WHERE entity_id = 'entity-employee'
        AND external_id IN ('21', 'learning-generated-21')
        AND state = 'MAPPED'
    `).get()).toEqual({ count: 2 });
    activated.close();

    const deliveryDatabase = initializeDatabase(
      databasePath,
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    await new ActionDelivery(deliveryDatabase, {
      appClient: new AppDatabaseClient(
        deliveryDatabase,
        personEmployeeEntityPersistence,
      ),
      operationRegistry: createPersonEmployeeActionOperationRegistry(),
      mockOutbound: true,
      deliver: async () => ({
        status: 'success',
        externalId: 'learning-generated-21',
      }),
    }).processPending();
    expect(deliveryDatabase.prepare(`
      SELECT delivery_status
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(report.bootstrapRunId)).toEqual({ delivery_status: 'SUCCESS' });
    deliveryDatabase.close();

    const status = createIo();
    expect(await runBootstrapCli(
      ['status', '--bootstrap-run-id', report.bootstrapRunId],
      cliEnv(databasePath),
      status.io,
    )).toBe(0);
    expect(status.stdout.join('\n'))
      .toContain('Bootstrap delivery: SUCCESS');
    const successJson = createIo();
    expect(await runBootstrapCli([
      'status',
      '--bootstrap-run-id',
      report.bootstrapRunId,
      '--json',
    ], cliEnv(databasePath), successJson.io)).toBe(0);
    expect(JSON.parse(successJson.stdout[0] ?? '{}')).toMatchObject({
      result: {
        actionCounts: {
          pending: 0,
          processing: 0,
          success: 1,
          failed: 0,
        },
        deliveryStatus: 'SUCCESS',
      },
    });
    const repeated = createIo();
    expect(await runBootstrapCli(
      [...applyArguments, '--confirm'],
      cliEnv(databasePath),
      repeated.io,
    )).toBe(1);
    expect(repeated.stderr.join('\n')).toContain('cannot be activated');
  });

  it('rejects one pairing and reports every candidate decision still required', async () => {
    const { databasePath, database } = createFileDatabase(true);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      bootstrapRunId: 'cli-review-rejection',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 22,
          employeeId: 'EMP-22',
          firstName: 'Grace',
          lastName: 'Hopper',
          email: 'source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [
          {
            id: 'learning-generated-22-a',
            employeeId: 'EMP-22',
            firstName: 'Grace',
            lastName: 'Hopper',
            email: 'target-a@example.com',
          },
          {
            id: 'learning-generated-22-b',
            employeeId: 'EMP-22',
            firstName: 'Grace',
            lastName: 'Hopper',
            email: 'target-b@example.com',
          },
        ],
      },
    });
    database.close();
    const { io, stdout, stderr } = createIo();

    const exitCode = await runBootstrapCli([
      'reject',
      '--bootstrap-run-id',
      report.bootstrapRunId,
      '--source-system-record-id',
      '22',
      '--target-system-record-id',
      'learning-generated-22-a',
      '--source-snapshot-id',
      report.sourcePollingRunId,
      '--target-snapshot-id',
      report.targetPollingRunId,
      '--reviewer',
      'identity-operator',
      '--reason',
      'Candidate A belongs to a different person.',
    ], cliEnv(databasePath), io);

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    const output = stdout.join('\n');
    expect(output).toContain(
      'Rejected pairing 22 -> learning-generated-22-a',
    );
    expect(output).toContain(
      'Pairing decision required: 22 -> learning-generated-22-b',
    );
    expect(output).not.toContain(
      'Pairing decision required: 22 -> learning-generated-22-a',
    );
  });

  it('classifies a target-only record as unmanaged', async () => {
    const { databasePath, database } = createFileDatabase(true);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      bootstrapRunId: 'cli-review-classification',
      allowEmptySnapshot: true,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-only-23',
          employeeId: 'EMP-23',
          firstName: 'Target',
          lastName: 'Only',
          email: 'target-only@example.com',
        }],
      },
    });
    database.close();
    const { io, stdout, stderr } = createIo();

    const exitCode = await runBootstrapCli([
      'classify',
      '--bootstrap-run-id',
      report.bootstrapRunId,
      '--target-system-record-id',
      'learning-only-23',
      '--classification',
      'UNMANAGED',
      '--source-snapshot-id',
      report.sourcePollingRunId,
      '--target-snapshot-id',
      report.targetPollingRunId,
      '--reviewer',
      'ownership-operator',
      '--reason',
      'The target-only record is not owned by this process.',
    ], cliEnv(databasePath), io);

    expect(exitCode).toBe(0);
    expect(stderr).toEqual([]);
    const output = stdout.join('\n');
    expect(output).toContain(
      'Classified target-only record learning-only-23 as UNMANAGED',
    );
    expect(output).toContain('AWAITING_ACTIVATION');
    expect(output).not.toContain('UNMANAGED (proposed)');
  });

  it('rejects a review decision made against stale snapshots', async () => {
    const { databasePath, database } = createFileDatabase(true);
    const initial = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      bootstrapRunId: 'cli-review-stale',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 24,
          employeeId: 'EMP-24',
          firstName: 'Stale',
          lastName: 'Review',
          email: 'source@example.com',
          department: 'Sales',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-generated-24',
          employeeId: 'EMP-24',
          firstName: 'Stale',
          lastName: 'Review',
          email: 'different@example.com',
        }],
      },
    });
    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'BOOTSTRAPPING', completed_at = NULL
      WHERE id = ?
    `).run(initial.bootstrapRunId);
    const refreshed = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      bootstrapRunId: initial.bootstrapRunId,
      syncRunId: 'cli-review-stale-refresh',
      refreshSnapshot: 'source',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 24,
          employeeId: 'EMP-24',
          firstName: 'Stale',
          lastName: 'Review',
          email: 'source@example.com',
          department: 'Engineering',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => {
          throw new Error('target should not be repolled');
        },
      },
    });
    database.close();
    const { io, stdout, stderr } = createIo();

    const exitCode = await runBootstrapCli([
      'approve',
      '--bootstrap-run-id',
      initial.bootstrapRunId,
      '--source-system-record-id',
      '24',
      '--target-system-record-id',
      'learning-generated-24',
      '--source-snapshot-id',
      initial.sourcePollingRunId,
      '--target-snapshot-id',
      initial.targetPollingRunId,
      '--reviewer',
      'identity-operator',
      '--reason',
      'Approved the previously displayed snapshots.',
    ], cliEnv(databasePath), io);

    expect(refreshed.sourcePollingRunId).not.toBe(initial.sourcePollingRunId);
    expect(exitCode).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr.join('\n')).toContain('snapshot versions do not match');
  });

  it('rejects review work submitted from a stale inspection revision', async () => {
    const { databasePath, database } = createFileDatabase(true);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      bootstrapRunId: 'cli-review-stale-revision',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 25,
          employeeId: 'EMP-25',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-generated-25',
          employeeId: 'EMP-25',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'different@example.com',
        }],
      },
    });
    database.close();

    const inspection = createIo();
    expect(await runBootstrapCli([
      'status',
      '--bootstrap-run-id',
      report.bootstrapRunId,
    ], cliEnv(databasePath), inspection.io)).toBe(0);
    const revision = inspection.stdout.join('\n')
      .match(/Revision:\s+(\S+)/)?.[1];
    expect(revision).toEqual(expect.any(String));

    const command = [
      'approve',
      '--bootstrap-run-id',
      report.bootstrapRunId,
      '--source-system-record-id',
      '25',
      '--target-system-record-id',
      'learning-generated-25',
      '--source-snapshot-id',
      report.sourcePollingRunId,
      '--target-snapshot-id',
      report.targetPollingRunId,
      '--reviewer',
      'identity-operator',
      '--reason',
      'Matched the generated record IDs.',
      '--revision',
      revision!,
    ];
    const first = createIo();
    expect(await runBootstrapCli(
      command,
      cliEnv(databasePath),
      first.io,
    )).toBe(0);

    const stale = createIo();
    expect(await runBootstrapCli(
      command,
      cliEnv(databasePath),
      stale.io,
    )).toBe(1);
    expect(stale.stderr.join('\n')).toContain('stale revision');

    const staleApply = createIo();
    expect(await runBootstrapCli([
      'apply',
      '--bootstrap-run-id',
      report.bootstrapRunId,
      '--source-snapshot-id',
      report.sourcePollingRunId,
      '--target-snapshot-id',
      report.targetPollingRunId,
      '--maximum-snapshot-age-ms',
      '60000',
      '--reviewer',
      'release-operator',
      '--reason',
      'Apply the inspected review state.',
      '--revision',
      revision!,
      '--confirm',
    ], cliEnv(databasePath), staleApply.io)).toBe(1);
    expect(staleApply.stderr.join('\n')).toContain('stale revision');
  });

  it('rejects blank review identity or reasons before persistence', async () => {
    const { databasePath, database } = createFileDatabase(true);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      bootstrapRunId: 'cli-review-required-fields',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 25,
          employeeId: 'EMP-25',
          firstName: 'Required',
          lastName: 'Review',
          email: 'source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-generated-25',
          employeeId: 'EMP-25',
          firstName: 'Required',
          lastName: 'Review',
          email: 'different@example.com',
        }],
      },
    });
    database.close();
    const common = [
      'approve',
      '--bootstrap-run-id',
      report.bootstrapRunId,
      '--source-system-record-id',
      '25',
      '--target-system-record-id',
      'learning-generated-25',
      '--source-snapshot-id',
      report.sourcePollingRunId,
      '--target-snapshot-id',
      report.targetPollingRunId,
    ];

    const missingReviewer = createIo();
    expect(await runBootstrapCli([
      ...common,
      '--reviewer',
      '   ',
      '--reason',
      'Identity was checked.',
    ], cliEnv(databasePath), missingReviewer.io)).toBe(1);
    expect(missingReviewer.stderr.join('\n'))
      .toContain('requires a reviewer and reason');

    const missingReason = createIo();
    expect(await runBootstrapCli([
      ...common,
      '--reviewer',
      'identity-operator',
      '--reason',
      '   ',
    ], cliEnv(databasePath), missingReason.io)).toBe(1);
    expect(missingReason.stderr.join('\n'))
      .toContain('requires a reviewer and reason');

    const status = createIo();
    expect(await runBootstrapCli(
      ['status', '--bootstrap-run-id', report.bootstrapRunId],
      cliEnv(databasePath),
      status.io,
    )).toBe(0);
    expect(status.stdout.join('\n')).toContain('AWAITING_REVIEW');
  });

  it('rejects a pairing that is not a current review candidate', async () => {
    const { databasePath, database } = createFileDatabase(true);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      bootstrapRunId: 'cli-review-invalid-pairing',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 26,
          employeeId: 'EMP-26',
          firstName: 'Invalid',
          lastName: 'Pairing',
          email: 'source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-generated-26',
          employeeId: 'EMP-26',
          firstName: 'Invalid',
          lastName: 'Pairing',
          email: 'different@example.com',
        }],
      },
    });
    database.close();
    const { io, stdout, stderr } = createIo();

    const exitCode = await runBootstrapCli([
      'approve',
      '--bootstrap-run-id',
      report.bootstrapRunId,
      '--source-system-record-id',
      '26',
      '--target-system-record-id',
      'not-a-current-candidate',
      '--source-snapshot-id',
      report.sourcePollingRunId,
      '--target-snapshot-id',
      report.targetPollingRunId,
      '--reviewer',
      'identity-operator',
      '--reason',
      'The supplied target is not valid.',
    ], cliEnv(databasePath), io);

    expect(exitCode).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr.join('\n'))
      .toContain('is not a current review pairing');
  });

  it('refreshes source and target snapshots with retained opposites', async () => {
    const { databasePath, database } = createFileDatabase(true);
    insertBootstrapRun(database, {
      id: 'historical-bootstrap',
      status: 'FAILED',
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
    await authorizeReplacementBootstrap(
      database,
      'cli-refresh',
      'cli-refresh-initial',
    );
    const initial = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      bootstrapRunId: 'cli-refresh',
      syncRunId: 'cli-refresh-initial',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 9,
          employeeId: 'EMP-9',
          firstName: 'Lin',
          lastName: 'Chen',
          email: 'hr@example.com',
          department: 'Sales',
        }],
      }),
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
    await approveBootstrapMapping(database, {
      bootstrapRunId: initial.bootstrapRunId,
      expectedSourcePollingRunId: initial.sourcePollingRunId,
      expectedTargetPollingRunId: initial.targetPollingRunId,
      sourceSystemRecordId: '9',
      targetSystemRecordId: 'learning-generated-9',
      reviewer: 'operator',
      reason: 'Identity verified.',
    });
    await classifyBootstrapTargetOnly(database, {
      bootstrapRunId: initial.bootstrapRunId,
      expectedSourcePollingRunId: initial.sourcePollingRunId,
      expectedTargetPollingRunId: initial.targetPollingRunId,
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

    const staleIo = createIo();
    expect(await runBootstrapCli([
      'refresh',
      '--source',
      '--revision',
      'stale-refresh-revision',
    ], {
      ...cliEnv(databasePath),
      HR_CONNECTION_TYPE: 'sqlite',
      HR_CONNECTION_STRING: hrPath,
      LEARNING_CONNECTION_TYPE: 'sqlite',
      LEARNING_CONNECTION_STRING: learningPath,
      MOCK_OUTBOUND: 'false',
    }, staleIo.io)).toBe(1);
    expect(staleIo.stdout).toEqual([]);
    expect(staleIo.stderr.join('\n')).toContain('stale revision');

    const exitCode = await runBootstrapCli(['refresh', '--source'], {
      ...cliEnv(databasePath),
      HR_CONNECTION_TYPE: 'sqlite',
      HR_CONNECTION_STRING: hrPath,
      LEARNING_CONNECTION_TYPE: 'sqlite',
      LEARNING_CONNECTION_STRING: learningPath,
      MOCK_OUTBOUND: 'false',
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

  it('preserves semantic failure tags in JSON output', async () => {
    const { databasePath, database } = createFileDatabase();
    database.close();
    const { io, stdout, stderr } = createIo();

    const exitCode = await runBootstrapCli(
      ['status', '--json'],
      cliEnv(databasePath),
      io,
    );

    expect(exitCode).toBe(1);
    expect(stdout).toEqual([]);
    expect(JSON.parse(stderr[0] ?? '{}')).toMatchObject({
      ok: false,
      command: 'bootstrap status',
      failure: 'MISSING_RUN',
    });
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

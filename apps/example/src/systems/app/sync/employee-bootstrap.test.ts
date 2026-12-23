// SPDX-License-Identifier: Apache-2.0
import { createHrEmployeePollingDriverFixture } from '../../../../test/fixtures/hr-employee-polling-driver.js';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseConnection } from '../../../../../../packages/engine/src/persistence/database.js';
import {
  createSqliteAsyncAppPersistence,
  initializeDatabase,
} from '../../../../../../packages/engine/src/persistence/database.js';
import { SyncScheduleService } from '../../../../../../packages/engine/src/sync/schedule.js';
import {
  createLocalSyncBootstrapOperatorPersistenceGateway,
  SyncBootstrapOperatorService,
} from '../../../../../../packages/engine/src/sync/bootstrap-operator.js';
import { personEmployeeEntityPersistence } from '../entity-persistence.js';
import {
  getPersonEmployeeRegistry,
} from '../../contracts/person-employee.registry.js';
import {
  activateEmployeeBootstrap,
  createEmployeeBootstrapActivationContribution,
  runEmployeeBootstrap,
} from './employee-bootstrap.js';
import { processSyncBootstrap } from '../../bootstrap-process.js';
import {
  pollHrEmployees,
} from '../../hr/sync/employee-polling.js';

describe('employee Sync Bootstrap', () => {
  const databases: DatabaseConnection[] = [];
  const directories: string[] = [];

  afterEach(() => {
    for (const database of databases.splice(0)) {
      if (database.open) database.close();
    }
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  async function createDatabase(): Promise<DatabaseConnection> {
    const database = initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
      (context) => ({
        bootstrapActivation:
          createEmployeeBootstrapActivationContribution(context),
      }),
    );
    await createSqliteAsyncAppPersistence(database).migrate(
      personEmployeeEntityPersistence,
      getPersonEmployeeRegistry(),
    );
    databases.push(database);
    return database;
  }

  async function authorizeWaitingBootstrap(
    database: DatabaseConnection,
  ): Promise<{
    bootstrapRunId: string;
    syncRunId: string;
  }> {
    const inspection = database.sync.inspectBootstrap({
      processName: 'hr-employees-learning',
    });
    const outcome = await new SyncBootstrapOperatorService(
      createLocalSyncBootstrapOperatorPersistenceGateway(database.sync),
    ).execute({
      kind: 'START',
      processName: 'hr-employees-learning',
      bootstrapRunId: inspection.bootstrapRunId,
      expectedRevision: inspection.revision,
    });
    if (!outcome.ok) throw outcome.error;
    return {
      bootstrapRunId: inspection.bootstrapRunId,
      syncRunId: inspection.syncRunId,
    };
  }

  it('runs Bootstrap through a ready HR polling source', async () => {
    const database = await createDatabase();
    const poll = vi.fn(async (context) => pollHrEmployees({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          employeeId: 'EMP-READY',
          firstName: 'Ready',
          lastName: 'Source',
          email: 'ready@example.com',
        }],
      }),
      ...context,
    }));

    await runEmployeeBootstrap({
      appDatabase: database,
      hrEmployeePollingSource: { poll },
      learningEmployeeSource: {
        listEmployees: () => [],
      },
      syncRunId: 'bootstrap-ready-source',
      allowEmptySnapshot: true,
      preserveMappings: true,
    });

    expect(poll).toHaveBeenCalledWith({
      syncRunId: 'bootstrap-ready-source',
      allowEmptySnapshot: true,
      preserveMappings: true,
    });
  });

  it('executes startup and completion through the Sync command module', async () => {
    const database = await createDatabase();
    const begin = vi.spyOn(database.sync, 'beginBootstrap');
    const complete = vi.spyOn(database.sync, 'completeBootstrap');

    const report = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      },
    });

    expect(database.sync.inspectBootstrap({
      processName: 'hr-employees-learning',
      bootstrapRunId: report.bootstrapRunId,
    })).toMatchObject({
      phase: 'AWAITING_ACTIVATION',
      sourceSnapshotId: report.sourcePollingRunId,
      targetSnapshotId: report.targetPollingRunId,
    });
    expect(begin).toHaveBeenCalledWith(expect.objectContaining({
      bootstrapRunId: report.bootstrapRunId,
    }));
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({
      bootstrapRunId: report.bootstrapRunId,
    }));
  });

  it('persists a dry-run report and blocks normal claims', async () => {
    const database = await createDatabase();
    const schedules = new SyncScheduleService(database);
    const scheduleDefinition = {
      processName: 'hr-employees-learning',
      sourceSystem: 'hr',
      bootstrapPolicy: 'required-once' as const,
      recurrence: { type: 'daily' as const, localTime: '01:00' },
      timeZone: 'UTC',
    };
    schedules.register(
      scheduleDefinition,
      new Date('2026-01-10T00:00:00.000Z'),
    );

    const report = await runEmployeeBootstrap({
      appDatabase: database,
      ...(await authorizeWaitingBootstrap(database)),
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          {
            id: 1,
            employeeId: 'EMP-1',
            firstName: 'Ada',
            lastName: 'Lovelace',
            email: 'ada@example.com',
          },
          {
            id: 2,
            employeeId: 'EMP-2',
            firstName: 'Grace',
            lastName: 'Hopper',
            email: 'grace@example.com',
          },
          {
            id: 3,
            employeeId: 'EMP-3',
            firstName: 'Missing email',
            lastName: 'Candidate',
          },
        ],
      }),
      learningEmployeeSource: {
        listEmployees: () => [
          {
            id: 'learning-1',
            employeeId: 'emp-1',
            firstName: 'Ada',
            lastName: 'Lovelace',
            email: 'ada@example.com',
          },
          {
            id: 'learning-unmanaged',
            firstName: 'Other',
            lastName: 'Person',
            email: 'other@example.com',
          },
        ],
      },
      syncRunId: 'bootstrap-snapshots',
      contractRegistry: getPersonEmployeeRegistry(),
    });

    expect(report.records).toEqual(expect.arrayContaining([
      {
        systemId: 'system-hr',
        externalId: '1',
        outcome: 'AUTO_MATCH',
        reason: 'UNIQUE_FULL_MATCH',
        candidateIds: ['learning-1'],
      },
      {
        systemId: 'system-hr',
        externalId: '2',
        outcome: 'PLANNED_CREATE',
        reason: 'SOURCE_ONLY',
        candidateIds: [],
      },
      {
        systemId: 'system-hr',
        externalId: '3',
        outcome: 'PENDING_MANUAL_REVIEW',
        reason: 'TARGET_CONTRACT_INVALID',
        candidateIds: [],
      },
      {
        systemId: 'system-learning',
        externalId: 'learning-1',
        outcome: 'AUTO_MATCH',
        reason: 'UNIQUE_FULL_MATCH',
        candidateIds: ['1'],
      },
      {
        systemId: 'system-learning',
        externalId: 'learning-unmanaged',
        outcome: 'UNMANAGED',
        reason: 'TARGET_ONLY',
        candidateIds: [],
      },
    ]));
    expect(report.counts).toEqual({
      total: 5,
      autoMatches: 2,
      plannedCreates: 1,
      unmanaged: 1,
      pendingManualReview: 1,
    });
    expect(database.prepare(
      'SELECT COUNT(*) AS count FROM actions',
    ).get()).toEqual({ count: 0 });
    expect(database.prepare(
      'SELECT COUNT(*) AS count FROM desired_projections',
    ).get()).toEqual({ count: 0 });
    expect(database.prepare(
      'SELECT COUNT(*) AS count FROM people',
    ).get()).toEqual({ count: 0 });
    expect(database.prepare(
      'SELECT COUNT(*) AS count FROM employees',
    ).get()).toEqual({ count: 0 });
    expect(database.prepare(
      'SELECT COUNT(*) AS count FROM mappings',
    ).get()).toEqual({ count: 0 });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_logs
      WHERE polling_run_id IN (?, ?)
    `).get(
      report.sourcePollingRunId,
      report.targetPollingRunId,
    )).toEqual({ count: 5 });
    await expect(schedules.advance(scheduleDefinition, {
      owner: 'normal-worker',
      now: new Date('2026-01-10T02:00:00.000Z'),
      processClaim: vi.fn(),
    })).resolves.toEqual({
      status: 'BOOTSTRAP_GATED',
      processName: 'hr-employees-learning',
    });
    expect(database.sync.inspectSyncSchedule({
      processName: 'hr-employees-learning',
    }).enabled).toBe(false);
    expect(database.prepare(`
      SELECT status, report
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(report.bootstrapRunId)).toEqual({
      status: 'AWAITING_REVIEW',
      report: JSON.stringify(report),
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_bootstrap_review_cases
    `).get()).toEqual({ count: 2 });
  });

  it('requires both complete snapshots before reconciliation', async () => {
    const database = await createDatabase();
    const fail = vi.spyOn(database.sync, 'failBootstrap');

    await expect(runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: async () => {
          throw new Error('Learning page 2 unavailable');
        },
      },
      contractRegistry: getPersonEmployeeRegistry(),
    })).rejects.toThrow(
      'Employee Sync Bootstrap failed: ' +
        'Learning employee polling failed: Learning page 2 unavailable',
    );

    expect(database.prepare(`
      SELECT status, error_message
      FROM sync_bootstrap_runs
    `).get()).toEqual({
      status: 'FAILED',
      error_message:
        'Learning employee polling failed: Learning page 2 unavailable',
    });
    expect(database.prepare(
      'SELECT COUNT(*) AS count FROM reconciliation_runs',
    ).get()).toEqual({ count: 0 });
    expect(database.prepare(
      'SELECT COUNT(*) AS count FROM actions',
    ).get()).toEqual({ count: 0 });
    expect(fail).toHaveBeenCalledWith(expect.objectContaining({
      message:
        'Learning employee polling failed: Learning page 2 unavailable',
    }));
  });

  it('normalizes nullable optional fields from a Learning snapshot', async () => {
    const database = await createDatabase();

    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-nullable',
          employeeId: null,
          email: 'nullable@example.com',
          firstName: 'Nullable',
          lastName: 'Employee',
          department: null,
          startDate: null,
          managerId: null,
        }],
      },
      allowEmptySnapshot: true,
      contractRegistry: getPersonEmployeeRegistry(),
    });

    expect(report.records).toContainEqual({
      systemId: 'system-learning',
      externalId: 'learning-nullable',
      outcome: 'UNMANAGED',
      reason: 'TARGET_ONLY',
      candidateIds: [],
    });
    const targetLog = database.prepare(`
      SELECT transfer_projection
      FROM sync_logs
      WHERE polling_run_id = ?
        AND system_id = 'system-learning'
    `).get(report.targetPollingRunId) as {
      transfer_projection: string;
    };
    expect(JSON.parse(targetLog.transfer_projection)).toEqual({
      email: 'nullable@example.com',
      firstName: 'Nullable',
      lastName: 'Employee',
    });
  });

  it('persists generated record evidence and proposals for operator review', async () => {
    const database = await createDatabase();

    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 101,
          employeeId: 'EMP-101',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'hr@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [
          {
            id: 'learning-generated-7',
            employeeId: 'EMP-101',
            firstName: 'Ada',
            lastName: 'Lovelace',
            email: 'target@example.com',
          },
          {
            id: 'learning-generated-unmanaged',
            firstName: 'Other',
            lastName: 'Person',
            email: 'other@example.com',
          },
        ],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });

    const reviews = database.prepare(`
      SELECT system_id, external_id, reason, evidence, proposal,
             required_for_activation
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
      ORDER BY system_id, external_id
    `).all(report.bootstrapRunId) as Array<{
      system_id: string;
      external_id: string;
      reason: string;
      evidence: string;
      proposal: string;
      required_for_activation: number;
    }>;

    expect(reviews).toHaveLength(3);
    const hrReview = reviews.find(
      ({ system_id }) => system_id === 'system-hr',
    );
    expect(hrReview).toMatchObject({
      external_id: '101',
      reason: 'MAPPING_CONFLICT',
      required_for_activation: 1,
    });
    expect(JSON.parse(hrReview!.evidence)).toMatchObject({
      systemRecordId: '101',
      normalized: {
        employeeId: 'emp-101',
        email: 'hr@example.com',
        firstName: 'ada',
        lastName: 'lovelace',
      },
      candidates: [{
        systemRecordId: 'learning-generated-7',
        systemId: 'system-learning',
        normalized: {
          employeeId: 'emp-101',
          email: 'target@example.com',
        },
      }],
    });
    expect(JSON.parse(hrReview!.proposal)).toMatchObject({
      kind: 'REVIEW_MAPPING',
      sourceSystemRecordId: '101',
      candidateSystemRecordIds: ['learning-generated-7'],
      mappingKey: 'System Record ID',
    });

    const learningOnly = reviews.find(
      ({ external_id }) => external_id === 'learning-generated-unmanaged',
    );
    expect(learningOnly).toMatchObject({
      system_id: 'system-learning',
      required_for_activation: 1,
    });
    expect(JSON.parse(learningOnly!.proposal)).toMatchObject({
      kind: 'CLASSIFY_TARGET',
      classification: 'UNMANAGED',
      stale: true,
      staleLabel: 'LAST_OBSERVED_CANDIDATE_EVIDENCE',
    });
  });

  it('reviews duplicate and ambiguous candidates without Actions', async () => {
    const database = await createDatabase();

    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          {
            id: 1,
            employeeId: 'DUP-1',
            firstName: 'Ada',
            lastName: 'Lovelace',
          },
          {
            id: 2,
            employeeId: 'dup-1',
            firstName: 'Augusta',
            lastName: 'Lovelace',
          },
          {
            id: 3,
            employeeId: 'EMP-3',
            firstName: 'Grace',
            lastName: 'Hopper',
            email: 'shared@example.com',
          },
        ],
      }),
      learningEmployeeSource: {
        listEmployees: () => [
          {
            id: 'learning-duplicate-a',
            employeeId: 'dup-1',
            firstName: 'Ada',
            lastName: 'Lovelace',
          },
          {
            id: 'learning-duplicate-b',
            employeeId: 'DUP-1',
            firstName: 'Augusta',
            lastName: 'Lovelace',
          },
          {
            id: 'learning-a',
            firstName: 'Grace',
            lastName: 'Hopper',
            email: 'shared@example.com',
          },
          {
            id: 'learning-b',
            firstName: 'Grace',
            lastName: 'Hopper',
            email: 'shared@example.com',
          },
        ],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });

    expect(report.counts).toMatchObject({
      total: 7,
      autoMatches: 0,
      plannedCreates: 0,
      unmanaged: 0,
      pendingManualReview: 7,
    });
    expect(report.records.every(
      ({ reason }) => [
        'DUPLICATE_IDENTITY_EVIDENCE',
        'AMBIGUOUS_MATCH',
      ].includes(reason),
    )).toBe(true);
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_bootstrap_review_cases
    `).get()).toEqual({ count: 7 });
    expect(database.prepare(
      'SELECT COUNT(*) AS count FROM actions',
    ).get()).toEqual({ count: 0 });
  });

  it('reviews a two-to-one candidate component as ambiguous', async () => {
    const database = await createDatabase();

    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          { id: 1, employeeId: 'EMP-1' },
          {
            id: 2,
            firstName: 'Grace',
            lastName: 'Hopper',
            email: 'shared@example.com',
          },
        ],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-1',
          employeeId: 'emp-1',
          firstName: 'Grace',
          lastName: 'Hopper',
          email: 'shared@example.com',
        }],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });

    expect(report.records).toHaveLength(3);
    expect(report.records.map(({ outcome, reason }) => ({
      outcome,
      reason,
    }))).toEqual([
      { outcome: 'PENDING_MANUAL_REVIEW', reason: 'AMBIGUOUS_MATCH' },
      { outcome: 'PENDING_MANUAL_REVIEW', reason: 'AMBIGUOUS_MATCH' },
      { outcome: 'PENDING_MANUAL_REVIEW', reason: 'AMBIGUOUS_MATCH' },
    ]);
  });

  it('reports pinned mapping evidence that later conflicts', async () => {
    const database = await createDatabase();
    const options = {
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          employeeId: 'EMP-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-1',
          employeeId: 'emp-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      },
    };
    await runEmployeeBootstrap(options);
    database.exec(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES
        (
          'mapping-bootstrap-hr',
          'entity-employee',
          'system-hr',
          'bootstrap-canonical',
          '1',
          'MAPPED'
        ),
        (
          'mapping-bootstrap-learning',
          'entity-employee',
          'system-learning',
          'bootstrap-canonical',
          'learning-1',
          'MAPPED'
        )
    `);
    database.prepare(`
        UPDATE sync_bootstrap_runs
        SET status = 'FAILED',
            completed_at = CURRENT_TIMESTAMP
        WHERE process_name = 'hr-employees-learning'
    `).run();

    const replacement = await runEmployeeBootstrap({
      ...options,
      skipWhenIneligible: true,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          employeeId: 'EMP-1-CHANGED',
          firstName: 'New',
          lastName: 'Source',
          email: 'new-source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-1',
          employeeId: 'EMP-1-TARGET',
          firstName: 'Other',
          lastName: 'Target',
          email: 'other-target@example.com',
        }],
      },
    });
    expect(replacement).toBeUndefined();
    const authorized = await authorizeWaitingBootstrap(database);
    const report = await runEmployeeBootstrap({
      ...options,
      ...authorized,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          employeeId: 'EMP-1-CHANGED',
          firstName: 'New',
          lastName: 'Source',
          email: 'new-source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-1',
          employeeId: 'EMP-1-TARGET',
          firstName: 'Other',
          lastName: 'Target',
          email: 'other-target@example.com',
        }],
      },
    });

    expect(report.records).toEqual([
      {
        systemId: 'system-hr',
        externalId: '1',
        outcome: 'PENDING_MANUAL_REVIEW',
        reason: 'MAPPING_CONFLICT',
        candidateIds: ['learning-1'],
      },
      {
        systemId: 'system-learning',
        externalId: 'learning-1',
        outcome: 'PENDING_MANUAL_REVIEW',
        reason: 'MAPPING_CONFLICT',
        candidateIds: ['1'],
      },
    ]);
    expect(database.prepare(`
      SELECT id, external_id, internal_id, state
      FROM mappings
      ORDER BY id
    `).all()).toEqual([
      {
        id: 'mapping-bootstrap-hr',
        external_id: '1',
        internal_id: 'bootstrap-canonical',
        state: 'MAPPED',
      },
      {
        id: 'mapping-bootstrap-learning',
        external_id: 'learning-1',
        internal_id: 'bootstrap-canonical',
        state: 'MAPPED',
      },
    ]);
  });

  it('does not replace a pinned target mapping with a new HR row', async () => {
    const database = await createDatabase();
    database.exec(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES
        (
          'mapping-old-hr',
          'entity-employee',
          'system-hr',
          'canonical-old',
          '1',
          'MAPPED'
        ),
        (
          'mapping-pinned-learning',
          'entity-employee',
          'system-learning',
          'canonical-old',
          'learning-1',
          'MAPPED'
        );
    `);

    const report = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 2,
          employeeId: 'EMP-2',
          firstName: 'New',
          lastName: 'Employee',
          email: 'new@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-1',
          employeeId: 'emp-2',
          firstName: 'New',
          lastName: 'Employee',
          email: 'new@example.com',
        }],
      },
    });

    expect(report.records.every(
      ({ outcome, reason }) =>
        outcome === 'PENDING_MANUAL_REVIEW' &&
        reason === 'MAPPING_CONFLICT',
    )).toBe(true);
    expect(database.prepare(`
      SELECT id, external_id, state
      FROM mappings
      WHERE internal_id = 'canonical-old'
      ORDER BY id
    `).all()).toEqual([
      {
        id: 'mapping-old-hr',
        external_id: '1',
        state: 'MAPPED',
      },
      {
        id: 'mapping-pinned-learning',
        external_id: 'learning-1',
        state: 'MAPPED',
      },
    ]);
  });

  it('reuses exact snapshots when a bootstrap occurrence is retried', async () => {
    const database = await createDatabase();
    const options = {
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      syncRunId: 'retryable-bootstrap-sync',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      },
    };

    const first = await runEmployeeBootstrap(options);
    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'BOOTSTRAPPING',
          completed_at = NULL
      WHERE id = ?
    `).run(first.bootstrapRunId);
    const retried = await runEmployeeBootstrap({
      ...options,
      bootstrapRunId: first.bootstrapRunId,
      syncRunId: first.syncRunId,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => {
          throw new Error('HR source is unavailable during retry');
        },
      }),
      learningEmployeeSource: {
        listEmployees: () => {
          throw new Error('Learning source is unavailable during retry');
        },
      },
    });

    expect(retried.records).toEqual(first.records);
    expect(retried.counts).toEqual(first.counts);
    expect(retried.sourcePollingRunId).toBe(first.sourcePollingRunId);
    expect(retried.targetPollingRunId).toBe(first.targetPollingRunId);
  });

  it('reuses completed empty snapshots without repolling sources', async () => {
    const database = await createDatabase();
    const options = {
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      allowEmptySnapshot: true,
      syncRunId: 'empty-bootstrap-sync',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [],
      }),
      learningEmployeeSource: {
        listEmployees: () => [],
      },
    };

    const first = await runEmployeeBootstrap(options);
    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'BOOTSTRAPPING',
          completed_at = NULL
      WHERE id = ?
    `).run(first.bootstrapRunId);
    const retried = await runEmployeeBootstrap({
      ...options,
      bootstrapRunId: first.bootstrapRunId,
      syncRunId: first.syncRunId,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => {
          throw new Error('HR source is unavailable during empty retry');
        },
      }),
      learningEmployeeSource: {
        listEmployees: () => {
          throw new Error(
            'Learning source is unavailable during empty retry',
          );
        },
      },
    });

    expect(first.records).toEqual([]);
    expect(retried.records).toEqual([]);
    expect(retried.sourcePollingRunId).toBe(first.sourcePollingRunId);
    expect(retried.targetPollingRunId).toBe(first.targetPollingRunId);
  });

  it('blocks a schedule registered after bootstrap has started', async () => {
    const database = await createDatabase();
    await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          {
            id: 1,
            firstName: 'Ada',
            lastName: 'Lovelace',
            email: 'ada@example.com',
          },
          {
            id: 2,
            firstName: 'Needs',
            lastName: 'Review',
          },
        ],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      },
    });
    const schedules = new SyncScheduleService(database);
    const scheduleDefinition = {
      processName: 'hr-employees-learning',
      sourceSystem: 'hr',
      bootstrapPolicy: 'required-once' as const,
      recurrence: { type: 'hourly' as const, minute: 0 },
      timeZone: 'UTC',
    };
    schedules.register(
      scheduleDefinition,
      new Date('2026-01-10T10:30:00.000Z'),
    );

    expect(database.sync.inspectSyncSchedule({
      processName: 'hr-employees-learning',
    }).enabled).toBe(false);
    await expect(schedules.advance(scheduleDefinition, {
      owner: 'worker',
      now: new Date('2026-01-10T12:00:00.000Z'),
      processClaim: vi.fn(),
    })).resolves.toEqual({
      status: 'BOOTSTRAP_GATED',
      processName: 'hr-employees-learning',
    });
  });

  it('preserves an operator disable after bootstrap succeeds', async () => {
    const database = await createDatabase();
    const schedules = new SyncScheduleService(database);
    schedules.register({
      processName: 'hr-employees-learning',
      sourceSystem: 'hr',
      bootstrapPolicy: 'required-once',
      recurrence: { type: 'hourly', minute: 0 },
      timeZone: 'UTC',
    }, new Date('2026-01-10T10:30:00.000Z'));
    database.sync.disableSyncSchedule({
      processName: 'hr-employees-learning',
    });

    await runEmployeeBootstrap({
      appDatabase: database,
      ...(await authorizeWaitingBootstrap(database)),
      contractRegistry: getPersonEmployeeRegistry(),
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      },
    });

    expect(database.sync.inspectSyncSchedule({
      processName: 'hr-employees-learning',
    }).enabled).toBe(false);
  });

  it('preserves an operator disable made during bootstrap', async () => {
    const database = await createDatabase();
    const schedules = new SyncScheduleService(database);
    schedules.register({
      processName: 'hr-employees-learning',
      sourceSystem: 'hr',
      bootstrapPolicy: 'required-once',
      recurrence: { type: 'hourly', minute: 0 },
      timeZone: 'UTC',
    }, new Date('2026-01-10T10:30:00.000Z'));
    let releaseEmployees = (
      _rows: readonly Record<string, unknown>[],
    ): void => {};
    let markSourcePollingStarted = (): void => {};
    const sourcePollingStarted = new Promise<void>((resolve) => {
      markSourcePollingStarted = resolve;
    });
    const bootstrap = runEmployeeBootstrap({
      appDatabase: database,
      ...(await authorizeWaitingBootstrap(database)),
      contractRegistry: getPersonEmployeeRegistry(),
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => new Promise((resolve) => {
          releaseEmployees = resolve;
          markSourcePollingStarted();
        }),
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      },
    });

    await sourcePollingStarted;
    database.sync.disableSyncSchedule({
      processName: 'hr-employees-learning',
    });
    releaseEmployees([{
      id: 1,
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
    }]);
    const report = await bootstrap;
    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'bootstrap-reviewer',
      reason: 'Preserve the disable made during bootstrap.',
    });

    expect(database.sync.inspectSyncSchedule({
      processName: 'hr-employees-learning',
    }).enabled).toBe(false);
  });

  it('activates through the Sync command module', async () => {
    const database = await createDatabase();
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      allowEmptySnapshot: true,
      hrPollingDriver: createHrEmployeePollingDriverFixture({ listEmployees: () => [] }),
      learningEmployeeSource: { listEmployees: () => [] },
    });
    const execute = vi.spyOn(
      database.sync,
      'executeBootstrapOperatorCommand',
    );

    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'command-operator',
      reason: 'Activate through the deep Sync command.',
    });

    expect(execute).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'ACTIVATE',
      bootstrapRunId: report.bootstrapRunId,
    }));
  });

  it('reviews partial name evidence without auto-mapping', async () => {
    const database = await createDatabase();
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          firstName: 'Ada',
          lastName: 'Lovelace',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-1',
          firstName: 'Ada',
          lastName: 'Byron',
        }],
      },
    });

    expect(report.records.map(({ outcome, reason }) => ({
      outcome,
      reason,
    }))).toEqual([
      {
        outcome: 'PENDING_MANUAL_REVIEW',
        reason: 'PARTIAL_MATCH',
      },
      {
        outcome: 'PENDING_MANUAL_REVIEW',
        reason: 'PARTIAL_MATCH',
      },
    ]);
  });

  it('normalizes numeric Learning employee IDs to the HR identity shape', async () => {
    const database = await createDatabase();
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      contractRegistry: getPersonEmployeeRegistry(),
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          employeeId: 123,
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-1',
          employeeId: 123,
        }],
      },
    });

    expect(report.records.map(({ outcome, reason }) => ({
      outcome,
      reason,
    }))).toEqual([
      { outcome: 'AUTO_MATCH', reason: 'UNIQUE_FULL_MATCH' },
      { outcome: 'AUTO_MATCH', reason: 'UNIQUE_FULL_MATCH' },
    ]);
  });

  it('runs from production system connections in the schedule worker', async () => {
    const database = await createDatabase();
    const callbackPersistence = createSqliteAsyncAppPersistence(database);
    const directory = mkdtempSync(
      path.join(tmpdir(), 'bridgekit-employee-bootstrap-'),
    );
    directories.push(directory);
    const hrPath = path.join(directory, 'hr.db');
    const learningPath = path.join(directory, 'learning.db');
    const hrDatabase = new Database(hrPath);
    hrDatabase.exec(`
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY,
        employeeId TEXT,
        firstName TEXT,
        lastName TEXT,
        email TEXT
      );
      INSERT INTO employees (
        id, employeeId, firstName, lastName, email
      ) VALUES (
        1, 'EMP-1', 'Ada', 'Lovelace', 'ada@example.com'
      );
    `);
    hrDatabase.close();
    const learningDatabase = new Database(learningPath);
    learningDatabase.exec(`
      CREATE TABLE employees (
        id TEXT PRIMARY KEY,
        employeeId TEXT,
        firstName TEXT,
        lastName TEXT,
        email TEXT
      );
      INSERT INTO employees (
        id, employeeId, firstName, lastName, email
      ) VALUES (
        'learning-1', 'emp-1', 'Ada', 'Lovelace', 'ada@example.com'
      );
    `);
    learningDatabase.close();

    const connections = {
      hr: { type: 'sqlite', connectionString: hrPath },
      learning: { type: 'sqlite', connectionString: learningPath },
    } as const;
    const schedules = new SyncScheduleService(database);
    const scheduleDefinition = {
      processName: 'hr-employees-learning',
      sourceSystem: 'hr',
      bootstrapPolicy: 'required-once' as const,
      recurrence: { type: 'hourly' as const, minute: 0 },
      timeZone: 'UTC',
    };
    schedules.register(
      scheduleDefinition,
      new Date('2026-01-10T10:30:00.000Z'),
    );
    expect(database.sync.inspectSyncSchedule({
      processName: 'hr-employees-learning',
    }).enabled).toBe(false);
    await authorizeWaitingBootstrap(database);
    await processSyncBootstrap(callbackPersistence, connections);

    const first = database.prepare(`
      SELECT id, sync_run_id, status, report
      FROM sync_bootstrap_runs
      WHERE process_name = 'hr-employees-learning'
    `).get() as {
      id: string;
      sync_run_id: string;
      status: string;
      report: string;
    };
    expect(first).toMatchObject({
      status: 'AWAITING_ACTIVATION',
      report: expect.stringContaining('"outcome":"AUTO_MATCH"'),
    });

    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'BOOTSTRAPPING',
          completed_at = NULL
      WHERE id = ?
    `).run(first.id);
    await processSyncBootstrap(callbackPersistence, connections);

    expect(database.prepare(`
      SELECT id, sync_run_id, status
      FROM sync_bootstrap_runs
      WHERE process_name = 'hr-employees-learning'
    `).get()).toEqual({
      id: first.id,
      sync_run_id: first.sync_run_id,
      status: 'AWAITING_ACTIVATION',
    });
    expect(database.sync.inspectSyncSchedule({
      processName: 'hr-employees-learning',
    }).enabled).toBe(false);
    await expect(schedules.advance(scheduleDefinition, {
      owner: 'worker',
      now: new Date('2026-01-10T12:00:00.000Z'),
      processClaim: vi.fn(),
    })).resolves.toEqual({
      status: 'BOOTSTRAP_GATED',
      processName: 'hr-employees-learning',
    });
  });
});

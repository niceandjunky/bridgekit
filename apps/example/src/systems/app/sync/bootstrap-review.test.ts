// SPDX-License-Identifier: Apache-2.0
import { createHrEmployeePollingDriverFixture } from '../../../../test/fixtures/hr-employee-polling-driver.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { DatabaseConnection } from '../../../../../../packages/engine/src/persistence/database.js';
import {
  createSqliteAsyncAppPersistence,
  initializeDatabase,
} from '../../../../../../packages/engine/src/persistence/database.js';
import {
  createLocalSyncBootstrapOperatorPersistenceGateway,
  SyncBootstrapOperatorService,
} from '../../../../../../packages/engine/src/sync/bootstrap-operator.js';
import { personEmployeeEntityPersistence } from '../entity-persistence.js';
import {
  getPersonEmployeeRegistry,
} from '../../contracts/person-employee.registry.js';
import {
  activateBootstrapReview,
  approveBootstrapMapping,
  classifyBootstrapTargetOnly,
  rejectBootstrapPairing,
} from './bootstrap-review.js';
import {
  createEmployeeBootstrapActivationContribution,
  runEmployeeBootstrap,
} from './employee-bootstrap.js';

describe('bootstrap review', () => {
  const databases: DatabaseConnection[] = [];

  afterEach(() => {
    for (const database of databases.splice(0)) {
      if (database.open) database.close();
    }
  });

  async function createDatabase(): Promise<DatabaseConnection> {
    const contributions = {};
    const database = initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
      contributions,
    );
    Object.assign(contributions, {
      bootstrapActivation:
        createEmployeeBootstrapActivationContribution(database.syncContext),
    });
    await createSqliteAsyncAppPersistence(database).migrate(
      personEmployeeEntityPersistence,
      getPersonEmployeeRegistry(),
    );
    databases.push(database);
    return database;
  }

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

  it('atomically approves an exact generated-record mapping with an audit trail', async () => {
    const database = await createDatabase();
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          employeeId: 'EMP-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'hr@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-generated-42',
          employeeId: 'EMP-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'learning@example.com',
        }],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });

    const result = await approveBootstrapMapping(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      sourceSystemRecordId: '1',
      targetSystemRecordId: 'learning-generated-42',
      reviewer: 'operator@example.com',
      reason: 'Verified the Learning generated ID in the target UI.',
    });

    expect(result).toEqual({
      resolvedCaseCount: 2,
      sourceSystemRecordId: '1',
      targetSystemRecordId: 'learning-generated-42',
      remainingPairings: [],
    });
    expect(database.prepare(`
      SELECT state, decision, reviewer, decision_reason,
             approved_source_polling_run_id,
             approved_target_polling_run_id,
             approval_valid, proposal, decided_at
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
      ORDER BY system_id
    `).all(report.bootstrapRunId)).toEqual([
      expect.objectContaining({
        state: 'RESOLVED',
        decision: 'APPROVE_MAPPING',
        reviewer: 'operator@example.com',
        decision_reason: 'Verified the Learning generated ID in the target UI.',
        approved_source_polling_run_id: report.sourcePollingRunId,
        approved_target_polling_run_id: report.targetPollingRunId,
        approval_valid: 1,
        decided_at: expect.any(String),
      }),
      expect.objectContaining({
        state: 'RESOLVED',
        decision: 'APPROVE_MAPPING',
        approval_valid: 1,
      }),
    ]);
    const cases = database.prepare(`
      SELECT proposal
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
    `).all(report.bootstrapRunId) as Array<{ proposal: string }>;
    for (const reviewCase of cases) {
      expect(JSON.parse(reviewCase.proposal)).toMatchObject({
        approvedSourceSystemRecordId: '1',
        approvedTargetSystemRecordId: 'learning-generated-42',
        mappingKey: 'System Record ID',
      });
    }
  });

  it('records a rejected pairing without approving a business-key mapping', async () => {
    const database = await createDatabase();
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 8,
          employeeId: 'EMP-8',
          firstName: 'Grace',
          lastName: 'Hopper',
          email: 'source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-generated-8',
          employeeId: 'EMP-8',
          firstName: 'Grace',
          lastName: 'Hopper',
          email: 'different@example.com',
        }],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });

    await rejectBootstrapPairing(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      sourceSystemRecordId: '8',
      targetSystemRecordId: 'learning-generated-8',
      reviewer: 'reviewer',
      reason: 'The two email identities do not belong to the same employee.',
    });

    const cases = database.prepare(`
      SELECT state, decision, decision_reason, proposal
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
    `).all(report.bootstrapRunId) as Array<{
      state: string;
      decision: string;
      decision_reason: string;
      proposal: string;
    }>;
    expect(cases).toHaveLength(2);
    for (const reviewCase of cases) {
      expect(reviewCase).toMatchObject({
        state: 'RESOLVED',
        decision: 'REJECT_PAIRING',
        decision_reason:
          'The two email identities do not belong to the same employee.',
      });
      expect(JSON.parse(reviewCase.proposal)).toMatchObject({
        rejectedSourceSystemRecordId: '8',
        rejectedTargetSystemRecordId: 'learning-generated-8',
      });
      expect(JSON.parse(reviewCase.proposal)).not.toHaveProperty(
        'approvedTargetSystemRecordId',
      );
    }
  });

  it('classifies Learning-only evidence as unmanaged without losing staleness', async () => {
    const database = await createDatabase();
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-only-3',
          employeeId: 'EMP-3',
          firstName: 'Unmanaged',
          lastName: 'Record',
          email: 'learning@example.com',
        }],
      },
      allowEmptySnapshot: true,
      contractRegistry: getPersonEmployeeRegistry(),
    });

    await classifyBootstrapTargetOnly(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      targetSystemRecordId: 'learning-only-3',
      classification: 'UNMANAGED',
      reviewer: 'operator',
      reason: 'Learning is not exclusively owned by this process.',
    });

    const reviewCase = database.prepare(`
      SELECT state, decision, decision_reason, reviewer,
             proposal, approval_valid
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND system_id = 'system-learning'
        AND external_id = 'learning-only-3'
    `).get(report.bootstrapRunId) as {
      state: string;
      decision: string;
      decision_reason: string;
      reviewer: string;
      proposal: string;
      approval_valid: number;
    };
    expect(reviewCase).toMatchObject({
      state: 'RESOLVED',
      decision: 'CLASSIFY_TARGET_ONLY',
      decision_reason:
        'Learning is not exclusively owned by this process.',
      reviewer: 'operator',
      approval_valid: 1,
    });
    expect(JSON.parse(reviewCase.proposal)).toMatchObject({
      kind: 'CLASSIFY_TARGET',
      classification: 'UNMANAGED',
      stale: true,
      staleLabel: 'LAST_OBSERVED_CANDIDATE_EVIDENCE',
      approvedClassification: 'UNMANAGED',
    });

    database.prepare(`
      UPDATE sync_bootstrap_review_cases
      SET decision = 'CLASSIFY_LEARNING_ONLY'
      WHERE id = (
        SELECT id
        FROM sync_bootstrap_review_cases
        WHERE bootstrap_run_id = ?
          AND external_id = 'learning-only-3'
      )
    `).run(report.bootstrapRunId);
    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'BOOTSTRAPPING', completed_at = NULL
      WHERE id = ?
    `).run(report.bootstrapRunId);
    await runEmployeeBootstrap({
      appDatabase: database,
      bootstrapRunId: report.bootstrapRunId,
      syncRunId: report.syncRunId,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => {
          throw new Error('completed source snapshot should be reused');
        },
      }),
      learningEmployeeSource: {
        listEmployees: () => {
          throw new Error('completed target snapshot should be reused');
        },
      },
      allowEmptySnapshot: true,
      contractRegistry: getPersonEmployeeRegistry(),
    });

    expect(JSON.parse((database.prepare(`
      SELECT proposal
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND external_id = 'learning-only-3'
    `).get(report.bootstrapRunId) as { proposal: string }).proposal))
      .toMatchObject({
        approvedClassification: 'UNMANAGED',
      });
  });

  it('refreshes HR independently and invalidates only the snapshot approval', async () => {
    const database = await createDatabase();
    const initial = await runEmployeeBootstrap({
      appDatabase: database,
      bootstrapRunId: 'refreshable-bootstrap',
      syncRunId: 'refresh-initial',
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
            id: 'learning-only-retained',
            firstName: 'Retained',
            lastName: 'Candidate',
            email: 'retained@example.com',
          },
        ],
      },
      contractRegistry: getPersonEmployeeRegistry(),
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
      targetSystemRecordId: 'learning-only-retained',
      classification: 'UNMANAGED',
      reviewer: 'ownership-operator',
      reason: 'Target-only record remains unmanaged.',
    });
    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'FAILED', completed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(initial.bootstrapRunId);
    const unrelated = await runEmployeeBootstrap({
      appDatabase: database,
      processName: 'unrelated-bootstrap-process',
      bootstrapRunId: 'unrelated-bootstrap',
      syncRunId: 'unrelated-sync',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 90,
          employeeId: 'EMP-90',
          firstName: 'Unrelated',
          lastName: 'Source',
          email: 'unrelated-source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'unrelated-learning',
          employeeId: 'EMP-90',
          firstName: 'Unrelated',
          lastName: 'Source',
          email: 'unrelated-target@example.com',
        }],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });

    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'FAILED', completed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(unrelated.bootstrapRunId);
    const refreshed = await runEmployeeBootstrap({
      appDatabase: database,
      bootstrapRunId: initial.bootstrapRunId,
      syncRunId: 'refresh-source',
      refreshSnapshot: 'source',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 9,
          employeeId: 'EMP-9',
          firstName: 'Lin',
          lastName: 'Chen',
          email: 'hr@example.com',
          department: 'Engineering',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => {
          throw new Error('Learning should not be repolled');
        },
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });

    expect(unrelated.targetPollingRunId).not.toBe(initial.targetPollingRunId);
    expect(refreshed.targetPollingRunId).toBe(initial.targetPollingRunId);
    expect(refreshed.sourcePollingRunId).not.toBe(initial.sourcePollingRunId);
    const reviewCase = database.prepare(`
      SELECT decision, reviewer, decision_reason, state, approval_valid,
             proposal
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND system_id = 'system-hr'
    `).get(initial.bootstrapRunId);
    expect(reviewCase).toEqual({
      decision: 'APPROVE_MAPPING',
      reviewer: 'operator',
      decision_reason: 'Identity verified.',
      state: 'OPEN',
      approval_valid: 0,
      proposal: expect.any(String),
    });
    expect(JSON.parse((reviewCase as { proposal: string }).proposal))
      .toMatchObject({
        approvedSourceSystemRecordId: '9',
        approvedTargetSystemRecordId: 'learning-generated-9',
      });
    const outcome = database.prepare(`
      SELECT proposal
      FROM sync_bootstrap_outcomes
      WHERE bootstrap_run_id = ?
        AND system_id = 'system-hr'
        AND external_id = '9'
    `).get(initial.bootstrapRunId) as { proposal: string };
    expect(JSON.parse(outcome.proposal)).toMatchObject({
      payload: {
        department: 'Engineering',
      },
    });
    expect(database.prepare(`
      SELECT state, approval_valid, decision
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND external_id = 'learning-only-retained'
    `).get(initial.bootstrapRunId)).toEqual({
      state: 'RESOLVED',
      approval_valid: 1,
      decision: 'CLASSIFY_TARGET_ONLY',
    });
  });

  it('uses the matched source payload when a target ID collides with another source ID', async () => {
    const database = await createDatabase();
    const initial = await runEmployeeBootstrap({
      appDatabase: database,
      bootstrapRunId: 'target-id-collision-bootstrap',
      syncRunId: 'target-id-collision-initial',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 9,
          employeeId: 'EMP-9',
          firstName: 'Another',
          lastName: 'Employee',
          email: 'another@example.com',
          department: 'Finance',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 9,
          employeeId: 'EMP-15',
          firstName: 'Kenji',
          lastName: 'Watanabe',
          email: 'kenji@example.com',
          department: 'Legacy',
        }],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });

    expect(database.prepare(`
      SELECT state, required_for_activation, snapshot_status
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND system_id = 'system-learning'
        AND external_id = '9'
    `).get(initial.bootstrapRunId)).toEqual({
      state: 'OPEN',
      required_for_activation: 1,
      snapshot_status: 'CURRENT',
    });

    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'BOOTSTRAPPING', completed_at = NULL
      WHERE id = ?
    `).run(initial.bootstrapRunId);
    const refreshed = await runEmployeeBootstrap({
      appDatabase: database,
      bootstrapRunId: initial.bootstrapRunId,
      syncRunId: 'target-id-collision-refreshed',
      refreshSnapshot: 'source',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          {
            id: 9,
            employeeId: 'EMP-9',
            firstName: 'Another',
            lastName: 'Employee',
            email: 'another@example.com',
            department: 'Finance',
          },
          {
            id: 15,
            employeeId: 'EMP-15',
            firstName: 'Kenji',
            lastName: 'Watanabe',
            email: 'kenji@example.com',
            department: 'Engineering',
          },
        ],
      }),
      learningEmployeeSource: {
        listEmployees: () => {
          throw new Error('Learning should not be repolled');
        },
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });

    expect(refreshed.records).toEqual(expect.arrayContaining([
      {
        systemId: 'system-hr',
        externalId: '15',
        outcome: 'AUTO_MATCH',
        reason: 'UNIQUE_FULL_MATCH',
        candidateIds: ['9'],
      },
      {
        systemId: 'system-learning',
        externalId: '9',
        outcome: 'AUTO_MATCH',
        reason: 'UNIQUE_FULL_MATCH',
        candidateIds: ['15'],
      },
    ]));
    const proposals = database.prepare(`
      SELECT system_id, external_id, proposal
      FROM sync_bootstrap_outcomes
      WHERE bootstrap_run_id = ?
        AND (
          (system_id = 'system-hr' AND external_id = '15')
          OR (system_id = 'system-learning' AND external_id = '9')
        )
      ORDER BY system_id
    `).all(initial.bootstrapRunId) as Array<{
      system_id: string;
      external_id: string;
      proposal: string;
    }>;
    expect(proposals).toHaveLength(2);
    for (const outcome of proposals) {
      expect(JSON.parse(outcome.proposal)).toMatchObject({
        kind: 'APPROVE_MAPPING',
        sourceSystemRecordId: '15',
        targetSystemRecordId: '9',
        payload: {
          employeeId: 'emp-15',
          firstName: 'Kenji',
          lastName: 'Watanabe',
          email: 'kenji@example.com',
          department: 'Engineering',
        },
      });
    }
    expect(database.prepare(`
      SELECT state, required_for_activation, snapshot_status
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND system_id = 'system-learning'
        AND external_id = '9'
    `).get(initial.bootstrapRunId)).toEqual({
      state: 'OPEN',
      required_for_activation: 0,
      snapshot_status: 'STALE',
    });
    expect(database.sync.inspectBootstrap({
      processName: 'hr-employees-learning',
      bootstrapRunId: initial.bootstrapRunId,
    }).reviewCounts).toEqual({
      current: 0,
      open: 0,
      resolved: 0,
    });

    await expect(activateBootstrapReview(database, {
      bootstrapRunId: initial.bootstrapRunId,
      expectedSourcePollingRunId: refreshed.sourcePollingRunId,
      expectedTargetPollingRunId: refreshed.targetPollingRunId,
      reviewer: 'release-operator',
      reason: 'Matched source record is correct.',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).resolves.toMatchObject({
      bootstrapRunId: initial.bootstrapRunId,
      status: 'SUCCESS',
    });
    const actions = database.prepare(`
      SELECT target_id, transformed_payload
      FROM actions
      WHERE transaction_id = ?
    `).all(initial.bootstrapRunId) as Array<{
      target_id: string | null;
      transformed_payload: string;
    }>;
    expect(actions.find(({ target_id }) => target_id === '9'))
      .toMatchObject({
        transformed_payload: JSON.stringify({
          department: 'Engineering',
        }),
      });
    expect(JSON.parse((database.prepare(`
      SELECT raw_payload
      FROM triggers
      WHERE id = ?
    `).get(initial.bootstrapRunId) as { raw_payload: string }).raw_payload))
      .toMatchObject({
        records: expect.arrayContaining([expect.objectContaining({
          sourceSystemRecordId: '15',
          targetSystemRecordId: '9',
          sourcePayload: expect.objectContaining({
            employeeId: 'emp-15',
            firstName: 'Kenji',
            lastName: 'Watanabe',
          }),
        })]),
      });
  });

  it('refreshes Learning independently without repolling HR', async () => {
    const database = await createDatabase();
    const initial = await runEmployeeBootstrap({
      appDatabase: database,
      bootstrapRunId: 'target-refresh-bootstrap',
      syncRunId: 'target-refresh-initial',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 10,
          employeeId: 'EMP-10',
          firstName: 'Sam',
          lastName: 'Lee',
          email: 'source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-generated-10',
          employeeId: 'EMP-10',
          firstName: 'Sam',
          lastName: 'Lee',
          email: 'old-target@example.com',
        }],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });
    await approveBootstrapMapping(database, {
      bootstrapRunId: initial.bootstrapRunId,
      expectedSourcePollingRunId: initial.sourcePollingRunId,
      expectedTargetPollingRunId: initial.targetPollingRunId,
      sourceSystemRecordId: '10',
      targetSystemRecordId: 'learning-generated-10',
      reviewer: 'operator',
      reason: 'Initial identity verified.',
    });
    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'BOOTSTRAPPING', completed_at = NULL
      WHERE id = ?
    `).run(initial.bootstrapRunId);

    const refreshed = await runEmployeeBootstrap({
      appDatabase: database,
      bootstrapRunId: initial.bootstrapRunId,
      syncRunId: 'refresh-target',
      refreshSnapshot: 'target',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => {
          throw new Error('HR should not be repolled');
        },
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-generated-10',
          employeeId: 'EMP-10',
          firstName: 'Sam',
          lastName: 'Lee',
          email: 'new-target@example.com',
        }],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });

    expect(refreshed.sourcePollingRunId).toBe(initial.sourcePollingRunId);
    expect(refreshed.targetPollingRunId).not.toBe(initial.targetPollingRunId);
    expect(database.prepare(`
      SELECT decision, state, approval_valid
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND system_id = 'system-hr'
    `).get(initial.bootstrapRunId)).toEqual({
      decision: 'APPROVE_MAPPING',
      state: 'OPEN',
      approval_valid: 0,
    });
  });

  it('keeps exact-snapshot approval valid across a bootstrap retry', async () => {
    const database = await createDatabase();
    const options = {
      appDatabase: database,
      bootstrapRunId: 'exact-retry-bootstrap',
      syncRunId: 'exact-retry-snapshots',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 12,
          employeeId: 'EMP-12',
          firstName: 'Exact',
          lastName: 'Retry',
          email: 'source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-generated-12',
          employeeId: 'EMP-12',
          firstName: 'Exact',
          lastName: 'Retry',
          email: 'target@example.com',
        }],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    };
    const initial = await runEmployeeBootstrap(options);
    await approveBootstrapMapping(database, {
      bootstrapRunId: initial.bootstrapRunId,
      expectedSourcePollingRunId: initial.sourcePollingRunId,
      expectedTargetPollingRunId: initial.targetPollingRunId,
      sourceSystemRecordId: '12',
      targetSystemRecordId: 'learning-generated-12',
      reviewer: 'operator',
      reason: 'Exact snapshots reviewed.',
    });
    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'BOOTSTRAPPING', completed_at = NULL
      WHERE id = ?
    `).run(initial.bootstrapRunId);

    const retried = await runEmployeeBootstrap({
      ...options,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => {
          throw new Error('completed HR snapshot should be reused');
        },
      }),
      learningEmployeeSource: {
        listEmployees: () => {
          throw new Error('completed Learning snapshot should be reused');
        },
      },
    });

    expect(retried.sourcePollingRunId).toBe(initial.sourcePollingRunId);
    expect(retried.targetPollingRunId).toBe(initial.targetPollingRunId);
    expect(database.prepare(`
      SELECT state, approval_valid, decision
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND system_id = 'system-hr'
    `).get(initial.bootstrapRunId)).toEqual({
      state: 'RESOLVED',
      approval_valid: 1,
      decision: 'APPROVE_MAPPING',
    });
  });

  it('rejects decisions submitted for a superseded Bootstrap run', async () => {
    const database = await createDatabase();
    const historical = await runEmployeeBootstrap({
      appDatabase: database,
      bootstrapRunId: 'historical-reviewable-run',
      syncRunId: 'historical-reviewable-sync',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 121,
          employeeId: 'EMP-121',
          firstName: 'Historical',
          lastName: 'Review',
          email: 'historical-source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'historical-learning-121',
          employeeId: 'EMP-121',
          firstName: 'Historical',
          lastName: 'Review',
          email: 'historical-target@example.com',
        }],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });
    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'FAILED', completed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(historical.bootstrapRunId);
    await authorizeReplacementBootstrap(
      database,
      'current-reviewable-run',
      'current-reviewable-sync',
    );
    await runEmployeeBootstrap({
      appDatabase: database,
      bootstrapRunId: 'current-reviewable-run',
      syncRunId: 'current-reviewable-sync',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 122,
          employeeId: 'EMP-122',
          firstName: 'Current',
          lastName: 'Review',
          email: 'current-source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'current-learning-122',
          employeeId: 'EMP-122',
          firstName: 'Current',
          lastName: 'Review',
          email: 'current-target@example.com',
        }],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });
    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'AWAITING_REVIEW',
          completed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(historical.bootstrapRunId);

    await expect(approveBootstrapMapping(database, {
      bootstrapRunId: historical.bootstrapRunId,
      expectedSourcePollingRunId: historical.sourcePollingRunId,
      expectedTargetPollingRunId: historical.targetPollingRunId,
      sourceSystemRecordId: '121',
      targetSystemRecordId: 'historical-learning-121',
      reviewer: 'identity-operator',
      reason: 'This older run is no longer selected.',
    })).rejects.toThrow('is not the current run');
  });

  it('retains all pairing decisions for one multi-candidate HR record', async () => {
    const database = await createDatabase();
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 13,
          employeeId: 'EMP-13',
          firstName: 'Multi',
          lastName: 'Candidate',
          email: 'source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [
          {
            id: 'learning-generated-13-a',
            employeeId: 'EMP-13',
            firstName: 'Multi',
            lastName: 'Candidate',
            email: 'target-a@example.com',
          },
          {
            id: 'learning-generated-13-b',
            employeeId: 'EMP-13',
            firstName: 'Multi',
            lastName: 'Candidate',
            email: 'target-b@example.com',
          },
        ],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });

    await rejectBootstrapPairing(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      sourceSystemRecordId: '13',
      targetSystemRecordId: 'learning-generated-13-b',
      reviewer: 'mapping-operator',
      reason: 'B is a different person.',
    });
    expect(database.prepare(`
      SELECT state, decision, approval_valid
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND system_id = 'system-hr'
        AND external_id = '13'
    `).get(report.bootstrapRunId)).toEqual({
      state: 'OPEN',
      decision: 'REJECT_PAIRING',
      approval_valid: 0,
    });
    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'BOOTSTRAPPING', completed_at = NULL
      WHERE id = ?
    `).run(report.bootstrapRunId);
    const refreshed = await runEmployeeBootstrap({
      appDatabase: database,
      bootstrapRunId: report.bootstrapRunId,
      syncRunId: 'multi-candidate-refresh',
      refreshSnapshot: 'source',
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 13,
          employeeId: 'EMP-13',
          firstName: 'Multi',
          lastName: 'Candidate',
          email: 'source@example.com',
          department: 'Engineering',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => {
          throw new Error('target should not be repolled');
        },
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });
    const refreshedCase = database.prepare(`
      SELECT proposal
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND system_id = 'system-hr'
        AND external_id = '13'
    `).get(report.bootstrapRunId) as { proposal: string };
    expect(JSON.parse(refreshedCase.proposal))
      .not.toHaveProperty('pairingDecisions');
    const refreshedRejection = await rejectBootstrapPairing(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: refreshed.sourcePollingRunId,
      expectedTargetPollingRunId: refreshed.targetPollingRunId,
      sourceSystemRecordId: '13',
      targetSystemRecordId: 'learning-generated-13-b',
      reviewer: 'mapping-operator',
      reason: 'B is still a different person.',
    });
    expect(refreshedRejection.remainingPairings).toEqual([{
      sourceSystemRecordId: '13',
      targetSystemRecordId: 'learning-generated-13-a',
    }]);
    await approveBootstrapMapping(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: refreshed.sourcePollingRunId,
      expectedTargetPollingRunId: refreshed.targetPollingRunId,
      sourceSystemRecordId: '13',
      targetSystemRecordId: 'learning-generated-13-a',
      reviewer: 'mapping-operator',
      reason: 'A is the generated target record.',
    });
    await expect(approveBootstrapMapping(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: refreshed.sourcePollingRunId,
      expectedTargetPollingRunId: refreshed.targetPollingRunId,
      sourceSystemRecordId: '13',
      targetSystemRecordId: 'learning-generated-13-b',
      reviewer: 'mapping-operator',
      reason: 'B is also a possible generated target record.',
    })).rejects.toThrow(
      'already has a different approved generated-ID mapping',
    );

    const sourceCase = database.prepare(`
      SELECT state, decision, approval_valid, proposal
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND system_id = 'system-hr'
        AND external_id = '13'
    `).get(report.bootstrapRunId) as {
      state: string;
      decision: string;
      approval_valid: number;
      proposal: string;
    };
    expect(sourceCase).toMatchObject({
      state: 'RESOLVED',
      decision: 'APPROVE_MAPPING',
      approval_valid: 1,
    });
    expect(JSON.parse(sourceCase.proposal)).toMatchObject({
      approvedSourceSystemRecordId: '13',
      approvedTargetSystemRecordId: 'learning-generated-13-a',
      pairingDecisions: [
        {
          sourceSystemRecordId: '13',
          targetSystemRecordId: 'learning-generated-13-b',
          decision: 'REJECT_PAIRING',
        },
        {
          sourceSystemRecordId: '13',
          targetSystemRecordId: 'learning-generated-13-a',
          decision: 'APPROVE_MAPPING',
        },
      ],
    });
    expect(database.prepare(`
      SELECT proposal
      FROM sync_bootstrap_outcomes
      WHERE bootstrap_run_id = ?
        AND system_id = 'system-hr'
        AND external_id = '13'
    `).get(report.bootstrapRunId)).toEqual({
      proposal: expect.stringContaining(
        '"targetSystemRecordId":"learning-generated-13-a"',
      ),
    });
  });

  it('blocks final activation until reviews, exact snapshots, and freshness are valid', async () => {
    const database = await createDatabase();
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 11,
          employeeId: 'EMP-11',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'source@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [
          {
            id: 'learning-generated-11',
            employeeId: 'EMP-11',
            firstName: 'Ada',
            lastName: 'Lovelace',
            email: 'target@example.com',
          },
          {
            id: 'learning-only-11',
            firstName: 'Other',
            lastName: 'Person',
            email: 'other@example.com',
          },
        ],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });
    const activation = {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved bootstrap delta.',
      now: new Date(Date.now()),
    };

    await expect(activateBootstrapReview(database, activation))
      .rejects.toThrow('unresolved bootstrap review cases');
    await approveBootstrapMapping(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      sourceSystemRecordId: '11',
      targetSystemRecordId: 'learning-generated-11',
      reviewer: 'identity-operator',
      reason: 'Pairing verified.',
    });
    await classifyBootstrapTargetOnly(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      targetSystemRecordId: 'learning-only-11',
      classification: 'UNMANAGED',
      reviewer: 'ownership-operator',
      reason: 'No exclusive ownership.',
    });

    await expect(activateBootstrapReview(database, {
      ...activation,
      expectedTargetPollingRunId: 'not-the-reviewed-target',
    })).rejects.toThrow('snapshot versions do not match');
    await expect(activateBootstrapReview(database, {
      ...activation,
      maximumSnapshotAgeMs: 1,
      now: new Date(Date.now() + 60_000),
    })).rejects.toThrow('snapshot maximum age');
    await expect(activateBootstrapReview(database, activation)).resolves.toEqual({
      bootstrapRunId: report.bootstrapRunId,
      status: 'SUCCESS',
      sourcePollingRunId: report.sourcePollingRunId,
      targetPollingRunId: report.targetPollingRunId,
    });
    expect(database.prepare(`
      SELECT status, activated_by, activation_reason,
             activated_source_polling_run_id,
             activated_target_polling_run_id,
             maximum_snapshot_age_ms, activated_at
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(report.bootstrapRunId)).toEqual({
      status: 'SUCCESS',
      activated_by: 'release-operator',
      activation_reason: 'Approved bootstrap delta.',
      activated_source_polling_run_id: report.sourcePollingRunId,
      activated_target_polling_run_id: report.targetPollingRunId,
      maximum_snapshot_age_ms: 60_000,
      activated_at: expect.any(String),
    });
  });
});

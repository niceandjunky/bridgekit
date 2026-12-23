// SPDX-License-Identifier: Apache-2.0
import { createHrEmployeePollingDriverFixture } from '../../../../test/fixtures/hr-employee-polling-driver.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { DatabaseConnection } from '../../../../../../packages/engine/src/persistence/database.js';
import {
  createSqliteAsyncAppPersistence,
  initializeDatabase,
} from '../../../../../../packages/engine/src/persistence/database.js';
import { getPersonEmployeeRegistry } from '../../contracts/person-employee.registry.js';
import { personEmployeeEntityPersistence } from '../entity-persistence.js';
import {
  activateEmployeeBootstrap,
  createEmployeeBootstrapActivationContribution,
  runEmployeeBootstrap,
} from './employee-bootstrap.js';
import {
  runHrEmployeeSync,
} from '../../learning/processes/hr-employee-sync.js';
import {
  bridgekitSystemContribution,
} from '../../contribution.js';

async function initializeEmployeeDatabase(): Promise<DatabaseConnection> {
  const database = initializeDatabase(
    ':memory:',
    getPersonEmployeeRegistry(),
    personEmployeeEntityPersistence,
    (context) => ({
      bootstrapActivation:
        createEmployeeBootstrapActivationContribution(context),
      contributions:
        bridgekitSystemContribution.syncPersistenceContributions!(
          context,
        ).contributions,
    }),
  );
  await createSqliteAsyncAppPersistence(database).migrate(
    personEmployeeEntityPersistence,
    getPersonEmployeeRegistry(),
  );
  return database;
}

describe('Employee absence planning', () => {
  const databases: DatabaseConnection[] = [];

  afterEach(() => {
    for (const database of databases.splice(0)) {
      if (database.open) database.close();
    }
  });

  it('finalizes absence without target work when no Learning mapping exists', async () => {
    const database = await initializeEmployeeDatabase();
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 210,
          employeeId: 'EMP-210',
          firstName: 'Source',
          lastName: 'Only',
          email: 'source-only@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [],
      },
      allowEmptySnapshot: true,
    });
    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved initial create.',
    });
    database.prepare('DELETE FROM actions').run();
    const internal = database.prepare(`
      SELECT internal_id
      FROM mappings
      WHERE system_id = 'system-hr' AND external_id = '210'
    `).get() as { internal_id: string };

    await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [],
      }),
      syncRunId: 'normal-sync-source-only-absence',
      allowEmptySnapshot: true,
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM actions
      WHERE operation = 'learning.deactivateEmployee'
    `).get()).toEqual({ count: 0 });
    expect(database.prepare(`
      SELECT state
      FROM mappings
      WHERE system_id = 'system-hr'
        AND external_id = '210'
        AND state != 'ARCHIVED'
    `).get()).toBeUndefined();
    expect(database.prepare(`
      SELECT deleted_at
      FROM employees
      WHERE id = ?
    `).get(internal.internal_id)).toMatchObject({
      deleted_at: expect.any(String),
    });
  });

  it.each([
    ['empty', () => []],
    ['failed', () => {
      throw new Error('HR snapshot failed');
    }],
  ] as const)(
    'does not infer absence from a %s HR snapshot',
    async (_name, listEmployees) => {
      const database = await initializeEmployeeDatabase();
      databases.push(database);
      const report = await runEmployeeBootstrap({
        appDatabase: database,
        hrPollingDriver: createHrEmployeePollingDriverFixture({
          listEmployees: () => [{
            id: 211,
            employeeId: 'EMP-211',
            firstName: 'Protected',
            lastName: 'Employee',
            email: 'protected@example.com',
          }],
        }),
        learningEmployeeSource: {
          listEmployees: () => [{
            id: 'learning-211',
            employeeId: 'EMP-211',
            firstName: 'Protected',
            lastName: 'Employee',
            email: 'protected@example.com',
          }],
        },
      });
      await activateEmployeeBootstrap(database, {
        bootstrapRunId: report.bootstrapRunId,
        expectedSourcePollingRunId: report.sourcePollingRunId,
        expectedTargetPollingRunId: report.targetPollingRunId,
        maximumSnapshotAgeMs: 60_000,
        reviewer: 'release-operator',
        reason: 'Approved protected employee.',
      });

      await expect(runHrEmployeeSync({
        appDatabase: database,
        hrPollingDriver: createHrEmployeePollingDriverFixture({
          listEmployees,
        }),
        syncRunId: `rejected-${_name}-snapshot`,
      })).rejects.toThrow();

      expect(database.prepare(`
        SELECT state
        FROM mappings
        WHERE external_id IN ('211', 'learning-211')
          AND state = 'MAPPED'
        ORDER BY external_id
      `).all()).toEqual([
        { state: 'MAPPED' },
        { state: 'MAPPED' },
      ]);
      expect(database.prepare(`
        SELECT source_present, deleted_at
        FROM desired_projections
        INNER JOIN employees
          ON employees.id = desired_projections.internal_id
      `).get()).toEqual({
        source_present: 1,
        deleted_at: null,
      });
    },
  );
});

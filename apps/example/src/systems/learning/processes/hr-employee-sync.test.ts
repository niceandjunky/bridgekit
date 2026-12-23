// SPDX-License-Identifier: Apache-2.0
import { createHrEmployeePollingDriverFixture } from '../../../../test/fixtures/hr-employee-polling-driver.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import type { DatabaseConnection } from '../../../../../../packages/engine/src/persistence/database.js';
import {
  createSqliteAsyncAppPersistence,
  initializeDatabase as initializeEngineDatabase,
} from '../../../../../../packages/engine/src/persistence/database.js';
import { getPersonEmployeeRegistry } from '../../contracts/person-employee.registry.js';
import { personEmployeeEntityPersistence } from '../../app/entity-persistence.js';
import {
  activateEmployeeBootstrap,
  createEmployeeBootstrapActivationContribution,
  runEmployeeBootstrap,
} from '../../app/sync/employee-bootstrap.js';
import {
  createHrEmployeeSyncActions,
  processHrEmployeeSyncClaim,
  runHrEmployeeSync,
} from './hr-employee-sync.js';
import {
  pollHrEmployees,
} from '../../hr/sync/employee-polling.js';
import {
  SyncScheduleService,
} from '../../../../../../packages/engine/src/sync/schedule.js';
import {
  SyncScheduleWorker,
} from '../../../../../../packages/engine/src/workers/sync-schedule-worker.js';
import {
  createLocalSyncBootstrapOperatorPersistenceGateway,
  SyncBootstrapOperatorService,
} from '../../../../../../packages/engine/src/sync/bootstrap-operator.js';
import {
  bridgekitSyncSchedules,
} from '../../registry.js';
import {
  bridgekitSystemContribution,
  createBridgekitProcessReactionRegistry,
} from '../../contribution.js';
import {
  approveBootstrapMapping,
  classifyBootstrapTargetOnly,
} from '../../app/sync/bootstrap-review.js';
import {
  createPersonEmployeeActionOperationRegistry,
} from '../../contracts/person-employee.registry.js';
import {
  AppDatabaseClient,
} from '../../../../../../packages/engine/src/workflows/app-client.js';
import {
  ActionDelivery,
  type DeliveryRequest,
} from '../../../../../../packages/engine/src/workflows/action-delivery.js';
import {
  TriggerProcessor,
} from '../../../../../../packages/engine/src/workflows/trigger-processor.js';

async function initializeDatabase(
  ...args: Parameters<typeof initializeEngineDatabase>
): Promise<DatabaseConnection> {
  const [databasePath, contractRegistry, entityPersistence] = args;
  const database = initializeEngineDatabase(
    databasePath,
    contractRegistry,
    entityPersistence,
    (context) => ({
      bootstrapActivation:
        createEmployeeBootstrapActivationContribution(context),
      contributions:
        bridgekitSystemContribution.syncPersistenceContributions!(
          context,
        ).contributions,
    }),
  );
  if (
    entityPersistence !== undefined &&
    'asynchronous' in entityPersistence
  ) {
    await createSqliteAsyncAppPersistence(database).migrate(
        entityPersistence,
        contractRegistry,
    );
  }
  return database;
}

async function processPendingTriggers(
  database: DatabaseConnection,
): Promise<number> {
  return new TriggerProcessor(database, {
    appClient: new AppDatabaseClient(
      database,
      personEmployeeEntityPersistence,
    ),
    processReactionRegistry: createBridgekitProcessReactionRegistry(
      getPersonEmployeeRegistry(),
    ),
    operationRegistry: createPersonEmployeeActionOperationRegistry(),
    entityPersistence: personEmployeeEntityPersistence,
  }).processPending();
}

describe('HR Employee bootstrap activation', () => {
  const databases: DatabaseConnection[] = [];

  afterEach(() => {
    for (const database of databases.splice(0)) {
      if (database.open) database.close();
    }
  });

  it('runs scheduled reconciliation through a ready HR polling source', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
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

    const result = await runHrEmployeeSync({
      appDatabase: database,
      hrEmployeePollingSource: { poll },
      syncRunId: 'sync-ready-source',
      preserveMappings: true,
    });

    expect(poll).toHaveBeenCalledWith({
      syncRunId: 'sync-ready-source',
      preserveMappings: true,
      allowEmptySnapshot: undefined,
    });
    expect(result.status).toBe('COMPLETE');
  });

  it('persists Sync Process lifecycle through the Sync command module', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const legacyMethods = new Set<PropertyKey>([
      'setSyncProcessPhase',
      'recordDesireObservation',
      'upsertDesiredProjection',
      'recordSyncProcess',
      'linkActionToDesire',
      'linkActionToCurrentDesire',
      'completeSyncProcess',
      'getMappedTargetState',
      'replaceMapping',
      'replaceReconciliationMapping',
      'upsertReconciliationMapping',
      'markSyncLogsState',
    ]);
    const commandOnlyDatabase = new Proxy(database, {
      get(target, property) {
        if (legacyMethods.has(property)) {
          throw new Error(
            `Legacy Sync Process persistence method ${String(property)} was used`,
          );
        }
        const value = Reflect.get(target, property);
        if (property === 'tar' && typeof value === 'object' && value !== null) {
          return new Proxy(value, {
            get(tar, tarProperty) {
              if (tarProperty === 'logActionSet') {
                throw new Error('Legacy Action persistence method was used');
              }
              const tarValue = Reflect.get(tar, tarProperty);
              return typeof tarValue === 'function'
                ? tarValue.bind(tar)
                : tarValue;
            },
          });
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const result = await runHrEmployeeSync({
      appDatabase: commandOnlyDatabase,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          employeeId: 'EMP-COMMAND',
          firstName: 'Command',
          lastName: 'Employee',
          email: 'command@example.com',
        }],
      }),
      syncRunId: 'sync-command',
    });
    await processPendingTriggers(commandOnlyDatabase);

    expect(database.prepare(`
      SELECT status, source_system, source_id
      FROM triggers
      WHERE id = ?
    `).get(result.transactionId)).toEqual({
      status: 'processed',
      source_system: 'hr',
      source_id: 'sync-command',
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM desired_projections
      WHERE source_present = 1
    `).get()).toEqual({ count: 1 });
  });

  it('rejects an older HR observation without regressing desired state', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const newer = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 301,
          employeeId: 'EMP-301',
          firstName: 'Current',
          lastName: 'Employee',
          email: 'current@example.com',
          updatedAt: '2026-11-30T06:00:00.000Z',
        }],
      }),
      syncRunId: 'generation-newer',
    });
    await processPendingTriggers(database);

    const older = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 301,
          employeeId: 'EMP-301-STALE',
          firstName: 'Stale',
          lastName: 'Employee',
          email: 'stale@example.com',
          updatedAt: '2026-11-29T06:00:00.000Z',
        }],
      }),
      syncRunId: 'generation-older',
    });
    await processPendingTriggers(database);

    expect(database.prepare(`
      SELECT projection, source_version
      FROM desired_projections
    `).get()).toEqual({
      projection: JSON.stringify({
        employeeId: 'emp-301',
        email: 'current@example.com',
        firstName: 'Current',
        lastName: 'Employee',
      }),
      source_version: '2026-11-30T06:00:00.000Z',
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM actions
      WHERE transaction_id = ?
    `).get(older.transactionId)).toEqual({ count: 0 });
    expect(database.prepare(`
      SELECT status
      FROM actions
      WHERE transaction_id = ?
    `).get(newer.transactionId)).toEqual({ status: 'PENDING' });
    expect(database.prepare('SELECT employee_id FROM employees').get())
      .toEqual({ employee_id: 'emp-301' });
  });

  it('lets a complete snapshot supersede an unversioned prior state', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const versioned = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 302,
          employeeId: 'EMP-302',
          firstName: 'Versioned',
          lastName: 'Employee',
          email: 'versioned@example.com',
          updatedAt: '2026-11-30T06:00:00.000Z',
        }],
      }),
      syncRunId: 'complete-snapshot-versioned',
    });
    await processPendingTriggers(database);

    const snapshot = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 302,
          employeeId: 'EMP-302',
          firstName: 'Snapshot',
          lastName: 'Authority',
          email: 'snapshot@example.com',
        }],
      }),
      syncRunId: 'complete-snapshot-fallback',
    });
    await processPendingTriggers(database);

    expect(database.prepare(`
      SELECT status
      FROM actions
      WHERE transaction_id = ?
    `).get(versioned.transactionId)).toEqual({ status: 'SUPERSEDED' });
    expect(database.prepare(`
      SELECT transformed_payload, desire_generation
      FROM actions
      WHERE transaction_id = ?
    `).get(snapshot.transactionId)).toEqual({
      transformed_payload: JSON.stringify({
        employeeId: 'emp-302',
        firstName: 'Snapshot',
        lastName: 'Authority',
        email: 'snapshot@example.com',
      }),
      desire_generation: 2,
    });
    expect(database.prepare(`
      SELECT projection, source_version
      FROM desired_projections
    `).get()).toEqual({
      projection: JSON.stringify({
        employeeId: 'emp-302',
        email: 'snapshot@example.com',
        firstName: 'Snapshot',
        lastName: 'Authority',
      }),
      source_version: null,
    });
  });

  it('materializes an HR-only employee and creates its Learning Action atomically', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 42,
          employeeId: 'EMP-42',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [],
      },
      allowEmptySnapshot: true,
      contractRegistry: getPersonEmployeeRegistry(),
    });

    const result = await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved initial HR create.',
    });

    expect(result).toMatchObject({
      bootstrapRunId: report.bootstrapRunId,
      status: 'SUCCESS',
      triggerId: report.bootstrapRunId,
      actionCount: 1,
    });
    expect(database.prepare(`
      SELECT operation, target_id, transformed_payload, status
      FROM actions
    `).get()).toEqual({
      operation: 'learning.createEmployee',
      target_id: null,
      transformed_payload: JSON.stringify({
        employeeId: 'emp-42',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
      }),
      status: 'PENDING',
    });
    expect(database.prepare(`
      SELECT mappings.system_id, mappings.external_id, employees.employee_id,
             people.first_name, people.last_name, people.email
      FROM mappings
      INNER JOIN employees ON employees.id = mappings.internal_id
      INNER JOIN people ON people.id = employees.person_id
      WHERE mappings.entity_id = 'entity-employee'
        AND mappings.system_id = 'system-hr'
        AND mappings.state = 'MAPPED'
    `).get()).toEqual({
      system_id: 'system-hr',
      external_id: '42',
      employee_id: 'emp-42',
      first_name: 'Ada',
      last_name: 'Lovelace',
      email: 'ada@example.com',
    });
    expect(database.prepare(`
      SELECT projection FROM desired_projections
    `).get()).toEqual({
      projection: JSON.stringify({
        employeeId: 'emp-42',
        email: 'ada@example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
      }),
    });
    expect(database.prepare(`
      SELECT source_system, event_type, source_id, status FROM triggers
    `).get()).toEqual({
      source_system: 'hr',
      event_type: 'employee-bootstrap-activated',
      source_id: report.bootstrapRunId,
      status: 'processed',
    });
  });

  it('creates updates only for actual desired-state differences', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          {
            id: 1,
            employeeId: 'EMP-1',
            firstName: 'Ada',
            lastName: 'Lovelace',
            email: 'ada@example.com',
            department: 'Research',
          },
          {
            id: 2,
            employeeId: 'EMP-2',
            firstName: 'Grace',
            lastName: 'Hopper',
            email: 'grace@example.com',
            department: 'Engineering',
          },
        ],
      }),
      learningEmployeeSource: {
        listEmployees: () => [
          {
            id: 'learning-1',
            employeeId: 'EMP-1',
            firstName: 'Ada',
            lastName: 'Lovelace',
            email: 'ada@example.com',
            department: 'Research',
          },
          {
            id: 'learning-2',
            employeeId: 'EMP-2',
            firstName: 'Grace',
            lastName: 'Hopper',
            email: 'grace@example.com',
            department: 'Operations',
          },
        ],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });

    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved existing Learning mappings.',
    });

    expect(database.prepare(`
      SELECT operation, target_id, transformed_payload
      FROM actions
      ORDER BY action_index
    `).all()).toEqual([{
      operation: 'learning.updateEmployee',
      target_id: 'learning-2',
      transformed_payload: JSON.stringify({
        department: 'Engineering',
      }),
    }]);
    expect(database.prepare(`
      SELECT external_id
      FROM mappings
      WHERE system_id = 'system-learning'
      ORDER BY external_id
    `).all()).toEqual([
      { external_id: 'learning-1' },
      { external_id: 'learning-2' },
    ]);
  });

  it('clears an existing manager when the approved projection removes it', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 10,
          employeeId: 'EMP-10',
          firstName: 'Casey',
          lastName: 'Morgan',
          email: 'casey@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-10',
          employeeId: 'EMP-10',
          firstName: 'Casey',
          lastName: 'Morgan',
          email: 'casey@example.com',
          managerId: 'learning-manager',
        }],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });

    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved manager removal.',
    });

    expect(database.prepare(`
      SELECT operation, target_id, transformed_payload
      FROM actions
    `).get()).toEqual({
      operation: 'learning.updateEmployee',
      target_id: 'learning-10',
      transformed_payload: JSON.stringify({
        managerId: null,
      }),
    });
  });

  it('registers bootstrap activation as a Learning Process Reaction', () => {
    const reactions = createBridgekitProcessReactionRegistry().find({
      sourceSystem: 'hr',
      event: 'employee-bootstrap-activated',
    });

    expect(reactions.map(({ reaction }) => reaction.name)).toEqual([
      'hr-employee-sync-to-learning',
    ]);
    expect(createBridgekitProcessReactionRegistry().find({
      sourceSystem: 'hr',
      event: 'sync-schedule',
    }).map(({ reaction }) => reaction.name)).toEqual([
      'scheduled-hr-employee-sync-to-learning',
    ]);
  });

  it('persists failure after rolling back activation and source materialization', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 77,
          employeeId: 'EMP-77',
          firstName: 'Rollback',
          lastName: 'Employee',
          email: 'rollback@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [],
      },
      allowEmptySnapshot: true,
      contractRegistry: getPersonEmployeeRegistry(),
    });
    database.tar.logAction = () => {
      throw new Error('Action persistence unavailable');
    };

    await expect(activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved rollback case.',
    })).rejects.toThrow('Action persistence unavailable');

    expect(database.prepare(`
      SELECT COUNT(*) AS count FROM actions
    `).get()).toEqual({ count: 0 });
    expect(database.prepare(`
      SELECT COUNT(*) AS count FROM employees
    `).get()).toEqual({ count: 0 });
    expect(database.prepare(`
      SELECT COUNT(*) AS count FROM mappings
    `).get()).toEqual({ count: 0 });
    expect(database.prepare(`
      SELECT status, error_message FROM sync_bootstrap_runs WHERE id = ?
    `).get(report.bootstrapRunId)).toEqual({
      status: 'FAILED',
      error_message: 'Action persistence unavailable',
    });
  });

  it('updates changed employeeId without replacing mapping identity', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 91,
          employeeId: 'EMP-91-NEW',
          firstName: 'Identity',
          lastName: 'Stable',
          email: 'identity@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-generated-91',
          employeeId: 'EMP-91-OLD',
          firstName: 'Identity',
          lastName: 'Stable',
          email: 'identity@example.com',
        }],
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });
    await approveBootstrapMapping(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      sourceSystemRecordId: '91',
      targetSystemRecordId: 'learning-generated-91',
      reviewer: 'identity-operator',
      reason: 'Verified the generated Learning ID.',
    });

    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved the employeeId update.',
    });

    expect(database.prepare(`
      SELECT operation, target_id, transformed_payload
      FROM actions
    `).get()).toEqual({
      operation: 'learning.updateEmployee',
      target_id: 'learning-generated-91',
      transformed_payload: JSON.stringify({
        employeeId: 'emp-91-new',
      }),
    });
    expect(database.prepare(`
      SELECT system_id, external_id
      FROM mappings
      WHERE state = 'MAPPED'
      ORDER BY system_id
    `).all()).toEqual([
      { system_id: 'system-hr', external_id: '91' },
      {
        system_id: 'system-learning',
        external_id: 'learning-generated-91',
      },
    ]);
    expect(database.prepare(`
      SELECT employee_id FROM employees
    `).get()).toEqual({ employee_id: 'emp-91-new' });
  });

  it('orders report creation after its new manager and resolves managerId on delivery', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          {
            id: 102,
            employeeId: 'EMP-102',
            firstName: 'Report',
            lastName: 'Employee',
            email: 'report@example.com',
            managerId: 101,
          },
          {
            id: 101,
            employeeId: 'EMP-101',
            firstName: 'Manager',
            lastName: 'Employee',
            email: 'manager@example.com',
          },
        ],
      }),
      learningEmployeeSource: {
        listEmployees: () => [],
      },
      allowEmptySnapshot: true,
      contractRegistry: getPersonEmployeeRegistry(),
    });
    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved manager and report creates.',
    });

    expect(database.prepare(`
      SELECT action_index, transformed_payload, dependency_action_indexes
      FROM actions
      ORDER BY action_index
    `).all()).toEqual([
      {
        action_index: 0,
        transformed_payload: JSON.stringify({
          employeeId: 'emp-101',
          firstName: 'Manager',
          lastName: 'Employee',
          email: 'manager@example.com',
        }),
        dependency_action_indexes: null,
      },
      {
        action_index: 1,
        transformed_payload: JSON.stringify({
          employeeId: 'emp-102',
          firstName: 'Report',
          lastName: 'Employee',
          email: 'report@example.com',
        }),
        dependency_action_indexes: '[0]',
      },
    ]);

    const requests: DeliveryRequest[] = [];
    await new ActionDelivery(database, {
      appClient: new AppDatabaseClient(
        database,
        personEmployeeEntityPersistence,
      ),
      operationRegistry: createPersonEmployeeActionOperationRegistry(),
      deliver: async (request) => {
        requests.push(request);
        return {
          status: 'success',
          externalId: request.payload &&
            typeof request.payload === 'object' &&
            'employeeId' in request.payload &&
            request.payload.employeeId === 'emp-101'
            ? 'learning-manager'
            : 'learning-report',
        };
      },
    }).processPending();

    expect(requests.map(({ payload }) => payload)).toEqual([
      {
        employeeId: 'emp-101',
        firstName: 'Manager',
        lastName: 'Employee',
        email: 'manager@example.com',
      },
      {
        employeeId: 'emp-102',
        firstName: 'Report',
        lastName: 'Employee',
        email: 'report@example.com',
        managerId: 'learning-manager',
      },
    ]);
    expect(database.prepare(`
      SELECT desired.source_external_id, desired.delivered_projection
      FROM desired_projections AS desired
      WHERE desired.source_external_id = '102'
    `).get()).toEqual({
      source_external_id: '102',
      delivered_projection: JSON.stringify({
        employeeId: 'emp-102',
        email: 'report@example.com',
        firstName: 'Report',
        lastName: 'Employee',
        managerId: 'learning-manager',
      }),
    });
  });

  it('runs a normal HR-only sync as one update for a changed mapped employee', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 201,
          employeeId: 'EMP-201',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada.before@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-201',
          employeeId: 'EMP-201',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada.before@example.com',
        }],
      },
    });
    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved retained Learning mapping.',
    });

    const result = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 201,
          employeeId: 'EMP-201',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada.after@example.com',
        }],
      }),
      syncRunId: 'normal-sync-201',
    });

    expect(database.prepare(`
      SELECT event_type, status
      FROM triggers
      WHERE id = ?
    `).get(result.transactionId)).toEqual({
      event_type: 'sync-schedule',
      status: 'pending',
    });
    expect(await processPendingTriggers(database)).toBe(1);
    expect(result).toMatchObject({
      status: 'COMPLETE',
      reviewCount: 0,
    });
    expect(database.prepare(`
      SELECT operation, target_id, transformed_payload
      FROM actions
      ORDER BY action_index
      DESC
      LIMIT 1
    `).get()).toEqual({
      operation: 'learning.updateEmployee',
      target_id: 'learning-201',
      transformed_payload: JSON.stringify({
        email: 'ada.after@example.com',
      }),
    });
  });

  it('reviews only an Employee whose non-empty manager is missing', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);

    const result = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          {
            id: 211,
            employeeId: 'EMP-211',
            firstName: 'Independent',
            lastName: 'Employee',
            email: 'independent@example.com',
          },
          {
            id: 212,
            employeeId: 'EMP-212',
            firstName: 'Blocked',
            lastName: 'Report',
            email: 'blocked@example.com',
            managerId: 999,
          },
        ],
      }),
      syncRunId: 'normal-sync-missing-manager',
    });

    expect(result).toMatchObject({
      status: 'PARTIAL',
      reviewCount: 1,
    });
    expect(await processPendingTriggers(database)).toBe(1);
    expect(database.prepare(`
      SELECT operation, transformed_payload
      FROM actions
      ORDER BY action_index
    `).all()).toEqual([{
      operation: 'learning.createEmployee',
      transformed_payload: JSON.stringify({
        employeeId: 'emp-211',
        firstName: 'Independent',
        lastName: 'Employee',
        email: 'independent@example.com',
      }),
    }]);
    expect(database.prepare(`
      SELECT external_id, reconciliation_state
      FROM sync_logs
      WHERE system_id = 'system-hr'
        AND sync_run_id = 'normal-sync-missing-manager'
      ORDER BY external_id
    `).all()).toEqual([
      { external_id: '211', reconciliation_state: 'MAPPED' },
      {
        external_id: '212',
        reconciliation_state: 'PENDING_MANUAL_REVIEW',
      },
    ]);
  });

  it('blocks a report when its manager is in candidate review', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);

    const result = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          {
            id: 219,
            employeeId: 'EMP-219',
            firstName: 'Independent',
            lastName: 'Employee',
            email: 'independent-219@example.com',
          },
          {
            id: 220,
            employeeId: 'EMP-220',
            lastName: 'Reviewed Manager',
            email: 'reviewed-manager@example.com',
          },
          {
            id: 221,
            employeeId: 'EMP-221',
            firstName: 'Dependent',
            lastName: 'Report',
            email: 'dependent-report@example.com',
            managerId: 220,
          },
        ],
      }),
      syncRunId: 'normal-sync-reviewed-manager',
    });

    expect(result).toMatchObject({
      status: 'PARTIAL',
      reviewCount: 2,
    });
    expect(await processPendingTriggers(database)).toBe(1);
    expect(database.prepare(`
      SELECT operation, transformed_payload
      FROM actions
    `).all()).toEqual([{
      operation: 'learning.createEmployee',
      transformed_payload: JSON.stringify({
        employeeId: 'emp-219',
        firstName: 'Independent',
        lastName: 'Employee',
        email: 'independent-219@example.com',
      }),
    }]);
    expect(database.prepare(`
      SELECT external_id
      FROM sync_logs
      WHERE system_id = 'system-hr'
        AND sync_run_id = 'normal-sync-reviewed-manager'
        AND reconciliation_state = 'PENDING_MANUAL_REVIEW'
      ORDER BY external_id
    `).all()).toEqual([
      { external_id: '220' },
      { external_id: '221' },
    ]);
  });

  it('clears an existing manager from an HR snapshot with a blank reference', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          {
            id: 213,
            employeeId: 'EMP-213',
            firstName: 'Alice',
            lastName: 'Manager',
            email: 'alice-manager@example.com',
          },
          {
            id: 214,
            employeeId: 'EMP-214',
            firstName: 'Bob',
            lastName: 'Report',
            email: 'bob-report@example.com',
            managerId: 213,
          },
        ],
      }),
      learningEmployeeSource: {
        listEmployees: () => [
          {
            id: 'learning-213',
            employeeId: 'EMP-213',
            firstName: 'Alice',
            lastName: 'Manager',
            email: 'alice-manager@example.com',
          },
          {
            id: 'learning-214',
            employeeId: 'EMP-214',
            firstName: 'Bob',
            lastName: 'Report',
            email: 'bob-report@example.com',
            managerId: 'learning-213',
          },
        ],
      },
    });
    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved existing manager mapping.',
    });

    const result = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          {
            id: 213,
            employeeId: 'EMP-213',
            firstName: 'Alice',
            lastName: 'Manager',
            email: 'alice-manager@example.com',
          },
          {
            id: 214,
            employeeId: 'EMP-214',
            firstName: 'Bob',
            lastName: 'Report',
            email: 'bob-report@example.com',
            managerId: '   ',
          },
        ],
      }),
      syncRunId: 'normal-sync-clear-manager',
    });

    expect(await processPendingTriggers(database)).toBe(1);
    expect(result).toMatchObject({
      status: 'COMPLETE',
      reviewCount: 0,
    });
    expect(database.prepare(`
      SELECT operation, target_id, transformed_payload
      FROM actions
      WHERE transaction_id = ?
    `).get(result.transactionId)).toEqual({
      operation: 'learning.updateEmployee',
      target_id: 'learning-214',
      transformed_payload: JSON.stringify({ managerId: null }),
    });
  });

  it('fails a cyclic manager snapshot before persisting Actions', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);

    await expect(runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          {
            id: 217,
            employeeId: 'EMP-217',
            firstName: 'Cycle',
            lastName: 'Alpha',
            email: 'cycle-alpha@example.com',
            managerId: 218,
          },
          {
            id: 218,
            employeeId: 'EMP-218',
            firstName: 'Cycle',
            lastName: 'Beta',
            email: 'cycle-beta@example.com',
            managerId: 217,
          },
        ],
      }),
      syncRunId: 'normal-sync-manager-cycle',
    })).rejects.toThrow('Employee manager relationships must be acyclic');
    expect(database.prepare(`
      SELECT COUNT(*) AS count FROM actions
    `).get()).toEqual({ count: 0 });
  });

  it('reuses a retained Learning candidate before creating an Employee', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'retained-learning-202',
          employeeId: 'EMP-202',
          firstName: 'Grace',
          lastName: 'Hopper',
          email: 'grace@example.com',
        }],
      },
      allowEmptySnapshot: true,
    });
    await classifyBootstrapTargetOnly(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      targetSystemRecordId: 'retained-learning-202',
      classification: 'UNMANAGED',
      reviewer: 'release-operator',
      reason: 'Retained Learning-only employee inventory.',
    });
    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved retained Learning-only inventory.',
    });

    const result = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 202,
          employeeId: 'EMP-202',
          firstName: 'Grace',
          lastName: 'Hopper',
          email: 'grace@example.com',
        }],
      }),
      syncRunId: 'normal-sync-202',
    });

    expect(await processPendingTriggers(database)).toBe(1);
    expect(result).toMatchObject({
      status: 'COMPLETE',
      reviewCount: 0,
    });
    expect(database.prepare(`
      SELECT system_id, external_id
      FROM mappings
      WHERE state = 'MAPPED'
      ORDER BY system_id
    `).all()).toEqual([
      { system_id: 'system-hr', external_id: '202' },
      {
        system_id: 'system-learning',
        external_id: 'retained-learning-202',
      },
    ]);
  });

  it('creates valid new employees while isolating invalid and partial candidates', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'retained-learning-205',
          employeeId: 'EMP-205',
          firstName: 'Partial',
          lastName: 'Candidate',
          email: 'retained@example.com',
        }],
      },
      allowEmptySnapshot: true,
    });
    await classifyBootstrapTargetOnly(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      targetSystemRecordId: 'retained-learning-205',
      classification: 'UNMANAGED',
      reviewer: 'release-operator',
      reason: 'Retained inventory candidate.',
    });
    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved retained inventory.',
    });

    const result = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          {
            id: 203,
            employeeId: 'EMP-203',
            firstName: 'Valid',
            lastName: 'Create',
            email: 'valid@example.com',
          },
          {
            id: 204,
            employeeId: 'EMP-204',
            lastName: 'MissingName',
            email: 'missing@example.com',
          },
          {
            id: 205,
            employeeId: 'EMP-205',
            firstName: 'Partial',
            lastName: 'Candidate',
            email: 'changed@example.com',
          },
        ],
      }),
      syncRunId: 'normal-sync-mixed',
    });

    expect(await processPendingTriggers(database)).toBe(1);
    expect(result).toMatchObject({
      status: 'PARTIAL',
      reviewCount: 2,
    });
    expect(database.prepare(`
      SELECT operation, target_id, transformed_payload
      FROM actions
      ORDER BY action_index
    `).all()).toEqual([{
      operation: 'learning.createEmployee',
      target_id: null,
      transformed_payload: JSON.stringify({
        employeeId: 'emp-203',
        firstName: 'Valid',
        lastName: 'Create',
        email: 'valid@example.com',
      }),
    }]);
    expect(database.prepare(`
      SELECT external_id
      FROM mappings
      WHERE system_id = 'system-hr'
        AND state = 'PENDING_MANUAL_REVIEW'
      ORDER BY external_id
    `).all()).toEqual([
      { external_id: '204' },
      { external_id: '205' },
    ]);
  });

  it('completes an HR-only scheduled claim without polling Learning', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const tempDirectory = mkdtempSync(path.join(tmpdir(), 'bridgekit-sync-'));
    const hrPath = path.join(tempDirectory, 'hr.db');
    const schedules = new SyncScheduleService(database);
    const [schedule] = bridgekitSyncSchedules;
    if (schedule === undefined) throw new Error('Missing Bridgekit schedule');
    schedules.register(schedule, new Date('2026-01-10T00:00:00.000Z'));
    const waiting = database.sync.inspectBootstrap({
      processName: schedule.processName,
    });
    const start = await new SyncBootstrapOperatorService(
      createLocalSyncBootstrapOperatorPersistenceGateway(database.sync),
    ).execute({
      kind: 'START',
      processName: schedule.processName,
      bootstrapRunId: waiting.bootstrapRunId,
      expectedRevision: waiting.revision,
    });
    if (!start.ok) throw start.error;
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      bootstrapRunId: waiting.bootstrapRunId,
      syncRunId: waiting.syncRunId,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 206,
          employeeId: 'EMP-206',
          firstName: 'Scheduled',
          lastName: 'Employee',
          email: 'before@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-206',
          employeeId: 'EMP-206',
          firstName: 'Scheduled',
          lastName: 'Employee',
          email: 'before@example.com',
        }],
      },
    });
    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved scheduled normal run.',
    });
    const hrDatabase = new Database(hrPath);
    hrDatabase.exec(`
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY,
        employee_id TEXT,
        first_name TEXT,
        last_name TEXT,
        email TEXT
      );
      INSERT INTO employees (
        id, employee_id, first_name, last_name, email
      ) VALUES (
        206, 'EMP-206', 'Scheduled', 'Employee', 'after@example.com'
      );
    `);
    hrDatabase.close();

    try {
      let syncRunId: string | undefined;
      let triggerId: string | undefined;
      const processed = await new SyncScheduleWorker(
        schedules,
        [schedule],
        {
          owner: 'schedule-worker-test',
          now: new Date('2026-01-10T01:00:00.000Z'),
          processClaim: async (claim, signal) => {
            syncRunId = claim.id;
            triggerId = claim.triggerId;
            expect(claim.phase).toBe('POLLING');
            expect(signal).toBeInstanceOf(AbortSignal);
            expect(signal.aborted).toBe(false);
            return processHrEmployeeSyncClaim(
              database,
              {
                hr: {
                  type: 'sqlite',
                  connectionString: hrPath,
                },
              },
              claim,
              signal,
            );
          },
        },
      ).run();
      if (syncRunId === undefined || triggerId === undefined) {
        throw new Error('Expected an activated schedule claim');
      }
      expect(processed).toBe(1);

      expect(database.prepare(`
        SELECT phase, completed_at, trigger_id
        FROM sync_runs
        WHERE id = ?
      `).get(syncRunId)).toEqual({
        phase: 'ACTIONS_READY',
        completed_at: null,
        trigger_id: expect.any(String),
      });
      expect(await processPendingTriggers(database)).toBe(1);
      expect(database.prepare(`
        SELECT phase, completed_at
        FROM sync_runs
        WHERE id = ?
      `).get(syncRunId)).toMatchObject({
        phase: 'PARTIAL',
        completed_at: expect.any(String),
      });
      expect(database.prepare(`
        SELECT operation, target_id
        FROM actions
        WHERE transaction_id = ?
      `).get(triggerId)).toEqual({
        operation: 'learning.updateEmployee',
        target_id: 'learning-206',
      });
      database.prepare(`
        UPDATE actions
        SET status = 'SUCCESS'
        WHERE transaction_id = ?
      `).run(triggerId);
      database.sync.updateDeliveryStatus(triggerId);
      expect(database.prepare(`
        SELECT phase
        FROM sync_runs
        WHERE id = ?
      `).get(syncRunId)).toEqual({
        phase: 'COMPLETE',
      });
    } finally {
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  it('reviews a mapped HR identity instead of recreating without a target', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 207,
          employeeId: 'EMP-207',
          firstName: 'Mapped',
          lastName: 'MissingTarget',
          email: 'mapped@example.com',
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
      reason: 'Approved initial create plan.',
    });
    database.prepare(`
      DELETE FROM actions
    `).run();

    const result = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 207,
          employeeId: 'EMP-207',
          firstName: 'Mapped',
          lastName: 'MissingTarget',
          email: 'mapped@example.com',
        }],
      }),
      syncRunId: 'normal-sync-missing-target',
    });

    expect(await processPendingTriggers(database)).toBe(1);
    expect(result).toMatchObject({
      status: 'PARTIAL',
      reviewCount: 1,
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count FROM actions
    `).get()).toEqual({ count: 0 });
    expect(database.prepare(`
      SELECT reconciliation_state
      FROM sync_logs
      WHERE system_id = 'system-hr'
        AND external_id = '207'
        AND sync_run_id = 'normal-sync-missing-target'
    `).get()).toEqual({
      reconciliation_state: 'PENDING_MANUAL_REVIEW',
    });
  });

  it('turns authoritative HR absence into a Learning deactivation', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 208,
          employeeId: 'EMP-208',
          firstName: 'Absent',
          lastName: 'Employee',
          email: 'absent@example.com',
        }],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-208',
          employeeId: 'EMP-208',
          firstName: 'Absent',
          lastName: 'Employee',
          email: 'absent@example.com',
        }],
      },
    });
    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved mapped employee.',
    });

    const result = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [],
      }),
      syncRunId: 'normal-sync-absence',
      allowEmptySnapshot: true,
    });

    expect(await processPendingTriggers(database)).toBe(1);
    expect(result).toMatchObject({
      status: 'COMPLETE',
      reviewCount: 0,
    });
    expect(database.prepare(`
      SELECT operation, target_id, transformed_payload
      FROM actions
      WHERE transaction_id = ?
      ORDER BY action_index
    `).all(result.transactionId)).toEqual([{
      operation: 'learning.deactivateEmployee',
      target_id: 'learning-208',
      transformed_payload: JSON.stringify({}),
    }]);
    expect(database.prepare(`
      SELECT state
      FROM mappings
      WHERE entity_id = 'entity-employee'
        AND system_id IN ('system-hr', 'system-learning')
      ORDER BY system_id
    `).all()).toEqual([
      { state: 'MAPPED' },
      { state: 'MAPPED' },
    ]);
    expect(database.prepare(`
      SELECT deleted_at
      FROM employees
    `).get()).toEqual({ deleted_at: null });
  });

  it('reactivates the same canonical Employee when its HR record reappears', async () => {
    const database = await initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const hrEmployee = {
      id: 209,
      employeeId: 'EMP-209',
      firstName: 'Returning',
      lastName: 'Employee',
      email: 'returning@example.com',
    };
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [hrEmployee],
      }),
      learningEmployeeSource: {
        listEmployees: () => [{
          id: 'learning-209',
          employeeId: 'EMP-209',
          firstName: 'Returning',
          lastName: 'Employee',
          email: 'returning@example.com',
        }],
      },
    });
    await activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved returning employee mapping.',
    });
    const original = database.prepare(`
      SELECT internal_id
      FROM mappings
      WHERE system_id = 'system-hr' AND external_id = '209'
    `).get() as { internal_id: string };

    const absence = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [],
      }),
      syncRunId: 'normal-sync-returning-absence',
      allowEmptySnapshot: true,
    });
    await processPendingTriggers(database);
    await new ActionDelivery(database, {
      appClient: new AppDatabaseClient(
        database,
        personEmployeeEntityPersistence,
      ),
      operationRegistry: createPersonEmployeeActionOperationRegistry(),
      deliver: async () => ({
        status: 'success',
        externalId: 'learning-209',
      }),
    }).processPending();
    expect(database.prepare(`
      SELECT deleted_at FROM employees WHERE id = ?
    `).get(original.internal_id)).toMatchObject({
      deleted_at: expect.any(String),
    });
    expect(absence.status).toBe('COMPLETE');

    const result = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          ...hrEmployee,
          employeeId: 'EMP-209-CHANGED',
          firstName: 'Returned',
          email: 'returned@example.com',
        }],
      }),
      syncRunId: 'normal-sync-returning-present',
    });
    expect(result).toMatchObject({
      status: 'COMPLETE',
      reviewCount: 0,
    });

    expect(database.prepare(`
      SELECT internal_id, state
      FROM mappings
      WHERE system_id = 'system-hr'
        AND external_id = '209'
        AND state = 'MAPPED'
    `).get()).toEqual({
      internal_id: original.internal_id,
      state: 'MAPPED',
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count, deleted_at
      FROM employees
      GROUP BY deleted_at
    `).get()).toEqual({
      count: 1,
      deleted_at: null,
    });
    expect(database.prepare(`
      SELECT employee_id FROM employees WHERE id = ?
    `).get(original.internal_id)).toEqual({
      employee_id: 'emp-209-changed',
    });
    await processPendingTriggers(database);
    expect(database.prepare(`
      SELECT operation, target_id, transformed_payload
      FROM actions
      WHERE transaction_id = ?
    `).get(result.transactionId)).toEqual({
      operation: 'learning.updateEmployee',
      target_id: 'learning-209',
      transformed_payload: JSON.stringify({
        employeeId: 'emp-209-changed',
        firstName: 'Returned',
        email: 'returned@example.com',
        active: true,
      }),
    });
  });

  it('reactivates an unchanged Learning Employee on reappearance', () => {
    const projection = {
      employeeId: 'EMP-209',
      firstName: 'Returning',
      lastName: 'Employee',
      email: 'returning@example.com',
    };
    const actions = createHrEmployeeSyncActions([{
      sourceSystemRecordId: '209',
      sourcePayload: { id: 209, ...projection },
      desiredProjection: projection,
      deliveredProjection: projection,
      targetSystemRecordId: 'learning-209',
      sourcePollingRunId: 'source-return',
      targetPollingRunId: 'target-return',
      targetNeedsActivation: true,
    }], new Map([['209', 'employee-209']]));

    expect(actions).toMatchObject([{
      action: {
        operation: 'learning.updateEmployee',
        targetId: 'learning-209',
        transformedPayload: { active: true },
      },
    }]);
  });

  it('resolves an existing manager through its Learning mapping', () => {
    const manager = {
      sourceSystemRecordId: '215',
      sourcePayload: {
        id: 215,
        employeeId: 'EMP-215',
        firstName: 'Mapped',
        lastName: 'Manager',
        email: 'mapped-manager@example.com',
      },
      desiredProjection: {
        employeeId: 'EMP-215',
        firstName: 'Mapped',
        lastName: 'Manager',
        email: 'mapped-manager@example.com',
      },
      deliveredProjection: {
        employeeId: 'EMP-215',
        firstName: 'Mapped',
        lastName: 'Manager',
        email: 'mapped-manager@example.com',
      },
      targetSystemRecordId: 'learning-manager-215',
      sourcePollingRunId: 'source-mapped-manager',
      targetPollingRunId: 'target-mapped-manager',
    };
    const report = {
      sourceSystemRecordId: '216',
      sourcePayload: {
        id: 216,
        employeeId: 'EMP-216',
        firstName: 'Mapped',
        lastName: 'Report',
        email: 'mapped-report@example.com',
        managerId: 215,
      },
      desiredProjection: {
        employeeId: 'EMP-216',
        firstName: 'Mapped',
        lastName: 'Report',
        email: 'mapped-report@example.com',
        managerId: 215,
      },
      deliveredProjection: {
        employeeId: 'EMP-216',
        firstName: 'Mapped',
        lastName: 'Report',
        email: 'mapped-report@example.com',
        managerId: 'learning-old-manager',
      },
      targetSystemRecordId: 'learning-report-216',
      sourcePollingRunId: 'source-mapped-report',
      targetPollingRunId: 'target-mapped-report',
    };

    const actions = createHrEmployeeSyncActions(
      [manager, report],
      new Map([
        ['215', 'employee-215'],
        ['216', 'employee-216'],
      ]),
    );

    expect(actions).toMatchObject([{
      sourceSystemRecordId: '216',
      action: {
        operation: 'learning.updateEmployee',
        targetId: 'learning-report-216',
        transformedPayload: {
          managerId: 'learning-manager-215',
        },
        mappingIntent: {
          deliveredProjection: {
            managerId: 'learning-manager-215',
          },
        },
      },
    }]);
    expect(actions[0]?.action).not.toHaveProperty(
      'dependencyActionIndexes',
    );
  });

  it.each([null, '   '])(
    'clears an existing Learning manager for an explicit %s HR reference',
    (managerId) => {
      const actions = createHrEmployeeSyncActions([{
        sourceSystemRecordId: '210',
        sourcePayload: {
          id: 210,
          employeeId: 'EMP-210',
          firstName: 'Cleared',
          lastName: 'Report',
          email: 'cleared@example.com',
          managerId,
        },
        desiredProjection: {
          employeeId: 'EMP-210',
          firstName: 'Cleared',
          lastName: 'Report',
          email: 'cleared@example.com',
          managerId,
        },
        deliveredProjection: {
          employeeId: 'EMP-210',
          firstName: 'Cleared',
          lastName: 'Report',
          email: 'cleared@example.com',
          managerId: 'learning-manager',
        },
        targetSystemRecordId: 'learning-210',
        sourcePollingRunId: 'source-clear',
        targetPollingRunId: 'target-clear',
      }], new Map([['210', 'employee-210']]));

      expect(actions).toMatchObject([{
        action: {
          operation: 'learning.updateEmployee',
          targetId: 'learning-210',
          transformedPayload: { managerId: null },
          mappingIntent: {
            deliveredProjection: {
              employeeId: 'EMP-210',
              firstName: 'Cleared',
              lastName: 'Report',
              email: 'cleared@example.com',
            },
          },
        },
      }]);
    },
  );
});

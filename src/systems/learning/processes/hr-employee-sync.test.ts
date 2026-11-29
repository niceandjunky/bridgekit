// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest';
import type { DatabaseConnection } from '../../../engine/persistence/database.js';
import { initializeDatabase } from '../../../engine/persistence/database.js';
import { getPersonEmployeeRegistry } from '../../contracts/person-employee.registry.js';
import { personEmployeeEntityPersistence } from '../../app/entity-persistence.js';
import {
  activateEmployeeBootstrap,
  runEmployeeBootstrap,
} from '../../app/sync/employee-bootstrap.js';
import {
  createBridgekitProcessReactionRegistry,
} from '../../contribution.js';
import {
  approveBootstrapMapping,
} from '../../app/sync/bootstrap-review.js';
import {
  createPersonEmployeeActionOperationRegistry,
} from '../../contracts/person-employee.registry.js';
import {
  AppDatabaseClient,
} from '../../../engine/webhooks/app-client.js';
import {
  ActionDelivery,
  type DeliveryRequest,
} from '../../../engine/webhooks/action-delivery.js';

describe('HR Employee bootstrap activation', () => {
  const databases: DatabaseConnection[] = [];

  afterEach(() => {
    for (const database of databases.splice(0)) {
      if (database.open) database.close();
    }
  });

  it('materializes an HR-only employee and creates its Learning Action atomically', async () => {
    const database = initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrEmployeeSource: {
        listEmployees: () => [{
          id: 42,
          employeeId: 'EMP-42',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      },
      learningEmployeeSource: {
        listEmployees: () => [],
      },
      allowEmptySnapshot: true,
      contractRegistry: getPersonEmployeeRegistry(),
    });

    const result = activateEmployeeBootstrap(database, {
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
      SELECT source_system, event_type, status FROM triggers
    `).get()).toEqual({
      source_system: 'hr',
      event_type: 'employee-bootstrap-activated',
      status: 'processed',
    });
  });

  it('creates updates only for actual desired-state differences', async () => {
    const database = initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrEmployeeSource: {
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
      },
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

    activateEmployeeBootstrap(database, {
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
    const database = initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrEmployeeSource: {
        listEmployees: () => [{
          id: 10,
          employeeId: 'EMP-10',
          firstName: 'Casey',
          lastName: 'Morgan',
          email: 'casey@example.com',
        }],
      },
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

    activateEmployeeBootstrap(database, {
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
  });

  it('rolls back activation and source materialization when Action persistence fails', async () => {
    const database = initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrEmployeeSource: {
        listEmployees: () => [{
          id: 77,
          employeeId: 'EMP-77',
          firstName: 'Rollback',
          lastName: 'Employee',
          email: 'rollback@example.com',
        }],
      },
      learningEmployeeSource: {
        listEmployees: () => [],
      },
      allowEmptySnapshot: true,
      contractRegistry: getPersonEmployeeRegistry(),
    });
    database.tar.logActionSet = () => {
      throw new Error('Action persistence unavailable');
    };

    expect(() => activateEmployeeBootstrap(database, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved rollback case.',
    })).toThrow('Action persistence unavailable');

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
      SELECT status FROM sync_bootstrap_runs WHERE id = ?
    `).get(report.bootstrapRunId)).toEqual({
      status: 'AWAITING_ACTIVATION',
    });
  });

  it('updates changed employeeId without replacing mapping identity', async () => {
    const database = initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrEmployeeSource: {
        listEmployees: () => [{
          id: 91,
          employeeId: 'EMP-91-NEW',
          firstName: 'Identity',
          lastName: 'Stable',
          email: 'identity@example.com',
        }],
      },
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
    approveBootstrapMapping(database, {
      bootstrapRunId: report.bootstrapRunId,
      sourceSystemRecordId: '91',
      targetSystemRecordId: 'learning-generated-91',
      reviewer: 'identity-operator',
      reason: 'Verified the generated Learning ID.',
    });

    activateEmployeeBootstrap(database, {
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
    const database = initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    databases.push(database);
    const report = await runEmployeeBootstrap({
      appDatabase: database,
      hrEmployeeSource: {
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
      },
      learningEmployeeSource: {
        listEmployees: () => [],
      },
      allowEmptySnapshot: true,
      contractRegistry: getPersonEmployeeRegistry(),
    });
    activateEmployeeBootstrap(database, {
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
});

// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest';
import type { DatabaseConnection } from '../../src/persistence/database.js';
import { executeSyncPersistenceCommand, initializeDatabase } from '../../src/persistence/database.js';

const databases: DatabaseConnection[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close();
  }
});

function arrangeActivationPlan(database: DatabaseConnection): void {
  database.exec(`
    INSERT INTO systems (id, name, type)
    VALUES
      ('orders', 'Orders', 'api'),
      ('fulfillment', 'Fulfillment', 'api');
    INSERT INTO entities (id, name, zod_schema)
    VALUES ('order', 'Order', '{}');
    INSERT INTO polling_runs (
      id, system_id, entity_id, completed_at, record_count, status
    ) VALUES
      ('poll-source-3', 'orders', 'order', CURRENT_TIMESTAMP, 1, 'SUCCESS'),
      ('poll-target-3', 'fulfillment', 'order', CURRENT_TIMESTAMP, 0, 'SUCCESS');
    INSERT INTO sync_schedules (
      process_name, source_system, event_type, recurrence,
      time_zone, enabled, next_due_at
    ) VALUES (
      'orders-to-fulfillment', 'orders', 'orders-sync',
      '{"type":"daily","localTime":"01:00"}', 'UTC', 0,
      '2099-01-01 01:00:00'
    );
    INSERT INTO sync_bootstrap_runs (
      id, process_name, source_system_id, target_system_id, entity_id,
      sync_run_id, source_polling_run_id, target_polling_run_id,
      status, schedule_was_enabled
    ) VALUES (
      'bootstrap-run-3', 'orders-to-fulfillment',
      'orders', 'fulfillment', 'order', 'sync-run-3',
      'poll-source-3', 'poll-target-3', 'AWAITING_ACTIVATION', 1
    );
    INSERT INTO sync_logs (
      id, system_id, entity_id, external_id, payload, identity_projection,
      transfer_projection, source_representation, sync_run_id, polling_run_id
    ) VALUES (
      'source-log-3', 'orders', 'order', 'order-1', '{}',
      '{"email":"one@example.test"}', '{"name":"One"}', '{}',
      'sync-run-3', 'poll-source-3'
    );
    INSERT INTO sync_bootstrap_outcomes (
      bootstrap_run_id, system_id, external_id, outcome, reason,
      candidate_ids, evidence, proposal
    ) VALUES (
      'bootstrap-run-3', 'orders', 'order-1', 'PLANNED_CREATE',
      'NO_MATCH', '[]', '{}', '{}'
    );
  `);
}

describe('Sync Bootstrap activation persistence', () => {
  it('rejects lifecycle commands outside Bootstrap execution', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    arrangeActivationPlan(database);
    const inspection = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    expect(() => executeSyncPersistenceCommand(database.sync, {
      kind: 'BEGIN_BOOTSTRAP',
      bootstrapRunId: 'replacement-run',
      processName: 'orders-to-fulfillment',
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      entityId: 'order',
      syncRunId: 'replacement-sync',
    })).toThrowError(expect.objectContaining({
      code: 'INVALID_PHASE',
    }));
    expect(() => executeSyncPersistenceCommand(database.sync, {
      kind: 'FAIL_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-3',
      expectedRevision: inspection.revision,
      message: 'cannot fail an activation-ready run',
    })).toThrowError(expect.objectContaining({
      code: 'INVALID_PHASE',
    }));
    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'BOOTSTRAPPING'
      WHERE id = 'bootstrap-run-3'
    `).run();
    expect(() => executeSyncPersistenceCommand(database.sync, {
      kind: 'BEGIN_BOOTSTRAP',
      bootstrapRunId: 'replacement-run',
      processName: 'orders-to-fulfillment',
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      entityId: 'order',
      syncRunId: 'replacement-sync',
    })).toThrowError(expect.objectContaining({
      code: 'INVALID_PHASE',
    }));
    expect(database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    })).toMatchObject({
      bootstrapRunId: 'bootstrap-run-3',
      phase: 'BOOTSTRAPPING',
    });
  });

  it('fails explicitly when no activation contribution is registered', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, source_polling_run_id, target_polling_run_id, status
      ) VALUES (
        'bootstrap-run-missing', 'orders-to-fulfillment',
        'orders', 'fulfillment', 'order', 'sync-run-missing',
        'poll-source-missing', 'poll-target-missing', 'AWAITING_ACTIVATION'
      );
    `);
    const inspection = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    expect(() => executeSyncPersistenceCommand(database.sync, {
      kind: 'ACTIVATE_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-missing',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-missing',
      expectedTargetPollingRunId: 'poll-target-missing',
      reviewer: 'operator@example.test',
      reason: 'approve activation',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).toThrow(/No Bootstrap activation contribution.*registered/);
  });

  it('activates through a registered contribution and records its TAR effects', () => {
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      {
        bootstrapActivation: {
          processName: 'orders-to-fulfillment',
          contribute: (plan) => {
            expect(plan.records).toHaveLength(1);
            return {
              sourceSystem: 'orders',
              eventType: 'orders-bootstrap-activated',
              sourceId: 'order-1',
              payload: { bootstrapRunId: 'bootstrap-run-3' },
              actions: [{
                actionIndex: 0,
                targetSystem: 'fulfillment',
                transformedPayload: { orderId: 'order-1' },
                operation: 'fulfillment.createOrder',
              }],
            };
          },
        },
      },
    );
    databases.push(database);
    arrangeActivationPlan(database);
    const inspection = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    const result = executeSyncPersistenceCommand(database.sync, {
      kind: 'ACTIVATE_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-3',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-3',
      expectedTargetPollingRunId: 'poll-target-3',
      reviewer: 'operator@example.test',
      reason: 'approve activation',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    });

    expect(result).toMatchObject({
      bootstrapRunId: 'bootstrap-run-3',
      phase: 'SUCCESS',
      deliveryStatus: 'PENDING',
    });
    expect(database.prepare(`
      SELECT source_system, event_type, status
      FROM triggers
      WHERE id = 'bootstrap-run-3'
    `).get()).toEqual({
      source_system: 'orders',
      event_type: 'orders-bootstrap-activated',
      status: 'processed',
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM actions
      WHERE transaction_id = 'bootstrap-run-3'
    `).get()).toEqual({ count: 1 });
  });

  it('rolls back activation state and schedule when a contribution fails', () => {
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      {
        bootstrapActivation: {
          processName: 'orders-to-fulfillment',
          contribute: () => {
            throw new Error('Client Project activation failed');
          },
        },
      },
    );
    databases.push(database);
    arrangeActivationPlan(database);
    const inspection = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    expect(() => executeSyncPersistenceCommand(database.sync, {
      kind: 'ACTIVATE_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-3',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-3',
      expectedTargetPollingRunId: 'poll-target-3',
      reviewer: 'operator@example.test',
      reason: 'approve activation',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).toThrow(/contribution failed/);

    expect(database.prepare(`
      SELECT status, delivery_status
      FROM sync_bootstrap_runs
      WHERE id = 'bootstrap-run-3'
    `).get()).toEqual({
      status: 'AWAITING_ACTIVATION',
      delivery_status: 'PENDING',
    });
    expect(database.prepare(`
      SELECT enabled
      FROM sync_schedules
      WHERE process_name = 'orders-to-fulfillment'
    `).get()).toEqual({ enabled: 0 });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM triggers
      WHERE id = 'bootstrap-run-3'
    `).get()).toEqual({ count: 0 });
  });

  it('preserves successful zero-Action activation', () => {
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      {
        bootstrapActivation: {
          processName: 'orders-to-fulfillment',
          contribute: () => ({
            sourceSystem: 'orders',
            eventType: 'orders-bootstrap-activated',
            sourceId: 'no-work',
            payload: { bootstrapRunId: 'bootstrap-run-3' },
            actions: [],
          }),
        },
      },
    );
    databases.push(database);
    arrangeActivationPlan(database);
    const inspection = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    const result = executeSyncPersistenceCommand(database.sync, {
      kind: 'ACTIVATE_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-3',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-3',
      expectedTargetPollingRunId: 'poll-target-3',
      reviewer: 'operator@example.test',
      reason: 'approve no-work activation',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    });

    expect(result).toMatchObject({
      bootstrapRunId: 'bootstrap-run-3',
      phase: 'SUCCESS',
      deliveryStatus: 'SUCCESS',
      triggerId: 'bootstrap-run-3',
      actionCount: 0,
    });
  });

  it('rolls back activation when TAR persistence rejects the Action set', () => {
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      {
        bootstrapActivation: {
          processName: 'orders-to-fulfillment',
          contribute: () => ({
            sourceSystem: 'orders',
            eventType: 'orders-bootstrap-activated',
            sourceId: 'invalid-action-set',
            payload: { bootstrapRunId: 'bootstrap-run-3' },
            actions: [{
              actionIndex: 0,
              targetSystem: 'fulfillment',
              transformedPayload: { orderId: 'order-1' },
              operation: 'fulfillment.createOrder',
              dependencyActionIndexes: [1],
            }],
          }),
        },
      },
    );
    databases.push(database);
    arrangeActivationPlan(database);
    const inspection = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    expect(() => executeSyncPersistenceCommand(database.sync, {
      kind: 'ACTIVATE_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-3',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-3',
      expectedTargetPollingRunId: 'poll-target-3',
      reviewer: 'operator@example.test',
      reason: 'attempt invalid activation',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).toThrow(/depends on missing Action/i);

    expect(database.prepare(`
      SELECT status
      FROM sync_bootstrap_runs
      WHERE id = 'bootstrap-run-3'
    `).get()).toEqual({ status: 'AWAITING_ACTIVATION' });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM triggers
      WHERE id = 'bootstrap-run-3'
    `).get()).toEqual({ count: 0 });
  });

  it('reports over-aged activation evidence as stale', () => {
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      {
        bootstrapActivation: {
          processName: 'orders-to-fulfillment',
          contribute: () => {
            throw new Error('stale evidence must not reach the contribution');
          },
        },
      },
    );
    databases.push(database);
    arrangeActivationPlan(database);
    const inspection = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    expect(() => executeSyncPersistenceCommand(database.sync, {
      kind: 'ACTIVATE_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-3',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-3',
      expectedTargetPollingRunId: 'poll-target-3',
      reviewer: 'operator@example.test',
      reason: 'attempt stale activation',
      maximumSnapshotAgeMs: 0,
      now: new Date(Date.now() + 120_000),
    })).toThrowError(expect.objectContaining({
      code: 'STALE_EVIDENCE',
    }));
  });

  it('rejects activation while a current review case remains unresolved', () => {
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      {
        bootstrapActivation: {
          processName: 'orders-to-fulfillment',
          contribute: () => {
            throw new Error('activation must not reach the contribution');
          },
        },
      },
    );
    databases.push(database);
    arrangeActivationPlan(database);
    database.exec(`
      UPDATE sync_bootstrap_runs
      SET status = 'AWAITING_REVIEW'
      WHERE id = 'bootstrap-run-3';
      INSERT INTO sync_bootstrap_review_cases (
        id, bootstrap_run_id, system_id, external_id, reason,
        candidate_ids, state, required_for_activation, snapshot_status,
        proposal
      ) VALUES (
        'case-open-3', 'bootstrap-run-3', 'orders', 'order-1',
        'AMBIGUOUS', '["candidate-1"]', 'OPEN', 1, 'CURRENT',
        '{"kind":"REVIEW_MAPPING"}'
      );
    `);
    const inspection = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    expect(() => executeSyncPersistenceCommand(database.sync, {
      kind: 'ACTIVATE_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-3',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-3',
      expectedTargetPollingRunId: 'poll-target-3',
      reviewer: 'operator@example.test',
      reason: 'attempt activation',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).toThrow(/unresolved review cases/i);
  });

  it('records caller-owned provenance and the persisted Action count', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);

    executeSyncPersistenceCommand(database.sync, {
      kind: 'RECORD_SYNC_PROCESS',
      transactionId: 'bootstrap-run-1',
      sourceSystem: 'orders',
      eventType: 'orders-bootstrap-activated',
      sourceId: 'order-activation-1',
      payload: { bootstrapRunId: 'bootstrap-run-1' },
      createTrigger: true,
    });
    const result = executeSyncPersistenceCommand(database.sync, {
      kind: 'RECORD_SYNC_ACTION_SET',
      transactionId: 'bootstrap-run-1',
      actions: [{
        actionIndex: 0,
        targetSystem: 'fulfillment',
        transformedPayload: { orderId: 'order-1' },
        operation: 'fulfillment.createOrder',
      }],
    });

    expect(result).toMatchObject({
      occurrenceId: 'bootstrap-run-1',
      state: 'RECORDED_1',
    });
    expect(database.prepare(`
      SELECT source_system, event_type, source_id, status
      FROM triggers
      WHERE id = ?
    `).get('bootstrap-run-1')).toEqual({
      source_system: 'orders',
      event_type: 'orders-bootstrap-activated',
      source_id: 'order-activation-1',
      status: 'pending',
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM actions
      WHERE transaction_id = ?
    `).get('bootstrap-run-1')).toEqual({
      count: 1,
    });
  });

  it('reports missing approved records with generic activation terminology', () => {
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      {
        bootstrapActivation: {
          processName: 'orders-to-fulfillment',
          contribute: () => {
            throw new Error('missing approved records must fail first');
          },
        },
      },
    );
    databases.push(database);
    database.exec(`
      INSERT INTO systems (id, name, type)
      VALUES
        ('system-source', 'Source', 'api'),
        ('system-target', 'Target', 'api');
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('entity-order', 'Order', '{}');
      INSERT INTO polling_runs (
        id, system_id, entity_id, completed_at, record_count, status
      ) VALUES
        ('poll-source', 'system-source', 'entity-order', CURRENT_TIMESTAMP, 1, 'SUCCESS'),
        ('poll-target', 'system-target', 'entity-order', CURRENT_TIMESTAMP, 0, 'SUCCESS');
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, source_polling_run_id, target_polling_run_id, status
      ) VALUES (
        'bootstrap-run-2', 'orders-to-fulfillment',
        'system-source', 'system-target', 'entity-order', 'sync-run-2',
        'poll-source', 'poll-target', 'AWAITING_ACTIVATION'
      );
      INSERT INTO sync_logs (
        id, system_id, entity_id, external_id, payload, identity_projection,
        transfer_projection, source_representation, sync_run_id, polling_run_id
      ) VALUES (
        'source-log-1', 'system-source', 'entity-order', 'order-1', '{}',
        '{}', '{}', '{}', 'sync-run-2', 'poll-source'
      );
      INSERT INTO sync_bootstrap_outcomes (
        bootstrap_run_id, system_id, external_id, outcome, reason,
        candidate_ids, proposal
      ) VALUES (
        'bootstrap-run-2', 'system-source', 'order-1', 'AUTO_MATCH',
        'EXACT_MATCH', '["missing-target-record"]',
        '{"targetSystemRecordId":"missing-target-record"}'
      );
    `);

    const inspection = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });
    expect(() => executeSyncPersistenceCommand(database.sync, {
      kind: 'ACTIVATE_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-2',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source',
      expectedTargetPollingRunId: 'poll-target',
      reviewer: 'operator@example.test',
      reason: 'activate missing target',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).toThrow(
        'Approved Target System Record missing-target-record was not found ' +
          'in the Canonical Entity snapshot',
    );
  });
});

// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest';
import {
  initializeDatabase,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import {
  allAppDatabaseCases,
  openTestAppPersistence,
} from '../support/live-app-database.js';
import {
  createLocalSyncBootstrapOperatorPersistenceGateway,
  SyncBootstrapOperatorService,
} from '../../src/sync/bootstrap-operator.js';
import { persistActionSet } from
  '../../src/persistence/engine-tar.js';
import type {
  ResolvedSyncBootstrapOperatorCommand,
  SyncBootstrapOperatorPersistence,
} from '../../src/contracts/sync-persistence.js';

const databases: DatabaseConnection[] = [];

async function executeBootstrapOperatorCommand(
  persistence: SyncBootstrapOperatorPersistence,
  command: ResolvedSyncBootstrapOperatorCommand,
) {
  return (await persistence.executeBootstrapOperatorCommand(command))
    .inspection;
}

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
  it('activates the operator-approved candidate from ambiguous evidence',
    async () => {
      let activatedRecords: unknown;
      const database = initializeDatabase(
        ':memory:',
        undefined,
        undefined,
        {
          bootstrapActivation: {
            processName: 'orders-to-fulfillment',
            contribute: (plan) => {
              activatedRecords = plan.records;
              return {
                sourceSystem: 'orders',
                eventType: 'orders-bootstrap-activated',
                sourceId: 'approved-target',
                payload: {},
                actions: [],
              };
            },
          },
          bootstrapRefresh: {
            processName: 'orders-to-fulfillment',
            refresh: async () => report,
          },
        },
      );
      databases.push(database);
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
          ('poll-source-approved', 'orders', 'order',
           CURRENT_TIMESTAMP, 1, 'SUCCESS'),
          ('poll-target-approved', 'fulfillment', 'order',
           CURRENT_TIMESTAMP, 2, 'SUCCESS');
        INSERT INTO sync_bootstrap_runs (
          id, process_name, source_system_id, target_system_id, entity_id,
          sync_run_id, status
        ) VALUES (
          'bootstrap-approved', 'orders-to-fulfillment',
          'orders', 'fulfillment', 'order', 'sync-approved', 'BOOTSTRAPPING'
        );
        INSERT INTO sync_logs (
          id, system_id, entity_id, external_id, payload,
          identity_projection, transfer_projection, source_representation,
          sync_run_id, polling_run_id
        ) VALUES
          ('source-approved', 'orders', 'order', 'order-1',
           '{"id":"order-1"}', '{"email":"one@example.test"}',
           '{"name":"One"}', '{}', 'sync-approved', 'poll-source-approved'),
          ('target-approved-1', 'fulfillment', 'order', 'fulfillment-1',
           '{}', '{"email":"candidate-1@example.test"}',
           '{"name":"Candidate One"}', '{}', 'sync-approved',
           'poll-target-approved'),
          ('target-approved-2', 'fulfillment', 'order', 'fulfillment-2',
           '{}', '{"email":"one@example.test"}',
           '{"name":"Candidate Two"}', '{}', 'sync-approved',
           'poll-target-approved');
      `);
      const begun = database.sync.inspectBootstrap({
        processName: 'orders-to-fulfillment',
      });
      const report = {
        bootstrapRunId: 'bootstrap-approved',
        processName: 'orders-to-fulfillment',
        sourceSystemId: 'orders',
        targetSystemId: 'fulfillment',
        syncRunId: 'sync-approved',
        sourcePollingRunId: 'poll-source-approved',
        targetPollingRunId: 'poll-target-approved',
        status: 'PARTIAL' as const,
        records: [
          {
            systemId: 'orders',
            externalId: 'order-1',
            outcome: 'PENDING_MANUAL_REVIEW' as const,
            reason: 'AMBIGUOUS',
            candidateIds: ['fulfillment-1', 'fulfillment-2'],
          },
          {
            systemId: 'fulfillment',
            externalId: 'fulfillment-1',
            outcome: 'PENDING_MANUAL_REVIEW' as const,
            reason: 'AMBIGUOUS',
            candidateIds: ['order-1'],
          },
          {
            systemId: 'fulfillment',
            externalId: 'fulfillment-2',
            outcome: 'PENDING_MANUAL_REVIEW' as const,
            reason: 'AMBIGUOUS',
            candidateIds: ['order-1'],
          },
        ],
        counts: {
          total: 3,
          autoMatches: 0,
          plannedCreates: 0,
          unmanaged: 0,
          pendingManualReview: 3,
        },
      };
      const reviewing = database.sync.completeBootstrap({
        processName: report.processName,
        bootstrapRunId: report.bootstrapRunId,
        expectedRevision: begun.revision,
        report,
      });
      const approved = await executeBootstrapOperatorCommand(database.sync, {
        kind: 'REVIEW',
        decision: 'APPROVE',
        processName: report.processName,
        bootstrapRunId: report.bootstrapRunId,
        expectedRevision: reviewing.revision,
        expectedSourcePollingRunId: report.sourcePollingRunId,
        expectedTargetPollingRunId: report.targetPollingRunId,
        sourceSystemRecordId: 'order-1',
        targetSystemRecordId: 'fulfillment-2',
        reviewer: 'operator@example.test',
        reason: 'select the reviewed candidate',
      });
      const resolved = await executeBootstrapOperatorCommand(database.sync, {
        kind: 'REVIEW',
        decision: 'REJECT',
        processName: report.processName,
        bootstrapRunId: report.bootstrapRunId,
        expectedRevision: approved.revision,
        expectedSourcePollingRunId: report.sourcePollingRunId,
        expectedTargetPollingRunId: report.targetPollingRunId,
        sourceSystemRecordId: 'order-1',
        targetSystemRecordId: 'fulfillment-1',
        reviewer: 'operator@example.test',
        reason: 'reject the other candidate',
      });
      const refreshed = await executeBootstrapOperatorCommand(database.sync, {
        kind: 'REFRESH',
        processName: report.processName,
        bootstrapRunId: report.bootstrapRunId,
        expectedRevision: resolved.revision,
        snapshot: 'source',
      });

      await executeBootstrapOperatorCommand(database.sync, {
        kind: 'ACTIVATE',
        processName: report.processName,
        bootstrapRunId: report.bootstrapRunId,
        expectedRevision: refreshed.revision,
        expectedSourcePollingRunId: report.sourcePollingRunId,
        expectedTargetPollingRunId: report.targetPollingRunId,
        reviewer: 'operator@example.test',
        reason: 'activate the reviewed mapping',
        maximumSnapshotAgeMs: 60_000,
        now: new Date(),
      });

      expect(activatedRecords).toMatchObject([{
        sourceSystemRecordId: 'order-1',
        targetSystemRecordId: 'fulfillment-2',
        deliveredProjection: { name: 'Candidate Two' },
      }]);
    });

  it.each(allAppDatabaseCases())(
    'marks a $driver zero-Action activation as successfully delivered',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const bootstrapRunId = `remote-zero-action-${suffix}`;
      const now = new Date();
      const syncContributions = {
        bootstrapActivation: {
          processName,
          contribute: () => ({
            sourceSystem: 'orders',
            eventType: 'orders-bootstrap-activated',
            sourceId: `no-work-${suffix}`,
            payload: { bootstrapRunId },
            actions: [],
          }),
        },
      };
      const persistence = await openTestAppPersistence(testCase, {
        syncContributions,
      });
      try {
        await persistence.execute(`
          INSERT INTO systems (id, name, type)
          VALUES ('orders', 'Orders', 'api'),
                 ('fulfillment', 'Fulfillment', 'api')
        `);
        await persistence.execute(`
          INSERT INTO entities (id, name, zod_schema)
          VALUES ('order', 'Order', '{}')
        `);
        await persistence.execute(`
          INSERT INTO polling_runs (
            id, system_id, entity_id, completed_at, record_count, status
          ) VALUES
            ('poll-source-remote', 'orders', 'order',
             CURRENT_TIMESTAMP, 0, 'SUCCESS'),
            ('poll-target-remote', 'fulfillment', 'order',
             CURRENT_TIMESTAMP, 0, 'SUCCESS')
        `);
        await persistence.execute(`
          INSERT INTO sync_schedules (
            process_name, source_system, event_type, bootstrap_policy,
            recurrence, time_zone, enabled, next_due_at,
            bootstrap_was_enabled
          ) VALUES (
            ?, 'orders', 'orders-sync',
            'required-once', '{"type":"hourly","minute":0}', 'UTC',
            0, ?, 0
          )
        `, [
          processName,
          new Date(now.getTime() + 60_000).toISOString(),
        ]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status, schedule_was_enabled
          ) VALUES (
            ?, ?,
            'orders', 'fulfillment', 'order', 'sync-remote-zero-action',
            'poll-source-remote', 'poll-target-remote',
            'AWAITING_ACTIVATION', 0
          )
        `, [bootstrapRunId, processName]);
        const before = await persistence.sync.inspectBootstrap({
          processName,
        });

        const result = await executeBootstrapOperatorCommand(persistence.sync, {
          kind: 'ACTIVATE',
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          expectedSourcePollingRunId: 'poll-source-remote',
          expectedTargetPollingRunId: 'poll-target-remote',
          reviewer: 'operator@example.test',
          reason: 'approve no-work activation',
          maximumSnapshotAgeMs: 60_000,
          now,
        });

        expect(result).toMatchObject({
          phase: 'SUCCESS',
          deliveryStatus: 'SUCCESS',
          actionCount: 0,
        });
      } finally {
        await persistence.close();
      }
    });

  it.each(allAppDatabaseCases())(
    'does not make accepted automatic proposals new activation prerequisites in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const bootstrapRunId = `bootstrap-automatic-${suffix}`;
      const now = new Date();
      const persistence = await openTestAppPersistence(testCase, {
        syncContributions: {
          bootstrapActivation: {
            processName,
            contribute: (plan) => {
              expect(plan.records).toMatchObject([
                { sourceSystemRecordId: 'auto-source' },
                { sourceSystemRecordId: 'create-source' },
              ]);
              return {
                sourceSystem: 'orders',
                eventType: 'orders-bootstrap-activated',
                sourceId: `automatic-${suffix}`,
                payload: { bootstrapRunId },
                actions: [],
              };
            },
          },
        },
      });
      try {
        await persistence.execute(`
          INSERT INTO systems (id, name, type)
          VALUES ('orders', 'Orders', 'api'),
                 ('fulfillment', 'Fulfillment', 'api')
        `);
        await persistence.execute(`
          INSERT INTO entities (id, name, zod_schema)
          VALUES ('order', 'Order', '{}')
        `);
        await persistence.execute(`
          INSERT INTO polling_runs (
            id, system_id, entity_id, completed_at, record_count, status
          ) VALUES
            (?, 'orders', 'order', CURRENT_TIMESTAMP, 2, 'SUCCESS'),
            (?, 'fulfillment', 'order', CURRENT_TIMESTAMP, 1, 'SUCCESS')
        `, [
          `poll-source-${suffix}`,
          `poll-target-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status
          ) VALUES (
            ?, ?, 'orders', 'fulfillment', 'order', ?, ?, ?,
            'AWAITING_ACTIVATION'
          )
        `, [
          bootstrapRunId,
          processName,
          `sync-automatic-${suffix}`,
          `poll-source-${suffix}`,
          `poll-target-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO sync_logs (
            id, system_id, entity_id, external_id, payload,
            identity_projection, transfer_projection, source_representation,
            sync_run_id, polling_run_id
          ) VALUES
            (?, 'orders', 'order', 'auto-source', '{}', '{}',
             '{"operation":"match"}', '{}', ?, ?),
            (?, 'orders', 'order', 'create-source', '{}', '{}',
             '{"operation":"create"}', '{}', ?, ?),
            (?, 'fulfillment', 'order', 'auto-target', '{}', '{}',
             '{"operation":"existing"}', '{}', ?, ?)
        `, [
          `auto-source-log-${suffix}`,
          `sync-automatic-${suffix}`,
          `poll-source-${suffix}`,
          `create-source-log-${suffix}`,
          `sync-automatic-${suffix}`,
          `poll-source-${suffix}`,
          `auto-target-log-${suffix}`,
          `sync-automatic-${suffix}`,
          `poll-target-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_outcomes (
            bootstrap_run_id, system_id, external_id, outcome, reason,
            candidate_ids, evidence, proposal
          ) VALUES
            (?, 'orders', 'auto-source', 'AUTO_MATCH', 'EXACT_MATCH',
             '["auto-target"]', '{}',
             '{"kind":"APPROVE_MAPPING","targetSystemRecordId":"auto-target"}'),
            (?, 'orders', 'create-source', 'PLANNED_CREATE', 'NO_MATCH',
             '[]', '{}', '{"kind":"CREATE"}')
        `, [bootstrapRunId, bootstrapRunId]);
        const before = await persistence.sync.inspectBootstrap({
          processName,
        });
        const accepted = await executeBootstrapOperatorCommand(
          persistence.sync, {
          kind: 'APPROVE_ALL',
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          expectedSourcePollingRunId: `poll-source-${suffix}`,
          expectedTargetPollingRunId: `poll-target-${suffix}`,
          reviewer: 'operator@example.test',
          reason: 'accept automatic proposal baseline',
          now,
        });

        expect(accepted).toMatchObject({
          phase: 'AWAITING_ACTIVATION',
          reviewCounts: {
            current: 2,
            open: 0,
            resolved: 2,
          },
        });

        const activated = await executeBootstrapOperatorCommand(
          persistence.sync, {
          kind: 'ACTIVATE',
          processName,
          bootstrapRunId,
          expectedRevision: accepted.revision,
          expectedSourcePollingRunId: `poll-source-${suffix}`,
          expectedTargetPollingRunId: `poll-target-${suffix}`,
          reviewer: 'operator@example.test',
          reason: 'activate reviewed baseline',
          maximumSnapshotAgeMs: 60_000,
          now,
        });
        expect(activated).toMatchObject({
          phase: 'SUCCESS',
          actionCount: 0,
          deliveryStatus: 'SUCCESS',
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rolls back aggregate effects and persists failure after TAR rejection in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const bootstrapRunId = `bootstrap-tar-failure-${suffix}`;
      const now = new Date();
      const persistence = await openTestAppPersistence(testCase, {
        syncContributions: {
          bootstrapActivation: {
            processName,
            contribute: () => ({
              sourceSystem: 'orders',
              eventType: 'orders-bootstrap-activated',
              sourceId: `activation-${suffix}`,
              payload: { bootstrapRunId },
              mappingEffects: [{
                entityId: 'order',
                internalId: `order-${suffix}`,
                systemId: 'orders',
                externalId: `source-${suffix}`,
              }],
              actions: [{
                actionIndex: 0,
                targetSystem: 'fulfillment',
                transformedPayload: 1n,
                operation: 'fulfillment.createOrder',
              }],
            }),
          },
        },
      });
      try {
        await persistence.execute(`
          INSERT INTO systems (id, name, type)
          VALUES ('orders', 'Orders', 'api'),
                 ('fulfillment', 'Fulfillment', 'api')
        `);
        await persistence.execute(`
          INSERT INTO entities (id, name, zod_schema)
          VALUES ('order', 'Order', '{}')
        `);
        await persistence.execute(`
          INSERT INTO polling_runs (
            id, system_id, entity_id, completed_at, record_count, status
          ) VALUES
            (?, 'orders', 'order', CURRENT_TIMESTAMP, 0, 'SUCCESS'),
            (?, 'fulfillment', 'order', CURRENT_TIMESTAMP, 0, 'SUCCESS')
        `, [
          `poll-source-${suffix}`,
          `poll-target-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO sync_schedules (
            process_name, source_system, event_type, bootstrap_policy,
            recurrence, time_zone, enabled, next_due_at,
            bootstrap_was_enabled
          ) VALUES (
            ?, 'orders', 'orders-sync',
            'required-once', '{"type":"hourly","minute":0}', 'UTC',
            0, ?, 1
          )
        `, [
          processName,
          new Date(now.getTime() + 60_000).toISOString(),
        ]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status, schedule_was_enabled
          ) VALUES (
            ?, ?, 'orders', 'fulfillment', 'order', ?, ?, ?,
            'AWAITING_ACTIVATION', 1
          )
        `, [
          bootstrapRunId,
          processName,
          `sync-${suffix}`,
          `poll-source-${suffix}`,
          `poll-target-${suffix}`,
        ]);
        const before = await persistence.sync.inspectBootstrap({
          processName,
        });

        await expect(executeBootstrapOperatorCommand(persistence.sync, {
          kind: 'ACTIVATE',
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          expectedSourcePollingRunId: `poll-source-${suffix}`,
          expectedTargetPollingRunId: `poll-target-${suffix}`,
          reviewer: 'operator@example.test',
          reason: 'reject unserializable activation',
          maximumSnapshotAgeMs: 60_000,
          now,
        })).rejects.toThrow(/BigInt/);

        expect(await persistence.sync.inspectBootstrap({
          processName,
        })).toMatchObject({
          phase: 'FAILED',
          errorMessage: expect.stringMatching(/BigInt/u),
          schedule: {
            enabled: true,
          },
        });
        expect((await persistence.execute(`
          SELECT COUNT(*) AS count
          FROM mappings
          WHERE internal_id = ?
        `, [`order-${suffix}`])).rows).toEqual([{ count: 0 }]);
        expect((await persistence.execute(`
          SELECT COUNT(*) AS count
          FROM triggers
          WHERE id = ?
        `, [bootstrapRunId])).rows).toEqual([{ count: 0 }]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'restores prior schedule intent when Bootstrap execution fails in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const bootstrapRunId = `bootstrap-execution-failure-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_schedules (
            process_name, source_system, event_type, bootstrap_policy,
            recurrence, time_zone, enabled, next_due_at,
            bootstrap_was_enabled
          ) VALUES (
            ?, 'orders', 'orders-sync',
            'required-once', '{"type":"hourly","minute":0}', 'UTC',
            0, '2099-01-01T01:00:00.000Z', 1
          )
        `, [processName]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, status, schedule_was_enabled
          ) VALUES (
            ?, ?, 'orders', 'fulfillment', 'order', ?, 'BOOTSTRAPPING', 1
          )
        `, [bootstrapRunId, processName, `sync-${suffix}`]);
        const before = await persistence.sync.inspectBootstrap({
          processName,
        });

        const failed = await persistence.sync.failBootstrap({
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          message: 'Bootstrap worker failed',
        });

        expect(failed).toMatchObject({
          phase: 'FAILED',
          errorMessage: 'Bootstrap worker failed',
          schedule: {
            enabled: true,
          },
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it('rejects lifecycle commands outside Bootstrap execution', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    arrangeActivationPlan(database);
    const inspection = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    expect(() => database.sync.beginBootstrap({
      bootstrapRunId: 'replacement-run',
      processName: 'orders-to-fulfillment',
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      entityId: 'order',
      syncRunId: 'replacement-sync',
    })).toThrowError(expect.objectContaining({
      code: 'INVALID_PHASE',
    }));
    expect(() => database.sync.failBootstrap({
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
    expect(() => database.sync.beginBootstrap({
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

  it('does not fail a run selected through a mismatched process name', async () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    arrangeActivationPlan(database);
    const inspection = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    await expect(executeBootstrapOperatorCommand(database.sync, {
      kind: 'ACTIVATE',
      processName: 'different-process',
      bootstrapRunId: inspection.bootstrapRunId,
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-3',
      expectedTargetPollingRunId: 'poll-target-3',
      reviewer: 'operator@example.test',
      reason: 'mismatched process request',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).rejects.toThrow(/belongs to orders-to-fulfillment/);

    expect(database.prepare(`
      SELECT status
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(inspection.bootstrapRunId)).toEqual({
      status: 'AWAITING_ACTIVATION',
    });
    expect(database.prepare(`
      SELECT enabled
      FROM sync_schedules
      WHERE process_name = ?
    `).get('orders-to-fulfillment')).toEqual({ enabled: 0 });
  });

  it('fails explicitly when no activation contribution is registered', async () => {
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

    await expect(executeBootstrapOperatorCommand(database.sync, {
      kind: 'ACTIVATE',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-missing',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-missing',
      expectedTargetPollingRunId: 'poll-target-missing',
      reviewer: 'operator@example.test',
      reason: 'approve activation',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).rejects.toThrow(/No Bootstrap activation contribution.*registered/);
  });

  it('activates through a registered contribution and records its TAR effects', async () => {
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

    const result = await executeBootstrapOperatorCommand(database.sync, {
      kind: 'ACTIVATE',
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
    const status = await new SyncBootstrapOperatorService(
      createLocalSyncBootstrapOperatorPersistenceGateway(database.sync),
    ).execute({
      kind: 'STATUS',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-3',
    });
    expect(status).toMatchObject({
      ok: true,
      result: {
        triggerId: 'bootstrap-run-3',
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

  it('persists activation failure and restores schedule intent when a contribution fails', async () => {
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

    await expect(executeBootstrapOperatorCommand(database.sync, {
      kind: 'ACTIVATE',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-3',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-3',
      expectedTargetPollingRunId: 'poll-target-3',
      reviewer: 'operator@example.test',
      reason: 'approve activation',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).rejects.toThrow(/contribution failed/);

    expect(database.prepare(`
      SELECT status, error_message, delivery_status
      FROM sync_bootstrap_runs
      WHERE id = 'bootstrap-run-3'
    `).get()).toEqual({
      status: 'FAILED',
      error_message: 'Bootstrap activation contribution failed for ' +
        'orders-to-fulfillment',
      delivery_status: 'PENDING',
    });
    expect(database.prepare(`
      SELECT enabled
      FROM sync_schedules
      WHERE process_name = 'orders-to-fulfillment'
    `).get()).toEqual({ enabled: 1 });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM triggers
      WHERE id = 'bootstrap-run-3'
    `).get()).toEqual({ count: 0 });
  });

  it('preserves successful zero-Action activation', async () => {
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

    const result = await executeBootstrapOperatorCommand(database.sync, {
      kind: 'ACTIVATE',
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

  it('preserves successful delivery when an activation Action is superseded',
    async () => {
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
              sourceId: 'superseded-work',
              payload: { bootstrapRunId: 'bootstrap-run-3' },
              actions: [{
                actionIndex: 0,
                targetSystem: 'fulfillment',
                transformedPayload: { orderId: 'order-1' },
                operation: 'orders.create',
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

      await executeBootstrapOperatorCommand(database.sync, {
        kind: 'ACTIVATE',
        processName: 'orders-to-fulfillment',
        bootstrapRunId: 'bootstrap-run-3',
        expectedRevision: inspection.revision,
        expectedSourcePollingRunId: 'poll-source-3',
        expectedTargetPollingRunId: 'poll-target-3',
        reviewer: 'operator@example.test',
        reason: 'approve superseded activation',
        maximumSnapshotAgeMs: 60_000,
        now: new Date(),
      });
      database.prepare(`
        UPDATE actions SET status = 'SUPERSEDED'
        WHERE transaction_id = 'bootstrap-run-3'
      `).run();

      database.sync.updateDeliveryStatus('bootstrap-run-3');

      expect(database.sync.inspectBootstrap({
        processName: 'orders-to-fulfillment',
      })).toMatchObject({
        deliveryStatus: 'SUCCESS',
      });
    });

  it('persists failure when TAR persistence rejects the Action set', async () => {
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

    await expect(executeBootstrapOperatorCommand(database.sync, {
      kind: 'ACTIVATE',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-3',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-3',
      expectedTargetPollingRunId: 'poll-target-3',
      reviewer: 'operator@example.test',
      reason: 'attempt invalid activation',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).rejects.toThrow(/depends on missing Action/i);

    expect(database.prepare(`
      SELECT status, error_message
      FROM sync_bootstrap_runs
      WHERE id = 'bootstrap-run-3'
    `).get()).toEqual({
      status: 'FAILED',
      error_message: 'Action 0 depends on missing Action 1',
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM triggers
      WHERE id = 'bootstrap-run-3'
    `).get()).toEqual({ count: 0 });
  });

  it('reports over-aged activation evidence explicitly', async () => {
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

    await expect(executeBootstrapOperatorCommand(database.sync, {
      kind: 'ACTIVATE',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-3',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-3',
      expectedTargetPollingRunId: 'poll-target-3',
      reviewer: 'operator@example.test',
      reason: 'attempt stale activation',
      maximumSnapshotAgeMs: 0,
      now: new Date(Date.now() + 120_000),
    })).rejects.toThrowError(expect.objectContaining({
      code: 'OVER_AGE_EVIDENCE',
    }));
  });

  it('rejects activation while a current review case remains unresolved', async () => {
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

    await expect(executeBootstrapOperatorCommand(database.sync, {
      kind: 'ACTIVATE',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-3',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-3',
      expectedTargetPollingRunId: 'poll-target-3',
      reviewer: 'operator@example.test',
      reason: 'attempt activation',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).rejects.toThrow(/unresolved review cases/i);
  });

  it.each([
    {
      label: 'stale snapshot evidence',
      snapshotStatus: 'STALE',
      approvalValid: 1,
      approvedSourcePollingRunId: 'poll-source-3',
      errorCode: 'STALE_EVIDENCE',
    },
    {
      label: 'invalid approval',
      snapshotStatus: 'CURRENT',
      approvalValid: 0,
      approvedSourcePollingRunId: 'poll-source-3',
      errorCode: 'UNRESOLVED_REVIEW',
    },
    {
      label: 'mismatched approved snapshot evidence',
      snapshotStatus: 'CURRENT',
      approvalValid: 1,
      approvedSourcePollingRunId: 'poll-source-other',
      errorCode: 'STALE_EVIDENCE',
    },
  ])('rejects activation with $label', async (testCase) => {
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      {
        bootstrapActivation: {
          processName: 'orders-to-fulfillment',
          contribute: () => {
            throw new Error('invalid review state must not reach contribution');
          },
        },
      },
    );
    databases.push(database);
    arrangeActivationPlan(database);
    database.prepare(`
      INSERT INTO sync_bootstrap_review_cases (
        id, bootstrap_run_id, system_id, external_id, reason,
        candidate_ids, evidence, proposal, outcome, state,
        required_for_activation, snapshot_status, decision,
        decision_reason, reviewer, decided_at,
        approved_source_polling_run_id,
        approved_target_polling_run_id, approval_valid
      ) VALUES (
        'case-invalid-3', 'bootstrap-run-3', 'orders', 'order-1',
        'AMBIGUOUS', '["candidate-1"]', '{}',
        '{"kind":"ACCEPT_PROPOSAL"}', 'PENDING_MANUAL_REVIEW',
        'RESOLVED', 1, ?, 'ACCEPT_PROPOSAL', 'accepted',
        'operator@example.test', CURRENT_TIMESTAMP, ?, 'poll-target-3', ?
      )
    `).run(
      testCase.snapshotStatus,
      testCase.approvedSourcePollingRunId,
      testCase.approvalValid,
    );
    const inspection = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    await expect(executeBootstrapOperatorCommand(database.sync, {
      kind: 'ACTIVATE',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-3',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-3',
      expectedTargetPollingRunId: 'poll-target-3',
      reviewer: 'operator@example.test',
      reason: 'attempt invalid review activation',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).rejects.toMatchObject({
      code: testCase.errorCode,
    });
  });

  it('records caller-owned provenance and the persisted Action count', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);

    database.tar.logTrigger(
      'bootstrap-run-1',
      'orders',
      'orders-bootstrap-activated',
      'order-activation-1',
      { bootstrapRunId: 'bootstrap-run-1' },
    );
    const actions = [{
        actionIndex: 0,
        targetSystem: 'fulfillment',
        transformedPayload: { orderId: 'order-1' },
        operation: 'fulfillment.createOrder',
      }];
    persistActionSet(database.tar, 'bootstrap-run-1', actions);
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

  it('reports missing approved records with generic activation terminology', async () => {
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
    await expect(executeBootstrapOperatorCommand(database.sync, {
      kind: 'ACTIVATE',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-2',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source',
      expectedTargetPollingRunId: 'poll-target',
      reviewer: 'operator@example.test',
      reason: 'activate missing target',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).rejects.toThrow(
        'Approved Target System Record missing-target-record was not found ' +
          'in the Canonical Entity snapshot',
    );
  });

  it('rejects activation when approved source evidence is missing', async () => {
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      {
        bootstrapActivation: {
          processName: 'orders-to-fulfillment',
          contribute: () => {
            throw new Error('missing source evidence must fail first');
          },
        },
      },
    );
    databases.push(database);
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
        ('poll-source-missing', 'orders', 'order',
         CURRENT_TIMESTAMP, 1, 'SUCCESS'),
        ('poll-target-missing-source', 'fulfillment', 'order',
         CURRENT_TIMESTAMP, 1, 'SUCCESS');
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, source_polling_run_id, target_polling_run_id, status
      ) VALUES (
        'bootstrap-source-missing', 'orders-to-fulfillment',
        'orders', 'fulfillment', 'order', 'sync-source-missing',
        'poll-source-missing', 'poll-target-missing-source',
        'AWAITING_ACTIVATION'
      );
      INSERT INTO sync_logs (
        id, system_id, entity_id, external_id, payload, identity_projection,
        transfer_projection, source_representation, sync_run_id, polling_run_id
      ) VALUES (
        'target-log', 'fulfillment', 'order', 'target-1', '{}', '{}', '{}',
        '{}', 'sync-source-missing', 'poll-target-missing-source'
      );
      INSERT INTO sync_bootstrap_outcomes (
        bootstrap_run_id, system_id, external_id, outcome, reason,
        candidate_ids, evidence, proposal
      ) VALUES (
        'bootstrap-source-missing', 'orders', 'source-missing',
        'AUTO_MATCH', 'EXACT_MATCH', '["target-1"]', '{}',
        '{"targetSystemRecordId":"target-1"}'
      );
    `);
    const inspection = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    await expect(executeBootstrapOperatorCommand(database.sync, {
      kind: 'ACTIVATE',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-source-missing',
      expectedRevision: inspection.revision,
      expectedSourcePollingRunId: 'poll-source-missing',
      expectedTargetPollingRunId: 'poll-target-missing-source',
      reviewer: 'operator@example.test',
      reason: 'activate missing source evidence',
      maximumSnapshotAgeMs: 60_000,
      now: new Date(),
    })).rejects.toThrow(
      'Approved Source System Record source-missing was not found ' +
        'in the Canonical Entity snapshot',
    );
  });
});

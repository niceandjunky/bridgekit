// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { defineSyncPersistenceContribution } from '../../src/contracts/sync-persistence.js';
import type { DatabaseConnection } from '../../src/persistence/database.js';
import {
  initializeDatabase,
} from '../../src/persistence/database.js';
import {
  createRemoteSyncPersistence,
} from '../../src/persistence/remote-sync-persistence.js';
import {
  AsyncSyncScheduleService,
} from '../../src/sync/async-schedule.js';
import {
  withTestTransaction,
} from '../support/transactional-persistence.js';
import {
  allAppDatabaseCases,
  openTestAppPersistence,
} from '../support/live-app-database.js';

const databases: DatabaseConnection[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close();
  }
});

describe('Sync persistence commands', () => {
  it('rejects an incomplete remote Sync Action set before publication',
    async () => {
      const execute = vi.fn(async () => ({
        rows: [],
        affectedRows: 1,
      }));
      const persistence = createRemoteSyncPersistence(
        withTestTransaction({ execute }),
      );

      await expect(persistence.completeTriggerProcessing({
        transactionId: 'sync-trigger',
        mappings: [],
        desires: [],
        actions: [{
          actionIndex: 0,
          targetSystem: 'fulfillment',
          transformedPayload: { orderId: 'order-1' },
          operation: 'fulfillment.createOrder',
          dependencyActionIndexes: [1],
        }],
      })).rejects.toThrow(/depends on missing Action/u);
      expect(execute).not.toHaveBeenCalled();
    });

  it('requires a transaction for remote Action publication', async () => {
    const execute = vi.fn(async () => ({
      rows: [],
      affectedRows: 1,
    }));
    const persistence = createRemoteSyncPersistence({ execute });

    await expect(persistence.completeTriggerProcessing({
      transactionId: 'sync-trigger',
      mappings: [],
      desires: [],
      actions: [],
    })).rejects.toThrow(/requires an active APP Database transaction/u);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(allAppDatabaseCases())(
    'prioritizes the $driver Bootstrap gate over disabled intent',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_schedules (
            process_name, source_system, event_type, bootstrap_policy,
            recurrence, time_zone, enabled, next_due_at
          ) VALUES (
            ?, 'orders', 'orders-sync', 'required-once',
            '{"type":"hourly","minute":0}', 'UTC', 0, ?
          )
        `, [processName, '2026-01-10T11:00:00.000Z']);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, sync_run_id, status
          ) VALUES (?, ?, 'orders', ?, 'AWAITING_START')
        `, [
          `bootstrap-gate-${suffix}`,
          processName,
          `sync-gate-${suffix}`,
        ]);

        await expect(persistence.sync.requestManualSyncRun({
          processName,
          requestedAt: new Date('2026-01-10T10:30:00.000Z'),
        })).resolves.toMatchObject({
          accepted: false,
          reason: 'BOOTSTRAP_REQUIRED',
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'does not reactivate a completed scheduled occurrence on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(
        testCase,
      );
      const processName = `immutable-occurrence-${crypto.randomUUID()}`;
      const definition = {
        processName,
        sourceSystem: 'immutable-source',
        eventType: 'immutable.sync',
        bootstrapPolicy: 'none' as const,
        recurrence: { type: 'hourly' as const, minute: 0 },
        timeZone: 'UTC',
      };
      const service = new AsyncSyncScheduleService(persistence);
      try {
        await persistence.execute(`
          INSERT INTO systems (id, name, type)
          VALUES
            (?, ?, 'api'),
            (?, ?, 'api')
        `, ['immutable-source', 'immutable-source',
          'immutable-target', 'immutable-target']);
        await persistence.execute(`
          INSERT INTO entities (id, name, zod_schema)
          VALUES ('immutable-entity', 'immutable-entity', '{}')
        `);
        await service.register(
          definition,
          new Date('2026-01-10T03:05:00.000Z'),
        );
        const first = await service.advance(definition, {
          owner: 'worker-first',
          now: new Date('2026-01-10T04:01:00.000Z'),
          processClaim: async (claim) => {
            const pollingRunId = `immutable-poll-${crypto.randomUUID()}`;
            await persistence.sync.acquirePolling({
              pollingRunId,
              system: {
                id: 'immutable-source',
                name: 'immutable-source',
                connectionType: 'api',
              },
              entity: {
                id: 'immutable-entity',
                name: 'immutable-entity',
                schema: {},
              },
              syncRunId: claim.id,
              failureName: 'Immutable polling failed',
              emptySnapshotMessage: 'Immutable polling was empty',
              allowEmptySnapshot: true,
              loadRecords: async () => [],
            });
            return {
              pollingRunId,
              reconciliation: {
                sourceSystemId: 'immutable-source',
                targetSystemId: 'immutable-target',
                entityId: 'immutable-entity',
                matchedCount: 0,
                unmappedCount: 0,
                pendingManualReviewCount: 0,
                status: 'SUCCESS' as const,
                policySatisfied: true,
              },
            };
          },
        });
        expect(first.status).toBe('ACTIONS_READY');
        if (first.status !== 'ACTIONS_READY') {
          throw new Error('Expected the scheduled occurrence to complete');
        }
        await persistence.execute(`
          UPDATE sync_runs
          SET completed_at = ?, phase = 'COMPLETE',
              lease_owner = NULL, lease_expires_at = NULL
          WHERE id = ?
        `, ['2026-01-10T04:02:00.000Z', first.runId]);
        await persistence.execute(`
          UPDATE sync_schedules
          SET active_run_id = NULL,
              lease_owner = NULL,
              lease_expires_at = NULL,
              next_due_at = ?
          WHERE process_name = ?
        `, [first.scheduledOccurrenceAt, processName]);

        const retryProcessClaim = vi.fn();
        await expect(service.advance(definition, {
          owner: 'worker-recovery',
          now: new Date('2026-01-10T04:03:00.000Z'),
          processClaim: retryProcessClaim,
        })).resolves.toMatchObject({
          status: 'IDLE',
          processName,
        });
        expect(retryProcessClaim).not.toHaveBeenCalled();
        await expect(persistence.execute(`
          SELECT id, phase, completed_at
          FROM sync_runs
          WHERE process_name = ?
        `, [processName])).resolves.toMatchObject({
          rows: [{
            id: first.runId,
            phase: 'COMPLETE',
            completed_at: '2026-01-10T04:02:00.000Z',
          }],
        });
        const recovered = await persistence.sync.inspectSyncSchedule({
          processName,
          now: new Date('2026-01-10T04:03:00.000Z'),
        });
        expect(recovered.nextDueAt).toBe('2026-01-10T05:00:00.000Z');
        expect(recovered.activeRunId).toBeUndefined();
      } finally {
        await persistence.close();
      }
    },
  );

  it('registers contributions only during construction', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);

    expect('registerContribution' in database.sync).toBe(false);
    expect('execute' in database.sync).toBe(false);
  });

  it('returns stable identity and revision for a begun Bootstrap run', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);

    const result = database.sync.beginBootstrap({
      bootstrapRunId: 'bootstrap-run-1',
      processName: 'orders-to-fulfillment',
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      entityId: 'order',
      syncRunId: 'sync-run-1',
    });

    expect(result).toMatchObject({
      bootstrapRunId: 'bootstrap-run-1',
      processName: 'orders-to-fulfillment',
      phase: 'BOOTSTRAPPING',
      syncRunId: 'sync-run-1',
    });
    expect(result.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    })).toEqual(result);
  });

  it('refuses to begin a waiting run before operator authorization', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, sync_run_id, status
      ) VALUES (
        'bootstrap-waiting', 'orders-to-fulfillment', 'orders',
        'sync-waiting', 'AWAITING_START'
      );
    `);

    const before = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-waiting',
    });
    const result = database.sync.beginBootstrap({
      bootstrapRunId: 'bootstrap-waiting',
      processName: 'orders-to-fulfillment',
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      entityId: 'order',
      syncRunId: 'sync-waiting',
    });

    expect(result).toEqual(before);
    expect(database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-waiting',
    }).phase).toBe('AWAITING_START');
  });

  it('queues a replacement run for START after Bootstrap failure', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, status, started_at
      ) VALUES (
        'bootstrap-failed', 'orders-to-fulfillment', 'orders',
        'fulfillment', 'order', 'sync-failed', 'FAILED',
        '2026-01-10 01:00:00'
      );
    `);

    const waiting = database.sync.beginBootstrap({
      bootstrapRunId: 'bootstrap-replacement',
      processName: 'orders-to-fulfillment',
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      entityId: 'order',
      syncRunId: 'sync-replacement',
    });

    expect(waiting).toMatchObject({
      bootstrapRunId: 'bootstrap-replacement',
      phase: 'AWAITING_START',
    });
    expect(database.prepare(`
      SELECT id, status
      FROM sync_bootstrap_runs
      ORDER BY started_at, rowid
    `).all()).toEqual([{
      id: 'bootstrap-failed',
      status: 'FAILED',
    }, {
      id: 'bootstrap-replacement',
      status: 'AWAITING_START',
    }]);
  });

  it('preserves successful Bootstrap history when a new ID is attempted', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, status, started_at
      ) VALUES (
        'bootstrap-success', 'orders-to-fulfillment', 'orders',
        'fulfillment', 'order', 'sync-success', 'SUCCESS',
        '2026-01-10 01:00:00'
      );
    `);

    expect(() => database.sync.beginBootstrap({
      bootstrapRunId: 'bootstrap-after-success',
      processName: 'orders-to-fulfillment',
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      entityId: 'order',
      syncRunId: 'sync-after-success',
    })).toThrow(expect.objectContaining({
      code: 'INVALID_PHASE',
    }));
    expect(database.prepare(`
      SELECT id, status
      FROM sync_bootstrap_runs
    `).all()).toEqual([{
      id: 'bootstrap-success',
      status: 'SUCCESS',
    }]);
  });

  it('rejects a Bootstrap command made from a stale revision', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const begun = database.sync.beginBootstrap({
      bootstrapRunId: 'bootstrap-run-2',
      processName: 'orders-to-fulfillment',
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      entityId: 'order',
      syncRunId: 'sync-run-2',
    });
    database.sync.failBootstrap({
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-2',
      expectedRevision: begun.revision,
      message: 'first failure',
    });

    expect(() => database.sync.failBootstrap({
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-2',
      expectedRevision: begun.revision,
      message: 'stale failure',
    })).toThrow(/stale revision/i);
    expect(database.prepare(`
      SELECT error_message
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get('bootstrap-run-2')).toEqual({
      error_message: 'first failure',
    });
  });

  it('completes polling through one revision-bearing aggregate result', async () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    database.exec(`
      INSERT INTO systems (id, name, type)
      VALUES ('orders', 'Orders', 'api');
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('order', 'Order', '{}');
    `);
    const result = await database.sync.acquirePolling({
      pollingRunId: 'poll-command-1',
      system: { id: 'orders', name: 'Orders', connectionType: 'api' },
      entity: { id: 'order', name: 'Order', schema: {} },
      syncRunId: 'sync-command-1',
      failureName: 'Polling failed',
      emptySnapshotMessage: 'Polling was empty',
      loadRecords: async () => [{
        id: 'source-log-command-1',
        externalId: 'order-1',
        identifier: null,
        mappingExternalIdAliases: [],
        sourceRepresentation: { id: 'order-1' },
        identityProjection: { id: 'order-1' },
        transferProjection: { id: 'order-1' },
        observationMetadata: {},
      }],
    });

    expect(result).toMatchObject({
      kind: 'COMPLETE_POLLING',
      occurrenceId: 'poll-command-1',
      state: 'SUCCESS',
    });
    expect(result.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(database.prepare(`
      SELECT status, record_count
      FROM polling_runs
      WHERE id = ?
    `).get('poll-command-1')).toEqual({
      status: 'SUCCESS',
      record_count: 1,
    });
  });

  it('returns durable invariants from a registered aggregate contribution', async () => {
    const contribution = defineSyncPersistenceContribution({
      kind: 'APPLY_SYNC_PROCESS_CONTRIBUTION',
      name: 'orders-sync',
      inputSchema: z.object({ systemId: z.string().min(1) }),
      outcomeSchema: z.object({
        state: z.literal('RECORDED'),
        invariant: z.object({
          registeredSystemId: z.string().min(1),
        }),
      }),
      contribute: ({ systemId }) => {
        database.prepare(`
          INSERT INTO systems (id, name, type)
          VALUES (?, ?, ?)
        `).run(systemId, 'Orders', 'api');
        return {
          state: 'RECORDED',
          invariant: { registeredSystemId: systemId },
        };
      },
      verify: ({ systemId }, outcome) => {
        expect(database.prepare(`
          SELECT id
          FROM systems
          WHERE id = ?
        `).get(systemId)).toEqual({
          id: outcome.invariant.registeredSystemId,
        });
      },
    });
    const database = initializeDatabase(':memory:', undefined, undefined, {
      contributions: [contribution],
    });
    databases.push(database);

    const result = await database.sync.applyProcessContribution(
      contribution.name,
      'sync-contribution-1',
      { systemId: 'orders-contribution' },
    );

    expect(result).toMatchObject({
      kind: 'APPLY_SYNC_PROCESS_CONTRIBUTION',
      occurrenceId: 'sync-contribution-1',
      state: 'RECORDED',
      invariant: { registeredSystemId: 'orders-contribution' },
    });
    expect(result.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(database.prepare(`
      SELECT id
      FROM systems
      WHERE id = 'orders-contribution'
    `).get()).toEqual({ id: 'orders-contribution' });
  });

  it('rolls back a registered aggregate contribution as one command', async () => {
    const contribution = defineSyncPersistenceContribution({
      kind: 'APPLY_SYNC_PROCESS_CONTRIBUTION',
      name: 'orders-sync-failure',
      inputSchema: z.undefined(),
      outcomeSchema: z.object({
        state: z.literal('FAILED'),
        invariant: z.object({}).strict(),
      }),
      contribute: () => {
        database.prepare(`
          INSERT INTO systems (id, name, type)
          VALUES ('transactional', 'Transactional', 'api')
        `).run();
        return {
          state: 'FAILED' as const,
          invariant: {},
        };
      },
      verify: () => {
        throw new Error('durable invariant verification failed');
      },
    });
    const database = initializeDatabase(':memory:', undefined, undefined, {
      contributions: [contribution],
    });
    databases.push(database);

    await expect(database.sync.applyProcessContribution(
      contribution.name,
      'sync-contribution-2',
      undefined,
    )).rejects.toThrow('durable invariant verification failed');
    expect(database.prepare(`
      SELECT id
      FROM systems
      WHERE id = 'transactional'
    `).get()).toBeUndefined();
  });

  it('executes declarative contribution effects in order', async () => {
    const observedKinds: string[] = [];
    const contribution = defineSyncPersistenceContribution({
      kind: 'APPLY_SYNC_PROCESS_CONTRIBUTION',
      name: 'declarative-orders-sync',
      inputSchema: z.undefined(),
      outcomeSchema: z.object({
        state: z.literal('COMPLETE'),
        invariant: z.object({ observedEffect: z.literal(true) }).strict(),
      }),
      contribute: function* () {
        const result = yield {
          effect: 'markSyncLogsState',
          logs: [],
          state: 'MAPPED',
        } as const;
        observedKinds.push(result.kind);
        return {
          state: 'COMPLETE',
          invariant: { observedEffect: true },
        } as const;
      },
      verify: () => undefined,
    });
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      { contributions: [contribution] },
    );
    databases.push(database);

    const result = await database.sync.applyProcessContribution(
      contribution.name,
      'declarative-contribution-1',
      undefined,
    );

    expect(observedKinds).toEqual(['MARK_SYNC_LOGS_STATE']);
    expect(result.state).toBe('COMPLETE');
  });

  it('derives persisted process evidence from the contribution effect', async () => {
    const contribution = defineSyncPersistenceContribution({
      kind: 'APPLY_SYNC_PROCESS_CONTRIBUTION',
      name: 'generic-orders-process',
      inputSchema: z.undefined(),
      outcomeSchema: z.object({
        state: z.literal('COMPLETE'),
        invariant: z.object({
          recordCount: z.literal(2),
          reviewCount: z.literal(0),
        }),
        effects: z.object({
          recordSyncProcess: z.object({
            transactionId: z.string(),
            sourceSystem: z.string(),
            eventType: z.string(),
            sourceId: z.string(),
            payload: z.object({
              processName: z.string(),
              syncRunId: z.string(),
              status: z.literal('COMPLETE'),
              recordCount: z.literal(2),
              reviewCount: z.literal(0),
            }),
            createTrigger: z.boolean(),
          }),
        }),
      }),
      contribute: () => ({
        state: 'COMPLETE',
        invariant: { recordCount: 2, reviewCount: 0 },
        effects: {
          recordSyncProcess: {
            transactionId: 'generic-process-transaction',
            sourceSystem: 'orders',
            eventType: 'sync-schedule',
            sourceId: 'orders-run-1',
            payload: {
              processName: 'orders-to-fulfillment',
              syncRunId: 'orders-run-1',
              status: 'COMPLETE',
              recordCount: 2,
              reviewCount: 0,
            },
            createTrigger: true,
          },
        },
      }),
      verify: () => undefined,
    });
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      { contributions: [contribution] },
    );
    databases.push(database);
    database.exec(`
      INSERT INTO systems (id, name, type)
      VALUES ('orders', 'Orders', 'api')
    `);

    const result = await database.sync.applyProcessContribution(
      contribution.name,
      'generic-process-contribution',
      undefined,
    );

    expect(result.invariant).toEqual({ recordCount: 2, reviewCount: 0 });
    expect(database.sync.getSyncProcessContributionEvidence(
      'generic-process-transaction',
    )).toMatchObject({
      processName: 'orders-to-fulfillment',
      state: 'COMPLETE',
    });
  });

  it('completes reconciliation through an aggregate contribution', async () => {
    const contribution = defineSyncPersistenceContribution({
      kind: 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION',
      name: 'orders-reconciliation',
      inputSchema: z.object({
        reconciliationRunId: z.string(),
        sourcePollingRunId: z.string(),
        dependencies: z.object({
          sourceSystemId: z.string(),
          targetSystemId: z.string(),
          entityId: z.string(),
        }),
      }),
      outcomeSchema: z.object({
        state: z.literal('SUCCESS'),
        invariant: z.object({
          matchedCount: z.number(),
          unmappedCount: z.number(),
          pendingManualReviewCount: z.number(),
          policySatisfied: z.boolean(),
        }),
        effects: z.object({
          completeReconciliation: z.object({
            reconciliationRunId: z.string(),
            result: z.object({
              matchedCount: z.number(),
              unmappedCount: z.number(),
              pendingManualReviewCount: z.number(),
              status: z.literal('SUCCESS'),
              policySatisfied: z.boolean(),
            }),
          }),
        }),
      }),
      plan: (input) => ({
        beginReconciliation: {
          reconciliationRunId: input.reconciliationRunId,
          sourceSystemId: input.dependencies.sourceSystemId,
          targetSystemId: input.dependencies.targetSystemId,
          entityId: input.dependencies.entityId,
        },
      }),
      contribute: (input) => ({
        state: 'SUCCESS',
        invariant: {
          matchedCount: 1,
          unmappedCount: 0,
          pendingManualReviewCount: 0,
          policySatisfied: true,
        },
        effects: {
          completeReconciliation: {
            reconciliationRunId: input.reconciliationRunId,
            result: {
              matchedCount: 1,
              unmappedCount: 0,
              pendingManualReviewCount: 0,
              status: 'SUCCESS' as const,
              policySatisfied: true,
            },
          },
        },
      }),
      verify: () => undefined,
    });
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      { contributions: [contribution] },
    );
    databases.push(database);
    database.exec(`
      INSERT INTO systems (id, name, type)
      VALUES
        ('orders', 'Orders', 'api'),
        ('fulfillment', 'Fulfillment', 'api');
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('order', 'Order', '{}');
    `);
    await database.sync.acquirePolling({
      pollingRunId: 'poll-reconciliation-command-1',
      system: { id: 'orders', name: 'Orders', connectionType: 'api' },
      entity: { id: 'order', name: 'Order', schema: {} },
      syncRunId: 'sync-command-1',
      failureName: 'Polling failed',
      emptySnapshotMessage: 'Polling was empty',
      allowEmptySnapshot: true,
      loadRecords: async () => [],
    });
    const result = await database.sync.applyReconciliationContribution(
      contribution.name,
      'reconciliation-command-1',
      {
        reconciliationRunId: 'reconciliation-command-1',
        sourcePollingRunId: 'poll-reconciliation-command-1',
        dependencies: {
          sourceSystemId: 'orders',
          targetSystemId: 'fulfillment',
          entityId: 'order',
        },
      },
    );

    expect(result).toMatchObject({
      kind: 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION',
      occurrenceId: 'reconciliation-command-1',
      state: 'SUCCESS',
    });
    expect(result.revision).toMatch(/^[a-f0-9]{64}$/);
  });
});

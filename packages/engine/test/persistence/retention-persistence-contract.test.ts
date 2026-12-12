// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  createAsyncEngineRetention,
  getAsyncEngineRetention,
  getSyncEngineRetention,
  registerAsyncEngineRetention,
  registerSyncEngineRetention,
  type AsyncEngineRetentionPersistenceEffects,
  type EngineRetentionPolicy,
  type SyncEngineRetentionPersistenceEffects,
} from '../../src/persistence/engine-retention.js';
import {
  allAppDatabaseCases,
  openTestAppPersistence,
} from '../support/live-app-database.js';

describe('registered Engine Retention persistence contract', () => {
  it('executes registered synchronous semantic effects without a Promise',
    () => {
      const effects: SyncEngineRetentionPersistenceEffects = {
        mode: 'sync',
        tar: {
          transaction: (operation) => operation({
            loadCandidates: () => [{
              id: 'sync-tar-delete',
              expired: true,
              hasPendingDelivery: false,
              syncHistory: {
                classification: 'HISTORICAL',
                protected: false,
              },
            }],
            deleteResults: () => 0,
            deleteDeliveryAttempts: () => 0,
            deleteActions: () => 0,
            deleteCompletedSyncRuns: () => 0,
            deleteTriggers: () => 1,
          }),
        },
        sync: {
          transaction: (operation) => operation({
            loadSnapshotCandidates: () => [],
            deleteSnapshotLogs: () => 0,
            deleteSnapshots: () => 0,
            loadRunCandidates: () => [],
            deleteRuns: () => 0,
          }),
        },
      };
      const host = {};
      registerSyncEngineRetention(host, { effects });

      expect(getSyncEngineRetention(
        host as Parameters<typeof getSyncEngineRetention>[0],
      ).cleanup({
        tarRetentionDays: 30,
        syncRetentionDays: 7,
      })).toEqual({
        tarRecordsDeleted: 1,
        syncRecordsDeleted: 0,
      });
    });

  it('executes focused TAR and Sync cleanup through semantic effects',
    async () => {
      const calls: unknown[] = [];
      const effects: AsyncEngineRetentionPersistenceEffects = {
        mode: 'async',
        tar: {
          transaction: async (operation) => {
            calls.push(['tar-transaction']);
            return operation({
              loadCandidates: async (selection) => {
                calls.push(['tar-candidates', selection.cutoffAt]);
                return [{
                  id: 'tar-boundary',
                  expired: true,
                  hasPendingDelivery: false,
                  syncHistory: {
                    classification: 'HISTORICAL',
                    protected: false,
                  },
                }];
              },
              deleteResults: async (ids) => {
                calls.push(['delete-results', ids]);
                return 1;
              },
              deleteDeliveryAttempts: async (ids) => {
                calls.push(['delete-delivery-attempts', ids]);
                return 1;
              },
              deleteActions: async (ids) => {
                calls.push(['delete-actions', ids]);
                return 1;
              },
              deleteCompletedSyncRuns: async (ids) => {
                calls.push(['delete-sync-runs-for-tar', ids]);
                return 1;
              },
              deleteTriggers: async (ids) => {
                calls.push(['delete-triggers', ids]);
                return 1;
              },
            });
          },
        },
        sync: {
          transaction: async (operation) => {
            calls.push(['sync-transaction']);
            return operation({
              loadSnapshotCandidates: async (selection) => {
                calls.push(['snapshot-candidates', selection.cutoffAt]);
                return [{
                  id: 'snapshot-delete',
                  expired: true,
                  hasNewerSuccessfulSnapshot: true,
                }];
              },
              deleteSnapshotLogs: async (ids) => {
                calls.push(['delete-snapshot-logs', ids]);
                return 2;
              },
              deleteSnapshots: async (ids) => {
                calls.push(['delete-snapshots', ids]);
                return 3;
              },
              loadRunCandidates: async (selection) => {
                calls.push(['run-candidates', selection.cutoffAt]);
                return [{
                  id: 'run-delete',
                  expired: true,
                }];
              },
              deleteRuns: async (ids) => {
                calls.push(['delete-runs', ids]);
                return 4;
              },
            });
          },
        },
      };
      const host = {};
      registerAsyncEngineRetention(host, { effects });
      const retention = getAsyncEngineRetention(
        host as Parameters<typeof getAsyncEngineRetention>[0],
      );

      await expect(retention.cleanup({
        tarRetentionDays: 30,
        syncRetentionDays: 7,
        referenceTime: '2026-02-01T00:00:00.000Z',
      })).resolves.toEqual({
        tarRecordsDeleted: 1,
        syncRecordsDeleted: 9,
      });
      expect(calls).toEqual([
        ['sync-transaction'],
        ['snapshot-candidates', '2026-01-25T00:00:00.000Z'],
        ['delete-snapshot-logs', ['snapshot-delete']],
        ['delete-snapshots', ['snapshot-delete']],
        ['run-candidates', '2026-01-25T00:00:00.000Z'],
        ['delete-runs', ['run-delete']],
        ['tar-transaction'],
        ['tar-candidates', '2026-01-02T00:00:00.000Z'],
        ['delete-results', ['tar-boundary']],
        ['delete-delivery-attempts', ['tar-boundary']],
        ['delete-actions', ['tar-boundary']],
        ['delete-sync-runs-for-tar', ['tar-boundary']],
        ['delete-triggers', ['tar-boundary']],
      ]);
    });

  it('keeps focused entry points and aggregate cleanup compatible', async () => {
    const policy: EngineRetentionPolicy = {
      tarRetentionDays: 30,
      syncRetentionDays: 7,
      referenceTime: '2026-02-01T00:00:00.000Z',
    };
    const retention = createAsyncEngineRetention({
      effects: createEffects({
        tarDeleted: 4,
        syncDeleted: 3,
      }),
    });

    await expect(retention.cleanupSync(policy)).resolves.toBe(3);
    await expect(retention.cleanupTar(policy)).resolves.toBe(4);
    await expect(retention.cleanup(policy)).resolves.toEqual({
      tarRecordsDeleted: 4,
      syncRecordsDeleted: 3,
    });
  });

  it('preserves direct APP compatibility methods as focused delegates',
    async () => {
      const persistence = await openTestAppPersistence({
        driver: 'sqlite',
        connection: ':memory:',
      });

      try {
        await persistence.execute(
          'INSERT INTO systems (id, name, type) VALUES (?, ?, ?)',
          ['compat-system', 'compat-system', 'contract'],
        );
        await persistence.execute(
          'INSERT INTO entities (id, name, zod_schema) VALUES (?, ?, ?)',
          ['compat-entity', 'compat-entity', '{}'],
        );
        await persistence.execute(`
          INSERT INTO triggers (
            id, source_system, event_type, source_id, raw_payload, created_at
          ) VALUES (?, ?, ?, ?, '{}', ?)
        `, [
          'compat-trigger',
          'compat-source',
          'compat.event',
          'compat-source-id',
          '2000-01-01T00:00:00.000Z',
        ]);
        await persistence.execute(`
          INSERT INTO polling_runs (
            id, system_id, entity_id, started_at, completed_at, status
          ) VALUES
            (?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, 'SUCCESS')
        `, [
          'compat-old-snapshot',
          'compat-system',
          'compat-entity',
          '2000-01-01T00:00:00.000Z',
          '2000-01-01T00:01:00.000Z',
          'compat-new-snapshot',
          'compat-system',
          'compat-entity',
          '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:01:00.000Z',
        ]);

        await expect(persistence.deleteExpiredRecords(30)).resolves.toBe(1);
        await expect(persistence.deleteExpiredSyncRecords(30)).resolves.toBe(1);
      } finally {
        await persistence.close();
      }
    });

  it('classifies normalized Sync lifecycle facts in Engine Retention',
    async () => {
      const deletedSnapshots: string[][] = [];
      const deletedRuns: string[][] = [];
      const retention = createAsyncEngineRetention({
        effects: {
          mode: 'async',
          tar: {
            transaction: async (operation) => operation({
              loadCandidates: async () => [],
              deleteResults: async () => 0,
              deleteDeliveryAttempts: async () => 0,
              deleteActions: async () => 0,
              deleteCompletedSyncRuns: async () => 0,
              deleteTriggers: async () => 0,
            }),
          },
          sync: {
            transaction: async (operation) => operation({
              loadSnapshotCandidates: async () => [{
                id: 'snapshot-delete',
                expired: true,
                hasNewerSuccessfulSnapshot: true,
              }, {
                id: 'snapshot-protected',
                expired: true,
                hasNewerSuccessfulSnapshot: true,
                hasOpenReview: true,
              }],
              deleteSnapshotLogs: async (ids) => ids.length,
              deleteSnapshots: async (ids) => {
                deletedSnapshots.push([...ids]);
                return ids.length;
              },
              loadRunCandidates: async () => [{
                id: 'run-delete',
                expired: true,
              }, {
                id: 'run-protected',
                expired: true,
                hasActiveSchedule: true,
              }],
              deleteRuns: async (ids) => {
                deletedRuns.push([...ids]);
                return ids.length;
              },
            }),
          },
        },
      });

      await expect(retention.cleanupSync({
        tarRetentionDays: 30,
        syncRetentionDays: 7,
      })).resolves.toBe(3);
      expect(deletedSnapshots).toEqual([['snapshot-delete']]);
      expect(deletedRuns).toEqual([['run-delete']]);
    });

  it('classifies normalized TAR lifecycle facts in Engine Retention',
    async () => {
      const deletedTriggers: string[][] = [];
      const retention = createAsyncEngineRetention({
        effects: {
          mode: 'async',
          tar: {
            transaction: async (operation) => operation({
              loadCandidates: async () => [{
                id: 'tar-delete',
                expired: true,
                hasPendingDelivery: false,
                hasActiveRun: false,
                hasSnapshot: false,
                hasBootstrapEvidence: false,
              }, {
                id: 'tar-pending-delivery',
                expired: true,
                hasPendingDelivery: true,
                hasActiveRun: false,
                hasSnapshot: false,
                hasBootstrapEvidence: false,
              }, {
                id: 'tar-active-run',
                expired: true,
                hasPendingDelivery: false,
                hasActiveRun: true,
                hasSnapshot: false,
                hasBootstrapEvidence: false,
              }, {
                id: 'tar-retained-snapshot',
                expired: true,
                hasPendingDelivery: false,
                hasActiveRun: false,
                hasSnapshot: true,
                hasBootstrapEvidence: false,
              }, {
                id: 'tar-recoverable-failure',
                expired: true,
                hasPendingDelivery: false,
                hasActiveRun: false,
                hasSnapshot: false,
                hasBootstrapEvidence: true,
                hasFailedBootstrap: true,
              }, {
                id: 'tar-active-review',
                expired: true,
                hasPendingDelivery: false,
                hasActiveRun: false,
                hasSnapshot: false,
                hasBootstrapEvidence: true,
                hasActiveBootstrapReview: true,
              }, {
                id: 'tar-activating-bootstrap',
                expired: true,
                hasPendingDelivery: false,
                hasActiveRun: false,
                hasSnapshot: false,
                hasBootstrapEvidence: true,
              }, {
                id: 'tar-successful-bootstrap',
                expired: true,
                hasPendingDelivery: false,
                hasActiveRun: false,
                hasSnapshot: false,
                hasBootstrapEvidence: true,
                hasSuccessfulBootstrap: true,
              }],
              deleteResults: async () => 0,
              deleteDeliveryAttempts: async () => 0,
              deleteActions: async () => 0,
              deleteCompletedSyncRuns: async () => 0,
              deleteTriggers: async (ids) => {
                deletedTriggers.push([...ids]);
                return ids.length;
              },
            }),
          },
          sync: {
            transaction: async () => 0,
          },
        },
      });

      await expect(retention.cleanupTar({
        tarRetentionDays: 30,
        syncRetentionDays: 7,
      })).resolves.toBe(1);
      expect(deletedTriggers).toEqual([['tar-delete']]);
    });

  it('propagates deletion failures instead of returning successful accounting',
    async () => {
      const committed: string[] = [];
      const effects: AsyncEngineRetentionPersistenceEffects = {
        mode: 'async',
        tar: {
          transaction: async (operation) => {
            const pending: string[] = [];
            try {
              const result = await operation(
                createTarEffects(pending, 1, true),
              );
              committed.push(...pending);
              return result;
            } catch {
              pending.length = 0;
              throw new Error('semantic TAR transaction rolled back');
            }
          },
        },
        sync: {
          transaction: async () => 0,
        },
      };
      const retention = createAsyncEngineRetention({ effects });

      await expect(retention.cleanupTar({
        tarRetentionDays: 30,
        syncRetentionDays: 7,
      })).rejects.toThrow('semantic TAR transaction rolled back');
      expect(committed).toEqual([]);
    });

  it('rolls back every Sync delete effect before rejecting a partial count',
    async () => {
      const database = new Database(':memory:');
      database.exec(`
        CREATE TABLE sync_logs (id TEXT PRIMARY KEY);
        CREATE TABLE polling_runs (id TEXT PRIMARY KEY);
        CREATE TABLE sync_runs (id TEXT PRIMARY KEY);
        INSERT INTO sync_logs VALUES ('snapshot-log');
        INSERT INTO polling_runs VALUES ('snapshot-delete');
        INSERT INTO sync_runs VALUES ('run-delete');
      `);
      try {
        const effects: AsyncEngineRetentionPersistenceEffects = {
          mode: 'async',
          tar: {
            transaction: async (operation) => operation({
              loadCandidates: async () => [],
              deleteResults: async () => 0,
              deleteDeliveryAttempts: async () => 0,
              deleteActions: async () => 0,
              deleteCompletedSyncRuns: async () => 0,
              deleteTriggers: async () => 0,
            }),
          },
          sync: {
            transaction: async (operation) => database.transaction(() =>
              operation({
                loadSnapshotCandidates: () => [{
                  id: 'snapshot-delete',
                  expired: true,
                  hasNewerSuccessfulSnapshot: true,
                }],
                deleteSnapshotLogs: () => database.prepare(
                  'DELETE FROM sync_logs',
                ).run().changes,
                deleteSnapshots: () => database.prepare(
                  'DELETE FROM polling_runs',
                ).run().changes,
                loadRunCandidates: () => [{
                  id: 'run-delete',
                  expired: true,
                }],
                deleteRuns: () => {
                  database.prepare('DELETE FROM sync_runs').run();
                  throw new Error('injected Sync delete failure');
                },
              }))(),
          },
        };
        const retention = createAsyncEngineRetention({ effects });

        await expect(retention.cleanupSync({
          tarRetentionDays: 30,
          syncRetentionDays: 7,
        })).rejects.toThrow('injected Sync delete failure');
        expect(database.prepare('SELECT COUNT(*) AS count FROM sync_logs')
          .get()).toEqual({ count: 1 });
        expect(database.prepare('SELECT COUNT(*) AS count FROM polling_runs')
          .get()).toEqual({ count: 1 });
        expect(database.prepare('SELECT COUNT(*) AS count FROM sync_runs')
          .get()).toEqual({ count: 1 });
      } finally {
        database.close();
      }
    });

  it('assimilates cross-realm asynchronous semantic effect results',
    async () => {
      const retention = createAsyncEngineRetention({
        effects: createCrossRealmEffects(),
      });

      await expect(retention.cleanup({
        tarRetentionDays: 30,
        syncRetentionDays: 7,
      })).resolves.toEqual({
        tarRecordsDeleted: 2,
        syncRecordsDeleted: 3,
      });
    });

  it('rolls back concrete TAR deletes when Trigger deletion fails',
    async () => {
      const persistence = await openTestAppPersistence({
        driver: 'sqlite',
        connection: ':memory:',
      });
      const retention = getAsyncEngineRetention(persistence);
      const triggerId = 'rollback-tar-trigger';
      const actionId = 'rollback-tar-action';

      try {
        await persistence.execute(`
          INSERT INTO triggers (
            id, source_system, event_type, source_id, raw_payload, created_at
          ) VALUES (?, ?, ?, ?, '{}', ?)
        `, [
          triggerId,
          'contract-source',
          'contract.rollback',
          'rollback-source',
          '2000-01-01T00:00:00.000Z',
        ]);
        await persistence.execute(`
          INSERT INTO actions (
            id, transaction_id, action_index, target_system,
            transformed_payload, status
          ) VALUES (?, ?, 0, 'contract-target', '{}', 'SUCCESS')
        `, [actionId, triggerId]);
        await persistence.execute(`
          INSERT INTO results (
            id, transaction_id, action_index, http_status,
            response_payload, status
          ) VALUES (?, ?, 0, 200, '{}', 'SUCCESS')
        `, ['rollback-tar-result', triggerId]);
        await persistence.execute(`
          INSERT INTO action_delivery_attempts (
            id, action_id, attempt_number, phase, status, http_status,
            response_payload
          ) VALUES (?, ?, 1, 'DELIVERY', 'SUCCESS', 200, '{}')
        `, ['rollback-tar-attempt', actionId]);
        await persistence.execute(`
          CREATE TRIGGER reject_tar_trigger_delete
          BEFORE DELETE ON triggers
          BEGIN
            SELECT RAISE(ABORT, 'injected TAR delete failure');
          END
        `);

        await expect(retention.cleanupTar({
          tarRetentionDays: 30,
          syncRetentionDays: 7,
          referenceTime: '2001-01-31T00:00:00.000Z',
        })).rejects.toThrow('injected TAR delete failure');
        await expect(persistence.execute<{ count: number }>(`
          SELECT
            (SELECT COUNT(*) FROM triggers WHERE id = ?) +
            (SELECT COUNT(*) FROM actions WHERE id = ?) +
            (SELECT COUNT(*) FROM results
              WHERE transaction_id = ?) +
            (SELECT COUNT(*) FROM action_delivery_attempts
              WHERE action_id = ?) AS count
        `, [triggerId, actionId, triggerId, actionId]))
          .resolves.toMatchObject({ rows: [{ count: 4 }] });
      } finally {
        await persistence.close();
      }
    });

  it.each(allAppDatabaseCases())(
    'uses one reference time and distinct persisted policies on $driver',
    async (testCase) => {
      const suffix = randomUUID();
      const entityId = `retention-contract-entity-${suffix}`;
      const systemId = `retention-contract-system-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      const retention = getAsyncEngineRetention(persistence);
      const policy = {
        tarRetentionDays: 30,
        syncRetentionDays: 7,
        referenceTime: '2001-01-31T00:00:00.000Z',
      };

      try {
        await retention.cleanup(policy);
        await persistence.execute(
          'INSERT INTO entities (id, name, zod_schema) VALUES (?, ?, ?)',
          [entityId, entityId, '{}'],
        );
        await persistence.execute(
          'INSERT INTO systems (id, name, type) VALUES (?, ?, ?)',
          [systemId, systemId, 'contract'],
        );
        await persistence.execute(`
          INSERT INTO triggers (
            id, source_system, event_type, source_id, raw_payload, created_at
          ) VALUES
            (?, ?, ?, ?, '{}', ?),
            (?, ?, ?, ?, '{}', ?),
            (?, ?, ?, ?, '{}', ?)
        `, [
          `tar-expired-${suffix}`,
          'contract-source',
          'contract.expired',
          `tar-expired-source-${suffix}`,
          '2000-12-31T23:59:59.999Z',
          `tar-boundary-${suffix}`,
          'contract-source',
          'contract.boundary',
          `tar-boundary-source-${suffix}`,
          '2001-01-01T00:00:00.000Z',
          `tar-protected-${suffix}`,
          'contract-source',
          'contract.protected',
          `tar-protected-source-${suffix}`,
          '2000-12-30T00:00:00.000Z',
        ]);
        await persistence.execute(`
          INSERT INTO actions (
            id, transaction_id, action_index, target_system,
            transformed_payload, status
          ) VALUES
            (?, ?, 0, 'contract-target', '{}', 'SUCCESS'),
            (?, ?, 0, 'contract-target', '{}', 'PENDING')
        `, [
          `tar-expired-action-${suffix}`,
          `tar-expired-${suffix}`,
          `tar-protected-action-${suffix}`,
          `tar-protected-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO results (
            id, transaction_id, action_index, http_status,
            response_payload, status
          ) VALUES (?, ?, 0, 200, '{}', 'SUCCESS')
        `, [
          `tar-expired-result-${suffix}`,
          `tar-expired-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO action_delivery_attempts (
            id, action_id, attempt_number, phase, status, http_status,
            response_payload
          ) VALUES (?, ?, 1, 'DELIVERY', 'SUCCESS', 200, '{}')
        `, [
          `tar-expired-attempt-${suffix}`,
          `tar-expired-action-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO polling_runs (
            id, system_id, entity_id, started_at, completed_at, status
          ) VALUES
            (?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, 'SUCCESS')
        `, [
          `sync-expired-${suffix}`,
          systemId,
          entityId,
          '2001-01-23T00:00:00.000Z',
          '2001-01-23T00:01:00.000Z',
          `sync-boundary-${suffix}`,
          systemId,
          entityId,
          '2001-01-24T00:00:00.000Z',
          '2001-01-24T00:00:00.000Z',
        ]);

        await expect(retention.cleanup(policy)).resolves.toEqual({
          tarRecordsDeleted: 1,
          syncRecordsDeleted: 1,
        });

        await expect(persistence.execute<{ id: string }>(`
          SELECT id
          FROM triggers
          WHERE id IN (?, ?, ?)
          ORDER BY id
        `, [
          `tar-boundary-${suffix}`,
          `tar-expired-${suffix}`,
          `tar-protected-${suffix}`,
        ])).resolves.toMatchObject({
          rows: [
            { id: `tar-boundary-${suffix}` },
            { id: `tar-protected-${suffix}` },
          ],
        });
        await expect(persistence.execute<{ id: string }>(`
          SELECT id
          FROM polling_runs
          WHERE id IN (?, ?)
          ORDER BY id
        `, [
          `sync-boundary-${suffix}`,
          `sync-expired-${suffix}`,
        ])).resolves.toMatchObject({
          rows: [{ id: `sync-boundary-${suffix}` }],
        });
        const remainingTar = await persistence.execute<{
          count: number | string;
        }>(`
          SELECT
            (SELECT COUNT(*) FROM results
              WHERE transaction_id = ?) +
            (SELECT COUNT(*) FROM action_delivery_attempts
              WHERE action_id = ?) +
            (SELECT COUNT(*) FROM actions
              WHERE transaction_id = ?) AS count
        `, [
          `tar-expired-${suffix}`,
          `tar-expired-action-${suffix}`,
          `tar-expired-${suffix}`,
        ]);
        expect(Number(remainingTar.rows[0]?.count)).toBe(0);
      } finally {
        await persistence.close();
      }
    },
  );
});

function createEffects(input: {
  readonly tarDeleted: number;
  readonly syncDeleted: number;
}): AsyncEngineRetentionPersistenceEffects {
  return {
    mode: 'async',
    tar: {
      transaction: (operation) =>
        operation(createTarEffects([], input.tarDeleted)),
    },
    sync: {
      transaction: async (operation) => operation({
        loadSnapshotCandidates: async () => [],
        deleteSnapshotLogs: async () => 0,
        deleteSnapshots: async () => 0,
        loadRunCandidates: async () => [{
          id: 'sync-delete',
          expired: true,
        }],
        deleteRuns: async () => input.syncDeleted,
      }),
    },
  };
}

function createTarEffects(
  pending: string[],
  deleted = 1,
  failAtTriggers = false,
) {
  return {
    loadCandidates: async () => [{
      id: 'tar-delete',
      expired: true,
      hasPendingDelivery: false,
      syncHistory: {
        classification: 'HISTORICAL' as const,
        protected: false,
      },
    }],
    deleteResults: async (ids: readonly string[]) => {
      pending.push('results');
      return ids.length;
    },
    deleteDeliveryAttempts: async (ids: readonly string[]) => {
      pending.push('attempts');
      return ids.length;
    },
    deleteActions: async (ids: readonly string[]) => {
      pending.push('actions');
      return ids.length;
    },
    deleteCompletedSyncRuns: async (ids: readonly string[]) => {
      pending.push('runs');
      return ids.length;
    },
    deleteTriggers: async (ids: readonly string[]) => {
      if (failAtTriggers) {
        throw new Error('injected deletion failure');
      }
      return ids.length > 0 ? deleted : 0;
    },
  };
}

function createCrossRealmEffects(): AsyncEngineRetentionPersistenceEffects {
  return {
    mode: 'async',
    tar: {
      transaction: async (operation) => operation({
        loadCandidates: async () => runInNewContext(`Promise.resolve([{
          id: 'tar-delete',
          expired: true,
          hasPendingDelivery: false,
          syncHistory: {
            classification: 'HISTORICAL',
            protected: false
          }
        }])`),
        deleteResults: async () => runInNewContext('Promise.resolve(0)'),
        deleteDeliveryAttempts: async () =>
          runInNewContext('Promise.resolve(0)'),
        deleteActions: async () => runInNewContext('Promise.resolve(0)'),
        deleteCompletedSyncRuns: async () =>
          runInNewContext('Promise.resolve(0)'),
        deleteTriggers: async () => runInNewContext('Promise.resolve(2)'),
      }),
    },
    sync: {
      transaction: async (operation) => operation({
        loadSnapshotCandidates: async () =>
          runInNewContext('Promise.resolve([])'),
        deleteSnapshotLogs: async () =>
          runInNewContext('Promise.resolve(0)'),
        deleteSnapshots: async () =>
          runInNewContext('Promise.resolve(0)'),
        loadRunCandidates: async () =>
          runInNewContext(`Promise.resolve([{
            id: 'run-delete',
            expired: true
          }])`),
        deleteRuns: async () => runInNewContext('Promise.resolve(3)'),
      }),
    },
  };
}

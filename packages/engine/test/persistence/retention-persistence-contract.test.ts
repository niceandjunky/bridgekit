// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  createAsyncEntityPersistenceContribution,
} from '../../src/contracts/entity-persistence.js';
import {
  classifyEngineSyncHistory,
  classifyEngineTarSyncHistory,
} from '../../src/persistence/engine-sync-history-transition.js';
import {
  classifyEngineSyncRunRetentionCandidate,
  classifyEngineSyncSnapshotRetentionCandidate,
  classifyEngineTarRetentionCandidate,
  createAsyncEngineRetention,
  getAsyncEngineRetention,
  getSyncEngineRetention,
  registerAsyncEngineRetention,
  registerSyncEngineRetention,
  selectEngineSyncRunRetentionIds,
  selectEngineSyncSnapshotRetentionIds,
  selectEngineTarRetentionIds,
  type AsyncEngineRetentionPersistenceEffects,
  type EngineRetentionPolicy,
  type SyncEngineRetentionPersistenceEffects,
} from '../../src/persistence/engine-retention.js';
import {
  normalizeSyncRunRetentionCandidate,
  normalizeSyncSnapshotRetentionCandidate,
  normalizeTarRetentionCandidate,
} from '../../src/persistence/sync-retention-candidates.js';
import {
  initializeDatabase,
} from '../../src/persistence/sqlite-app-persistence.js';
import {
  allAppDatabaseCases,
  openTestAppPersistence,
} from '../support/live-app-database.js';

function eligibleSyncSnapshotCandidate(
  id: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    expired: true,
    hasNewerSuccessfulSnapshot: true,
    isRunning: false,
    hasPendingDelivery: false,
    hasActiveRun: false,
    hasOpenReview: false,
    hasBootstrapEvidence: false,
    hasFailedBootstrap: false,
    hasActiveBootstrapReview: false,
    hasSuccessfulBootstrap: false,
    hasOpenBootstrapReview: false,
    hasActiveSchedule: false,
    hasDesiredProjectionReference: false,
    ...overrides,
  };
}

function eligibleSyncRunCandidate(
  id: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    expired: true,
    hasActiveSchedule: false,
    hasSnapshot: false,
    hasPendingDelivery: false,
    hasBootstrapEvidence: false,
    hasFailedBootstrap: false,
    hasActiveBootstrapReview: false,
    hasSuccessfulBootstrap: false,
    ...overrides,
  };
}

function eligibleTarCandidate(
  id: string,
  overrides: Record<string, unknown> = {},
) {
  const syncFactKeys = [
    'hasActiveRun',
    'hasSnapshot',
    'hasBootstrapEvidence',
    'hasFailedBootstrap',
    'hasActiveBootstrapReview',
    'hasSuccessfulBootstrap',
  ] as const;
  const values = {
    hasActiveRun: false,
    hasSnapshot: false,
    hasBootstrapEvidence: false,
    hasFailedBootstrap: false,
    hasActiveBootstrapReview: false,
    hasSuccessfulBootstrap: false,
    ...overrides,
  };
  for (const key of syncFactKeys) {
    if (!Object.hasOwn(overrides, key)) continue;
    const value = overrides[key];
    if (value === undefined) {
      return {
        id,
        expired: overrides.expired ?? true,
        hasPendingDelivery: overrides.hasPendingDelivery ?? false,
        syncHistory: undefined,
      };
    }
  }
  const malformedValue = syncFactKeys
    .map((key) => values[key])
    .find((value) =>
      typeof value !== 'boolean'
      && value !== 0
      && value !== 1
      && value !== '0'
      && value !== '1'
      && value !== 'true'
      && value !== 'false'
    );
  if (malformedValue !== undefined) {
    return {
      id,
      expired: overrides.expired ?? true,
      hasPendingDelivery: overrides.hasPendingDelivery ?? false,
      syncHistory: malformedValue,
    };
  }
  return {
    id,
    expired: overrides.expired ?? true,
    hasPendingDelivery: overrides.hasPendingDelivery ?? false,
    syncHistory: classifyEngineTarSyncHistory(values),
  };
}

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
                return [eligibleSyncSnapshotCandidate('snapshot-delete')];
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
                return [eligibleSyncRunCandidate('run-delete')];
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

  it('retains SQLite snapshots referenced by awaiting Bootstrap', async () => {
    const persistence = await openTestAppPersistence({
      driver: 'sqlite',
      connection: ':memory:',
    });
    const retention = getAsyncEngineRetention(persistence);

    try {
      await persistence.execute(
        'INSERT INTO systems (id, name, type) VALUES (?, ?, ?)',
        ['awaiting-system', 'awaiting-system', 'contract'],
      );
      await persistence.execute(
        'INSERT INTO entities (id, name, zod_schema) VALUES (?, ?, ?)',
        ['awaiting-entity', 'awaiting-entity', '{}'],
      );
      await persistence.execute(`
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload, created_at
        ) VALUES (?, ?, ?, ?, '{}', ?)
      `, [
        'awaiting-trigger',
        'contract-source',
        'contract.awaiting',
        'awaiting-source',
        '2001-01-01T00:00:00.000Z',
      ]);
      await persistence.execute(`
        INSERT INTO sync_schedules (
          process_name, source_system, event_type, recurrence, time_zone,
          next_due_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `, [
        'awaiting-process',
        'contract-source',
        'contract.awaiting',
        '{"type":"hourly","minute":0}',
        'UTC',
        '2099-01-01T00:00:00.000Z',
      ]);
      await persistence.execute(`
        INSERT INTO sync_runs (
          id, process_name, scheduled_occurrence_at, trigger_id, completed_at
        ) VALUES (?, ?, ?, ?, ?)
      `, [
        'awaiting-run',
        'awaiting-process',
        '2001-01-01T00:00:00.000Z',
        'awaiting-trigger',
        '2001-01-01T00:01:00.000Z',
      ]);
      await persistence.execute(`
        INSERT INTO polling_runs (
          id, system_id, entity_id, sync_run_id,
          started_at, completed_at, status
        ) VALUES
          (?, ?, ?, ?, ?, ?, 'SUCCESS'),
          (?, ?, ?, NULL, ?, ?, 'SUCCESS')
      `, [
        'awaiting-snapshot',
        'awaiting-system',
        'awaiting-entity',
        'awaiting-run',
        '2001-01-01T00:00:00.000Z',
        '2001-01-01T00:01:00.000Z',
        'newer-snapshot',
        'awaiting-system',
        'awaiting-entity',
        '2001-01-02T00:00:00.000Z',
        '2001-01-02T00:01:00.000Z',
      ]);
      await persistence.execute(`
        INSERT INTO sync_bootstrap_runs (
          id, process_name, source_system_id, target_system_id, entity_id,
          sync_run_id, source_polling_run_id, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'AWAITING_START')
      `, [
        'awaiting-bootstrap',
        'awaiting-process',
        'awaiting-system',
        'awaiting-system',
        'awaiting-entity',
        'awaiting-run',
        'awaiting-snapshot',
      ]);

      await expect(retention.cleanupSync({
        tarRetentionDays: 30,
        syncRetentionDays: 7,
        referenceTime: '2001-01-31T00:00:00.000Z',
      })).resolves.toBe(0);
      await expect(persistence.execute<{ id: string }>(`
        SELECT id
        FROM polling_runs
        WHERE id = ?
      `, ['awaiting-snapshot'])).resolves.toMatchObject({
        rows: [{ id: 'awaiting-snapshot' }],
      });
    } finally {
      await persistence.close();
    }
  });

  it('preserves synchronous SQLite cleanup delegates', () => {
    const persistence = initializeDatabase(':memory:');

    try {
      persistence.prepare(
        'INSERT INTO systems (id, name, type) VALUES (?, ?, ?)',
      ).run('sync-compat-system', 'sync-compat-system', 'contract');
      persistence.prepare(
        'INSERT INTO entities (id, name, zod_schema) VALUES (?, ?, ?)',
      ).run('sync-compat-entity', 'sync-compat-entity', '{}');
      persistence.prepare(`
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload, created_at
        ) VALUES (?, ?, ?, ?, '{}', ?)
      `).run(
        'sync-compat-trigger',
        'contract-source',
        'contract.compat',
        'sync-compat-source',
        '2000-01-01T00:00:00.000Z',
      );
      persistence.prepare(`
        INSERT INTO polling_runs (
          id, system_id, entity_id, started_at, completed_at, status
        ) VALUES
          (?, ?, ?, ?, ?, 'SUCCESS'),
          (?, ?, ?, ?, ?, 'SUCCESS')
      `).run(
        'sync-compat-old',
        'sync-compat-system',
        'sync-compat-entity',
        '2000-01-01T00:00:00.000Z',
        '2000-01-01T00:01:00.000Z',
        'sync-compat-new',
        'sync-compat-system',
        'sync-compat-entity',
        '2099-01-01T00:00:00.000Z',
        '2099-01-01T00:01:00.000Z',
      );

      expect(persistence.deleteExpiredRecords(30)).toBe(1);
      expect(persistence.deleteExpiredSyncRecords(30)).toBe(1);
      expect(persistence.prepare(`
        SELECT id
        FROM polling_runs
        WHERE id = ?
      `).get('sync-compat-new')).toEqual({ id: 'sync-compat-new' });
    } finally {
      persistence.close();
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
              loadSnapshotCandidates: async () => [
                eligibleSyncSnapshotCandidate('snapshot-delete'),
                eligibleSyncSnapshotCandidate('snapshot-protected', {
                  hasOpenReview: true,
                }),
              ],
              deleteSnapshotLogs: async (ids) => ids.length,
              deleteSnapshots: async (ids) => {
                deletedSnapshots.push([...ids]);
                return ids.length;
              },
              loadRunCandidates: async () => [
                eligibleSyncRunCandidate('run-delete'),
                eligibleSyncRunCandidate('run-protected', {
                  hasActiveSchedule: true,
                }),
              ],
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
                syncHistory: classifyEngineSyncHistory({
                  historical: true,
                }),
              }, {
                id: 'tar-pending-delivery',
                expired: true,
                hasPendingDelivery: true,
                syncHistory: classifyEngineSyncHistory({
                  historical: true,
                }),
              }, {
                id: 'tar-active-run',
                expired: true,
                hasPendingDelivery: false,
                syncHistory: classifyEngineSyncHistory({
                  current: true,
                }),
              }, {
                id: 'tar-retained-snapshot',
                expired: true,
                hasPendingDelivery: false,
                syncHistory: classifyEngineSyncHistory({
                  current: true,
                }),
              }, {
                id: 'tar-recoverable-failure',
                expired: true,
                hasPendingDelivery: false,
                syncHistory: classifyEngineSyncHistory({
                  failedRecoverable: true,
                }),
              }, {
                id: 'tar-active-review',
                expired: true,
                hasPendingDelivery: false,
                syncHistory: classifyEngineSyncHistory({
                  activeReview: true,
                }),
              }, {
                id: 'tar-activating-bootstrap',
                expired: true,
                hasPendingDelivery: false,
                syncHistory: classifyEngineSyncHistory({
                  activating: true,
                }),
              }, {
                id: 'tar-successful-bootstrap',
                expired: true,
                hasPendingDelivery: false,
                syncHistory: classifyEngineSyncHistory({
                  successful: true,
                }),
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

  it('observes indeterminate cleanup decisions without changing counts',
    async () => {
      const observations: unknown[] = [];
      const retention = createAsyncEngineRetention({
        observe: (decision) => observations.push(decision),
        effects: {
          mode: 'async',
          tar: {
            transaction: async (operation) => operation({
              loadCandidates: async () => [{
                id: 'tar-malformed',
                expired: true,
                hasPendingDelivery: false,
                syncHistory: { unsupported: true },
              }],
              deleteResults: async () => 0,
              deleteDeliveryAttempts: async () => 0,
              deleteActions: async () => 0,
              deleteCompletedSyncRuns: async () => 0,
              deleteTriggers: async () => 0,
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
      })).resolves.toBe(0);
      expect(observations).toEqual([{
        kind: 'TAR',
        id: 'tar-malformed',
        disposition: 'INDETERMINATE',
        reason: 'UNSUPPORTED_FACTS',
        factIssues: [{
          fact: 'syncHistory',
          reason: 'UNSUPPORTED',
        }],
      }]);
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
                loadSnapshotCandidates: () => [
                  eligibleSyncSnapshotCandidate('snapshot-delete'),
                ],
                deleteSnapshotLogs: () => database.prepare(
                  'DELETE FROM sync_logs',
                ).run().changes,
                deleteSnapshots: () => database.prepare(
                  'DELETE FROM polling_runs',
                ).run().changes,
                loadRunCandidates: () => [
                  eligibleSyncRunCandidate('run-delete'),
                ],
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

        const cleanup = await retention.cleanup(policy);
        expect(cleanup.tarRecordsDeleted).toBeGreaterThanOrEqual(1);
        expect(cleanup.syncRecordsDeleted).toBeGreaterThanOrEqual(1);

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

describe('Engine retention persistence contract', () => {
  it('does not fall back from pre-classified Sync history to legacy TAR facts', () => {
    const candidate = {
      id: 'tar-legacy-facts-only',
      expired: true,
      hasPendingDelivery: false,
      hasActiveRun: false,
      hasSnapshot: false,
      hasBootstrapEvidence: false,
      hasFailedBootstrap: false,
      hasActiveBootstrapReview: false,
      hasSuccessfulBootstrap: false,
    };

    expect(classifyEngineTarRetentionCandidate(candidate)).toEqual({
      kind: 'TAR',
      id: 'tar-legacy-facts-only',
      disposition: 'INDETERMINATE',
      reason: 'MISSING_FACTS',
      factIssues: [{
        fact: 'syncHistory',
        reason: 'MISSING',
      }],
    });
    expect(selectEngineTarRetentionIds([candidate])).toEqual([]);
  });

  it('preserves malformed adapter facts for fail-closed classification', () => {
    const candidate = normalizeTarRetentionCandidate({
      id: 'tar-malformed-normalized',
      expired: true,
      hasPendingDelivery: false,
      syncHistory: null,
    });

    expect(classifyEngineTarRetentionCandidate(candidate)).toMatchObject({
      disposition: 'INDETERMINATE',
      reason: 'MALFORMED_FACTS',
      factIssues: [{
        fact: 'syncHistory',
        reason: 'MALFORMED',
      }],
    });
    expect(selectEngineTarRetentionIds([candidate])).toEqual([]);

    const snapshot = normalizeSyncSnapshotRetentionCandidate(
      eligibleSyncSnapshotCandidate('snapshot-normalized', {
        hasPendingDelivery: null,
      }),
    );
    expect(classifyEngineSyncSnapshotRetentionCandidate(snapshot))
      .toMatchObject({
        disposition: 'INDETERMINATE',
        reason: 'MALFORMED_FACTS',
        factIssues: [{
          fact: 'hasPendingDelivery',
          reason: 'MALFORMED',
        }],
      });
    const run = normalizeSyncRunRetentionCandidate({
      ...eligibleSyncRunCandidate('run-normalized'),
      hasSnapshot: undefined,
    });
    expect(classifyEngineSyncRunRetentionCandidate(run)).toMatchObject({
      disposition: 'INDETERMINATE',
      reason: 'MISSING_FACTS',
      factIssues: [{
        fact: 'hasSnapshot',
        reason: 'MISSING',
      }],
    });
  });

  it('classifies eligible and protected Sync retention candidates', () => {
    const snapshot = {
      id: 'snapshot-eligible',
      expired: true,
      hasNewerSuccessfulSnapshot: true,
      isRunning: false,
      hasPendingDelivery: false,
      hasActiveRun: false,
      hasOpenReview: false,
      hasBootstrapEvidence: false,
      hasFailedBootstrap: false,
      hasActiveBootstrapReview: false,
      hasSuccessfulBootstrap: false,
      hasOpenBootstrapReview: false,
      hasActiveSchedule: false,
      hasDesiredProjectionReference: false,
    };
    const run = {
      id: 'run-eligible',
      expired: true,
      hasActiveSchedule: false,
      hasSnapshot: false,
      hasPendingDelivery: false,
      hasBootstrapEvidence: false,
      hasFailedBootstrap: false,
      hasActiveBootstrapReview: false,
      hasSuccessfulBootstrap: false,
    };

    expect(classifyEngineSyncSnapshotRetentionCandidate(snapshot)).toMatchObject({
      kind: 'SYNC_SNAPSHOT',
      id: 'snapshot-eligible',
      disposition: 'DELETE',
      reason: 'ELIGIBLE',
    });
    expect(classifyEngineSyncSnapshotRetentionCandidate({
      ...snapshot,
      id: 'snapshot-running',
      isRunning: true,
    })).toMatchObject({
      kind: 'SYNC_SNAPSHOT',
      id: 'snapshot-running',
      disposition: 'RETAIN',
      reason: 'PROTECTED',
    });
    expect(classifyEngineSyncRunRetentionCandidate(run)).toMatchObject({
      kind: 'SYNC_RUN',
      id: 'run-eligible',
      disposition: 'DELETE',
      reason: 'ELIGIBLE',
    });
    expect(classifyEngineSyncRunRetentionCandidate({
      ...run,
      id: 'run-scheduled',
      hasActiveSchedule: true,
    })).toMatchObject({
      kind: 'SYNC_RUN',
      id: 'run-scheduled',
      disposition: 'RETAIN',
      reason: 'PROTECTED',
    });
  });

  it.each([
    ['eligible', {}, 'DELETE', 'ELIGIBLE'],
    ['not expired', { expired: false }, 'RETAIN', 'NOT_EXPIRED'],
    [
      'pending Action Delivery',
      { hasPendingDelivery: true },
      'RETAIN',
      'PROTECTED',
    ],
    ['active Sync', { hasActiveRun: true }, 'RETAIN', 'PROTECTED'],
    ['retained snapshot', { hasSnapshot: true }, 'RETAIN', 'PROTECTED'],
    [
      'failed Bootstrap',
      { hasBootstrapEvidence: true, hasFailedBootstrap: true },
      'RETAIN',
      'PROTECTED',
    ],
    [
      'active Bootstrap review',
      { hasBootstrapEvidence: true, hasActiveBootstrapReview: true },
      'RETAIN',
      'PROTECTED',
    ],
    [
      'activating Bootstrap',
      { hasBootstrapEvidence: true },
      'RETAIN',
      'PROTECTED',
    ],
    [
      'successful Bootstrap',
      { hasBootstrapEvidence: true, hasSuccessfulBootstrap: true },
      'RETAIN',
      'PROTECTED',
    ],
    ['missing fact', { hasSnapshot: undefined }, 'INDETERMINATE',
      'MISSING_FACTS'],
    ['malformed fact', { hasSnapshot: null }, 'INDETERMINATE',
      'MALFORMED_FACTS'],
    ['unsupported fact', { hasSnapshot: 'yes' }, 'INDETERMINATE',
      'UNSUPPORTED_FACTS'],
  ] as const)(
    'applies the TAR eligibility matrix to %s candidates',
    (_name, overrides, disposition, reason) => {
      expect(classifyEngineTarRetentionCandidate(eligibleTarCandidate(
        `tar-${disposition.toLowerCase()}`,
        overrides,
      ))).toMatchObject({ disposition, reason });
    },
  );

  it.each([
    ['eligible', {}, 'DELETE', 'ELIGIBLE'],
    ['not expired', { expired: false }, 'RETAIN', 'NOT_EXPIRED'],
    [
      'not replaceable',
      { hasNewerSuccessfulSnapshot: false },
      'RETAIN',
      'NOT_REPLACEABLE',
    ],
    ['running', { isRunning: true }, 'RETAIN', 'PROTECTED'],
    [
      'pending Action Delivery',
      { hasPendingDelivery: true },
      'RETAIN',
      'PROTECTED',
    ],
    ['active Sync Run', { hasActiveRun: true }, 'RETAIN', 'PROTECTED'],
    ['open Sync review', { hasOpenReview: true }, 'RETAIN', 'PROTECTED'],
    [
      'failed Bootstrap',
      { hasBootstrapEvidence: true, hasFailedBootstrap: true },
      'RETAIN',
      'PROTECTED',
    ],
    [
      'active Bootstrap review',
      { hasBootstrapEvidence: true, hasActiveBootstrapReview: true },
      'RETAIN',
      'PROTECTED',
    ],
    [
      'successful Bootstrap',
      { hasBootstrapEvidence: true, hasSuccessfulBootstrap: true },
      'RETAIN',
      'PROTECTED',
    ],
    [
      'open Bootstrap review',
      { hasOpenBootstrapReview: true },
      'RETAIN',
      'PROTECTED',
    ],
    ['active schedule', { hasActiveSchedule: true }, 'RETAIN', 'PROTECTED'],
    [
      'desired projection reference',
      { hasDesiredProjectionReference: true },
      'RETAIN',
      'PROTECTED',
    ],
    [
      'activating Bootstrap',
      { hasBootstrapEvidence: true },
      'RETAIN',
      'PROTECTED',
    ],
    ['missing fact', { isRunning: undefined }, 'INDETERMINATE',
      'MISSING_FACTS'],
    ['malformed fact', { isRunning: [] }, 'INDETERMINATE',
      'MALFORMED_FACTS'],
    ['unsupported fact', { isRunning: 2 }, 'INDETERMINATE',
      'UNSUPPORTED_FACTS'],
  ] as const)(
    'applies the Sync snapshot eligibility matrix to %s candidates',
    (_name, overrides, disposition, reason) => {
      expect(classifyEngineSyncSnapshotRetentionCandidate(
        eligibleSyncSnapshotCandidate(
          `snapshot-${disposition.toLowerCase()}`,
          overrides,
        ),
      )).toMatchObject({ disposition, reason });
    },
  );

  it.each([
    ['eligible', {}, 'DELETE', 'ELIGIBLE'],
    ['not expired', { expired: false }, 'RETAIN', 'NOT_EXPIRED'],
    ['active schedule', { hasActiveSchedule: true }, 'RETAIN', 'PROTECTED'],
    ['snapshot-backed', { hasSnapshot: true }, 'RETAIN', 'PROTECTED'],
    [
      'pending Action Delivery',
      { hasPendingDelivery: true },
      'RETAIN',
      'PROTECTED',
    ],
    [
      'failed Bootstrap',
      { hasBootstrapEvidence: true, hasFailedBootstrap: true },
      'RETAIN',
      'PROTECTED',
    ],
    [
      'active Bootstrap review',
      { hasBootstrapEvidence: true, hasActiveBootstrapReview: true },
      'RETAIN',
      'PROTECTED',
    ],
    [
      'activating Bootstrap',
      { hasBootstrapEvidence: true },
      'RETAIN',
      'PROTECTED',
    ],
    [
      'successful Bootstrap',
      { hasBootstrapEvidence: true, hasSuccessfulBootstrap: true },
      'RETAIN',
      'PROTECTED',
    ],
    ['missing fact', { hasSnapshot: undefined }, 'INDETERMINATE',
      'MISSING_FACTS'],
    ['malformed fact', { hasSnapshot: {} }, 'INDETERMINATE',
      'MALFORMED_FACTS'],
    ['unsupported fact', { hasSnapshot: 'unknown' }, 'INDETERMINATE',
      'UNSUPPORTED_FACTS'],
  ] as const)(
    'applies the Sync Run eligibility matrix to %s candidates',
    (_name, overrides, disposition, reason) => {
      expect(classifyEngineSyncRunRetentionCandidate(
        eligibleSyncRunCandidate(
          `run-${disposition.toLowerCase()}`,
          overrides,
        ),
      )).toMatchObject({ disposition, reason });
    },
  );

  it('fails closed when a TAR retention fact is unsupported', () => {
    expect(classifyEngineTarRetentionCandidate({
      id: 'tar-unsupported',
      expired: true,
      hasPendingDelivery: false,
      syncHistory: 'unsupported',
    })).toEqual({
      kind: 'TAR',
      id: 'tar-unsupported',
      disposition: 'INDETERMINATE',
      reason: 'UNSUPPORTED_FACTS',
      factIssues: [{
        fact: 'syncHistory',
        reason: 'UNSUPPORTED',
      }],
    });
    expect(selectEngineTarRetentionIds([{
      id: 'tar-unsupported',
      expired: true,
      hasPendingDelivery: false,
      syncHistory: 'unsupported',
    }])).toEqual([]);
  });

  it('fails closed on unsupported pre-classified Sync lifecycle state', () => {
    const decision = classifyEngineTarRetentionCandidate({
      id: 'tar-future-state',
      expired: true,
      hasPendingDelivery: false,
      syncHistory: {
        classification: 'FUTURE',
        protected: false,
      },
    });

    expect(decision).toEqual({
      kind: 'TAR',
      id: 'tar-future-state',
      disposition: 'INDETERMINATE',
      reason: 'UNSUPPORTED_FACTS',
      factIssues: [{
        fact: 'syncHistory',
        reason: 'UNSUPPORTED',
      }],
    });
  });

  it('selects PostgreSQL rows with lowercase unquoted aliases', () => {
    const protectedHistory = classifyEngineSyncHistory({
      activeReview: true,
    });
    expect(selectEngineTarRetentionIds([{
      id: 'tar-delete',
      expired: true,
      haspendingdelivery: false,
      syncHistory: protectedHistory,
    }])).toEqual([]);
    expect(selectEngineTarRetentionIds([{
      id: 'tar-delete',
      expired: true,
      haspendingdelivery: false,
      syncHistory: classifyEngineSyncHistory({ historical: true }),
    }])).toEqual(['tar-delete']);
    expect(selectEngineSyncSnapshotRetentionIds([{
      id: 'snapshot-protected',
      expired: true,
      isrunning: false,
      hasnewersuccessfulsnapshot: true,
      haspendingdelivery: false,
      hasactiverun: false,
      hasopenreview: true,
      hasbootstrapevidence: false,
      hasfailedbootstrap: false,
      hasactivebootstrapreview: false,
      hassuccessfulbootstrap: false,
      hasopenbootstrapreview: false,
      hasactiveschedule: false,
      hasdesiredprojectionreference: false,
    }])).toEqual([]);
    expect(selectEngineSyncSnapshotRetentionIds([{
      id: 'snapshot-delete',
      expired: true,
      isrunning: false,
      hasnewersuccessfulsnapshot: true,
      haspendingdelivery: false,
      hasactiverun: false,
      hasopenreview: false,
      hasbootstrapevidence: false,
      hasfailedbootstrap: false,
      hasactivebootstrapreview: false,
      hassuccessfulbootstrap: false,
      hasopenbootstrapreview: false,
      hasactiveschedule: false,
      hasdesiredprojectionreference: false,
    }])).toEqual(['snapshot-delete']);
    expect(selectEngineSyncRunRetentionIds([{
      id: 'run-protected',
      expired: true,
      hasactiveschedule: true,
      hassnapshot: false,
      haspendingdelivery: false,
      hasbootstrapevidence: false,
      hasfailedbootstrap: false,
      hasactivebootstrapreview: false,
      hassuccessfulbootstrap: false,
    }])).toEqual([]);
    expect(selectEngineSyncRunRetentionIds([{
      id: 'run-delete',
      expired: true,
      hasactiveschedule: false,
      hassnapshot: false,
      haspendingdelivery: false,
      hasbootstrapevidence: false,
      hasfailedbootstrap: false,
      hasactivebootstrapreview: false,
      hassuccessfulbootstrap: false,
    }])).toEqual(['run-delete']);
  });

  it.each(allAppDatabaseCases())(
    'uses an exclusive cutoff and protects ineligible work on $driver',
    async (testCase) => {
      const suffix = randomUUID();
      const entityId = `retention-boundary-entity-${suffix}`;
      const systemId = `retention-boundary-system-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      const retention = getAsyncEngineRetention(persistence);

      try {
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
            (?, ?, ?, ?, '{}', ?),
            (?, ?, ?, ?, '{}', ?),
            (?, ?, ?, ?, '{}', ?)
        `, [
          `boundary-trigger-${suffix}`,
          'contract-source',
          `boundary-event-${suffix}`,
          `boundary-source-${suffix}`,
          '2001-01-01T00:00:00.000Z',
          `before-trigger-${suffix}`,
          'contract-source',
          `before-event-${suffix}`,
          `before-source-${suffix}`,
          '2000-12-31T23:59:59.999Z',
          `pending-trigger-${suffix}`,
          'contract-source',
          `pending-event-${suffix}`,
          `pending-source-${suffix}`,
          '2000-12-31T00:00:00.000Z',
          `processing-trigger-${suffix}`,
          'contract-source',
          `processing-event-${suffix}`,
          `processing-source-${suffix}`,
          '2000-12-30T00:00:00.000Z',
          `active-trigger-${suffix}`,
          'contract-source',
          `active-event-${suffix}`,
          `active-source-${suffix}`,
          '2000-12-29T00:00:00.000Z',
        ]);
        await persistence.execute(`
          INSERT INTO actions (
            id, transaction_id, action_index, target_system,
            transformed_payload, status
          ) VALUES
            (?, ?, 0, 'contract-target', '{}', 'PENDING'),
            (?, ?, 0, 'contract-target', '{}', 'PROCESSING')
        `, [
          `pending-action-${suffix}`,
          `pending-trigger-${suffix}`,
          `processing-action-${suffix}`,
          `processing-trigger-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO sync_schedules (
            process_name, source_system, event_type, recurrence, time_zone,
            next_due_at
          ) VALUES (?, ?, ?, ?, ?, ?)
        `, [
          `boundary-process-${suffix}`,
          'contract-source',
          'contract.boundary',
          '{"type":"hourly","minute":0}',
          'UTC',
          '2099-01-01T00:00:00.000Z',
        ]);
        await persistence.execute(`
          INSERT INTO sync_runs (
            id, process_name, scheduled_occurrence_at, trigger_id, completed_at
          ) VALUES
            (?, ?, ?, ?, ?),
            (?, ?, ?, ?, ?),
            (?, ?, ?, ?, NULL)
        `, [
          `pending-run-${suffix}`,
          `boundary-process-${suffix}`,
          '2000-12-31T00:00:00.000Z',
          `pending-trigger-${suffix}`,
          '2000-12-31T00:01:00.000Z',
          `processing-run-${suffix}`,
          `boundary-process-${suffix}`,
          '2000-12-30T00:00:00.000Z',
          `processing-trigger-${suffix}`,
          '2000-12-30T00:01:00.000Z',
          `active-run-${suffix}`,
          `boundary-process-${suffix}`,
          '2000-12-29T00:00:00.000Z',
          `active-trigger-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO polling_runs (
            id, system_id, entity_id, sync_run_id,
            started_at, completed_at, status
          ) VALUES
            (?, ?, ?, NULL, ?, ?, 'SUCCESS'),
            (?, ?, ?, NULL, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, NULL, ?, ?, 'SUCCESS')
        `, [
          `boundary-poll-${suffix}`,
          systemId,
          entityId,
          '2001-01-01T00:00:00.000Z',
          '2001-01-01T00:00:00.000Z',
          `before-poll-${suffix}`,
          systemId,
          entityId,
          '2000-12-31T23:59:59.999Z',
          '2000-12-31T23:59:59.999Z',
          `pending-poll-${suffix}`,
          systemId,
          entityId,
          `pending-run-${suffix}`,
          '2000-12-31T00:00:00.000Z',
          '2000-12-31T00:01:00.000Z',
          `processing-poll-${suffix}`,
          systemId,
          entityId,
          `processing-run-${suffix}`,
          '2000-12-30T00:00:00.000Z',
          '2000-12-30T00:01:00.000Z',
          `active-poll-${suffix}`,
          systemId,
          entityId,
          `active-run-${suffix}`,
          '2000-12-29T00:00:00.000Z',
          '2000-12-29T00:01:00.000Z',
          `latest-poll-${suffix}`,
          systemId,
          entityId,
          '2001-01-02T00:00:00.000Z',
          '2001-01-02T00:00:00.000Z',
        ]);

        const cleanup = await retention.cleanup({
          tarRetentionDays: 30,
          syncRetentionDays: 30,
          referenceTime: '2001-01-31T00:00:00.000Z',
        });
        expect(cleanup.tarRecordsDeleted).toBeGreaterThanOrEqual(1);
        expect(cleanup.syncRecordsDeleted).toBeGreaterThanOrEqual(1);

        await expect(persistence.execute<{ id: string }>(`
          SELECT id
          FROM triggers
          WHERE id IN (?, ?, ?, ?, ?)
          ORDER BY id
        `, [
          `boundary-trigger-${suffix}`,
          `before-trigger-${suffix}`,
          `pending-trigger-${suffix}`,
          `processing-trigger-${suffix}`,
          `active-trigger-${suffix}`,
        ])).resolves.toMatchObject({
          rows: [
            { id: `active-trigger-${suffix}` },
            { id: `boundary-trigger-${suffix}` },
            { id: `pending-trigger-${suffix}` },
            { id: `processing-trigger-${suffix}` },
          ],
        });
        await expect(persistence.execute<{ id: string }>(`
          SELECT id
          FROM polling_runs
          WHERE id IN (?, ?, ?, ?, ?, ?)
          ORDER BY id
        `, [
          `boundary-poll-${suffix}`,
          `before-poll-${suffix}`,
          `pending-poll-${suffix}`,
          `processing-poll-${suffix}`,
          `active-poll-${suffix}`,
          `latest-poll-${suffix}`,
        ])).resolves.toMatchObject({
          rows: [
            { id: `active-poll-${suffix}` },
            { id: `boundary-poll-${suffix}` },
            { id: `latest-poll-${suffix}` },
            { id: `pending-poll-${suffix}` },
            { id: `processing-poll-${suffix}` },
          ],
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'keeps current records while deleting expired TAR and Sync history on $driver',
    async (testCase) => {
      const suffix = randomUUID();
      const entityId = `retention-entity-${suffix}`;
      const systemId = `retention-system-${suffix}`;
      const migrationName = `retention-projections-${suffix}`;
      const persistence = await openTestAppPersistence(testCase, {
        entityPersistence: createAsyncEntityPersistenceContribution({
          migrations: [{
            name: migrationName,
            apply: (database) => database.execute(`
              CREATE TABLE desired_projections (
                entity_id VARCHAR(64) NOT NULL,
                internal_id VARCHAR(64) NOT NULL,
                target_system_id VARCHAR(64) NOT NULL,
                delivered_projection JSON,
                delivered_at TIMESTAMP,
                updated_at TIMESTAMP,
                polling_run_id VARCHAR(128),
                PRIMARY KEY (
                  entity_id,
                  internal_id,
                  target_system_id
                )
              )
            `),
          }],
        }),
      });
      const retention = getAsyncEngineRetention(persistence);

      try {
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
            (?, ?, ?, ?, ?, ?),
            (?, ?, ?, ?, ?, ?),
            (?, ?, ?, ?, ?, ?),
            (?, ?, ?, ?, ?, ?),
            (?, ?, ?, ?, ?, ?)
        `, [
          `expired-trigger-${suffix}`,
          'contract-source',
          'contract.expired',
          `expired-source-${suffix}`,
          '{}',
          '2000-01-01T00:00:00.000Z',
          `current-trigger-${suffix}`,
          'contract-source',
          'contract.current',
          `current-source-${suffix}`,
          '{}',
          '2099-01-01T00:00:00.000Z',
          `pending-trigger-${suffix}`,
          'contract-source',
          'contract.pending',
          `pending-source-${suffix}`,
          '{}',
          '2000-01-01T00:00:00.000Z',
          `active-trigger-${suffix}`,
          'contract-source',
          'contract.active',
          `active-source-${suffix}`,
          '{}',
          '2000-01-01T00:00:00.000Z',
          `failed-bootstrap-trigger-${suffix}`,
          'contract-source',
          'contract.failed-bootstrap',
          `failed-bootstrap-source-${suffix}`,
          '{}',
          '2000-01-01T00:00:00.000Z',
        ]);
        await persistence.execute(`
          INSERT INTO actions (
            id, transaction_id, action_index, target_system,
            transformed_payload, status
          ) VALUES (?, ?, 0, 'contract-target', '{}', 'PENDING')
        `, [
          `pending-action-${suffix}`,
          `pending-trigger-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO sync_schedules (
            process_name, source_system, event_type, recurrence, time_zone,
            next_due_at
          ) VALUES (?, ?, ?, ?, ?, ?)
        `, [
          `retention-process-${suffix}`,
          'contract-source',
          'contract.retention',
          '{"type":"hourly","minute":0}',
          'UTC',
          '2099-01-01T00:00:00.000Z',
        ]);
        await persistence.execute(`
          INSERT INTO sync_runs (
            id, process_name, scheduled_occurrence_at, trigger_id, completed_at
          ) VALUES
            (?, ?, ?, ?, NULL),
            (?, ?, ?, ?, ?)
        `, [
          `active-run-${suffix}`,
          `retention-process-${suffix}`,
          '2000-01-01T00:00:00.000Z',
          `active-trigger-${suffix}`,
          `failed-bootstrap-run-${suffix}`,
          `retention-process-${suffix}`,
          '2000-01-01T01:00:00.000Z',
          `failed-bootstrap-trigger-${suffix}`,
          '2000-01-01T01:30:00.000Z',
        ]);
        await persistence.execute(`
          UPDATE sync_schedules
          SET active_run_id = ?
          WHERE process_name = ?
        `, [
          `active-run-${suffix}`,
          `retention-process-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO polling_runs (
            id, system_id, entity_id, started_at, completed_at, status
          ) VALUES
            (?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, 'SUCCESS')
        `, [
          `expired-poll-${suffix}`,
          systemId,
          entityId,
          '2000-01-01T00:00:00.000Z',
          '2000-01-01T00:01:00.000Z',
          `current-poll-${suffix}`,
          systemId,
          entityId,
          '2099-01-01T00:00:00.000Z',
          '2099-01-01T00:01:00.000Z',
          `review-poll-${suffix}`,
          systemId,
          entityId,
          '2000-01-01T00:00:00.000Z',
          '2000-01-01T00:01:00.000Z',
          `desired-poll-${suffix}`,
          systemId,
          entityId,
          '2000-01-01T00:00:00.000Z',
          '2000-01-01T00:01:00.000Z',
          `failed-bootstrap-poll-${suffix}`,
          systemId,
          entityId,
          `2000-01-01T01:00:00.000Z`,
          '2000-01-01T01:01:00.000Z',
        ]);
        await persistence.execute(`
          UPDATE polling_runs
          SET sync_run_id = ?
          WHERE id = ?
        `, [
          `failed-bootstrap-run-${suffix}`,
          `failed-bootstrap-poll-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, status, error_message
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'FAILED', ?)
        `, [
          `failed-bootstrap-${suffix}`,
          `retention-process-${suffix}`,
          systemId,
          systemId,
          entityId,
          `failed-bootstrap-run-${suffix}`,
          `failed-bootstrap-poll-${suffix}`,
          'recoverable Bootstrap failure',
        ]);
        const protectedBootstrapStatuses = [
          'AWAITING_START',
          'BOOTSTRAPPING',
          'AWAITING_REVIEW',
          'AWAITING_ACTIVATION',
          'SUCCESS',
        ] as const;
        const protectedTriggerIds = [
          `failed-bootstrap-trigger-${suffix}`,
        ];
        const protectedPollingIds = [
          `failed-bootstrap-poll-${suffix}`,
        ];
        for (const [index, status] of protectedBootstrapStatuses.entries()) {
          const occurrenceAt =
            `2000-01-02T0${index + 1}:00:00.000Z`;
          const triggerId =
            `${status.toLowerCase()}-trigger-${suffix}`;
          const runId = `${status.toLowerCase()}-run-${suffix}`;
          const pollingRunId =
            `${status.toLowerCase()}-poll-${suffix}`;
          protectedTriggerIds.push(triggerId);
          await persistence.execute(`
            INSERT INTO triggers (
              id, source_system, event_type, source_id, raw_payload, created_at
            ) VALUES (?, ?, ?, ?, '{}', ?)
          `, [
            triggerId,
            'contract-source',
            `contract.${status.toLowerCase()}`,
            `${status.toLowerCase()}-source-${suffix}`,
            '2000-01-02T00:00:00.000Z',
          ]);
          await persistence.execute(`
            INSERT INTO sync_runs (
              id, process_name, scheduled_occurrence_at, trigger_id,
              completed_at
            ) VALUES (?, ?, ?, ?, ?)
          `, [
            runId,
            `retention-process-${suffix}`,
            occurrenceAt,
            triggerId,
            '2000-01-02T01:30:00.000Z',
          ]);
          if (status !== 'AWAITING_START') {
            protectedPollingIds.push(pollingRunId);
            await persistence.execute(`
              INSERT INTO polling_runs (
                id, system_id, entity_id, sync_run_id, started_at,
                completed_at, status
              ) VALUES (?, ?, ?, ?, ?, ?, 'SUCCESS')
            `, [
              pollingRunId,
              systemId,
              entityId,
              runId,
              occurrenceAt,
              '2000-01-02T01:01:00.000Z',
            ]);
          }
          await persistence.execute(`
            INSERT INTO sync_bootstrap_runs (
              id, process_name, source_system_id, target_system_id, entity_id,
              sync_run_id, source_polling_run_id, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `, [
            `${status.toLowerCase()}-bootstrap-${suffix}`,
            `retention-process-${suffix}`,
            systemId,
            systemId,
            entityId,
            runId,
            status === 'AWAITING_START' ? null : pollingRunId,
            status,
          ]);
        }
        await persistence.execute(`
          INSERT INTO sync_logs (
            id, system_id, entity_id, external_id, identity_projection,
            transfer_projection, source_representation, sync_run_id,
            polling_run_id, reconciliation_state
          ) VALUES (?, ?, ?, ?, '{}', '{}', '{}', ?, ?, ?)
        `, [
          `review-log-${suffix}`,
          systemId,
          entityId,
          `review-record-${suffix}`,
          `review-run-${suffix}`,
          `review-poll-${suffix}`,
          'PENDING_MANUAL_REVIEW',
        ]);
        await persistence.execute(`
          INSERT INTO desired_projections (
            entity_id, internal_id, target_system_id, polling_run_id
          ) VALUES (?, ?, ?, ?)
        `, [
          entityId,
          `retention-internal-${suffix}`,
          systemId,
          `desired-poll-${suffix}`,
        ]);

        const cleanup = await retention.cleanup({
          tarRetentionDays: 30,
          syncRetentionDays: 30,
        });
        expect(cleanup.tarRecordsDeleted).toBeGreaterThanOrEqual(1);
        expect(cleanup.syncRecordsDeleted).toBeGreaterThanOrEqual(1);

        await expect(persistence.execute<{ id: string }>(`
          SELECT id
          FROM triggers
          WHERE id IN (?, ?, ?, ?, ?)
          ORDER BY id
        `, [
          `expired-trigger-${suffix}`,
          `current-trigger-${suffix}`,
          `pending-trigger-${suffix}`,
          `active-trigger-${suffix}`,
          `failed-bootstrap-trigger-${suffix}`,
        ])).resolves.toMatchObject({
          rows: [
            { id: `active-trigger-${suffix}` },
            { id: `current-trigger-${suffix}` },
            { id: `failed-bootstrap-trigger-${suffix}` },
            { id: `pending-trigger-${suffix}` },
          ],
        });
        await expect(persistence.execute<{ id: string }>(`
          SELECT id
          FROM polling_runs
          WHERE id IN (?, ?, ?, ?, ?)
          ORDER BY id
        `, [
          `expired-poll-${suffix}`,
          `current-poll-${suffix}`,
          `review-poll-${suffix}`,
          `desired-poll-${suffix}`,
          `failed-bootstrap-poll-${suffix}`,
        ])).resolves.toMatchObject({
          rows: [
            { id: `current-poll-${suffix}` },
            { id: `desired-poll-${suffix}` },
            { id: `failed-bootstrap-poll-${suffix}` },
            { id: `review-poll-${suffix}` },
          ],
        });
        const protectedTriggerPlaceholders =
          protectedTriggerIds.map(() => '?').join(', ');
        const retainedTriggers = await persistence.execute<{ id: string }>(`
          SELECT id
          FROM triggers
          WHERE id IN (${protectedTriggerPlaceholders})
        `, protectedTriggerIds);
        expect(retainedTriggers.rows.map(({ id }) => id).sort()).toEqual(
          [...protectedTriggerIds].sort(),
        );
        const protectedPollingPlaceholders =
          protectedPollingIds.map(() => '?').join(', ');
        const retainedSnapshots = await persistence.execute<{ id: string }>(`
          SELECT id
          FROM polling_runs
          WHERE id IN (${protectedPollingPlaceholders})
        `, protectedPollingIds);
        expect(retainedSnapshots.rows.map(({ id }) => id).sort()).toEqual(
          [...protectedPollingIds].sort(),
        );
      } finally {
        await persistence.execute(
          'DROP TABLE IF EXISTS desired_projections',
        );
        await persistence.execute(
          'DELETE FROM _entity_schema_version WHERE name = ?',
          [migrationName],
        );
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
        loadRunCandidates: async () => [
          eligibleSyncRunCandidate('sync-delete'),
        ],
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
            expired: true,
            hasActiveSchedule: false,
            hasSnapshot: false,
            hasPendingDelivery: false,
            hasBootstrapEvidence: false,
            hasFailedBootstrap: false,
            hasActiveBootstrapReview: false,
            hasSuccessfulBootstrap: false
          }])`),
        deleteRuns: async () => runInNewContext('Promise.resolve(3)'),
      }),
    },
  };
}

// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { AsyncEntityPersistenceDatabase } from '../../src/contracts/entity-persistence.js';
import type {
  AsyncAppPersistenceSession,
} from '../../src/persistence/app-persistence-contract.js';
import type {
  RemoteAppPersistenceExecutionHost,
} from '../../src/persistence/remote-app-persistence-execution-contract.js';
import {
  createAsyncEngineRetention,
} from '../../src/persistence/engine-retention.js';
import {
  getSelectedSyncStorageCapabilities,
} from '../../src/persistence/sync-storage-capabilities.js';
import {
  selectRemoteAppPersistenceExecution,
} from '../../src/persistence/remote-app-persistence-execution.js';
import {
  RemoteAppPersistence,
} from '../../src/persistence/remote-app-persistence.js';
import {
  mysqlSyncStorageSql,
} from '../../src/persistence/mysql-sync-storage-queries.js';
import {
  SyncStorageOperationError,
  runSyncStorageOperation,
  syncStorageMutationOutcome,
  syncStorageSnapshot,
} from '../../src/persistence/sync-storage-capabilities.js';

type MysqlFamilyDialect = 'mysql' | 'mariadb';

function createMysqlFamilyRetentionEffects(dialect: MysqlFamilyDialect) {
  const execute = vi.fn<
    AsyncEntityPersistenceDatabase['execute']
  >(async (sql) => {
    const statement = String(sql);
    if (statement.includes('information_schema.tables')) {
      return { rows: [{ table_exists: '1' }], affectedRows: 1 };
    }
    if (statement.includes('FROM triggers AS candidate')) {
      return {
        rows: [{
          id: 'tar-candidate',
          expired: '1',
          haspendingdelivery: '0',
          iscurrent: '0',
          isfailedrecoverable: '0',
          isactivereview: '0',
          isactivating: '0',
          issuccessful: '0',
        }],
        affectedRows: 1,
      };
    }
    if (statement.includes('FROM polling_runs AS candidate')) {
      return {
        rows: [{
          id: 'snapshot-candidate',
          expired: '1',
          isrunning: '0',
          hasnewersuccessfulsnapshot: '1',
          haspendingdelivery: '0',
          hasactiverun: '0',
          hasopenreview: '0',
          hasbootstrapevidence: '0',
          hasfailedbootstrap: '0',
          hasactivebootstrapreview: '0',
          hassuccessfulbootstrap: '0',
          hasopenbootstrapreview: '0',
          hasactiveschedule: '0',
          hasdesiredprojectionreference: '0',
        }],
        affectedRows: 1,
      };
    }
    if (statement.includes('FROM sync_runs AS candidate')) {
      return {
        rows: [{
          id: 'run-candidate',
          expired: '1',
          hasactiveschedule: '0',
          hassnapshot: '0',
          haspendingdelivery: '0',
          hasbootstrapevidence: '0',
          hasfailedbootstrap: '0',
          hasactivebootstrapreview: '0',
          hassuccessfulbootstrap: '0',
        }],
        affectedRows: 1,
      };
    }
    return { rows: [], affectedRows: 0 };
  });
  const database: AsyncEntityPersistenceDatabase = {
    dialect,
    execute,
    transaction: vi.fn(),
  };
  const host: RemoteAppPersistenceExecutionHost = {
    database,
    transaction: (operation) => operation(database),
  };
  return selectRemoteAppPersistenceExecution(dialect)
    .retentionEffects(host);
}

describe('Remote APP persistence statement adaptation', () => {
  it('normalizes semantic snapshots and mutation outcomes', () => {
    expect(syncStorageSnapshot({ processName: 'process-1' })).toEqual({
      kind: 'FOUND',
      value: { processName: 'process-1' },
    });
    expect(syncStorageSnapshot(undefined)).toEqual({ kind: 'MISSING' });
    expect(syncStorageMutationOutcome({
      operation: {
        dialect: 'sqlite',
        capability: 'syncOccurrence',
        name: 'claimRun',
      },
      affectedRows: 1,
      expectedRows: 1,
      success: 'CLAIMED',
    })).toEqual({ kind: 'CLAIMED', affectedRows: 1 });
    expect(syncStorageMutationOutcome({
      operation: {
        dialect: 'postgres',
        capability: 'schedule',
        name: 'updateRecurrence',
      },
      affectedRows: 0,
      expectedRows: 1,
    })).toEqual({ kind: 'NO_CHANGE', affectedRows: 0 });
    expect(() => syncStorageMutationOutcome({
      operation: {
        dialect: 'sqlite',
        capability: 'schedule',
        name: 'updateRecurrence',
      },
      affectedRows: 2,
      expectedRows: 1,
    })).toThrow(SyncStorageOperationError);
  });

  it('preserves unknown failures with semantic operation context', async () => {
    const failure = new Error('connection reset');

    await expect(runSyncStorageOperation({
      operation: {
        dialect: 'postgres',
        capability: 'bootstrap',
        name: 'loadRun',
      },
      execute: async () => {
        throw failure;
      },
    })).rejects.toMatchObject({
      name: 'SyncStorageOperationError',
      operation: 'bootstrap.loadRun',
      dialect: 'postgres',
      cause: failure,
    });
  });

  it.each([
    { dialect: 'postgres', code: '23505' },
    { dialect: 'mysql', code: 'ER_DUP_ENTRY' },
    { dialect: 'mariadb', code: 'ER_DUP_ENTRY' },
    { dialect: 'sqlite', code: 'SQLITE_CONSTRAINT_UNIQUE' },
  ] as const)(
    'normalizes known $dialect conflicts as expected outcomes',
    async ({ dialect, code }) => {
      await expect(runSyncStorageOperation({
        operation: {
          dialect,
          capability: 'identityDesiredState',
          name: 'persistMapping',
        },
        conflictOnKnownDuplicate: true,
        execute: async () => {
          throw { code };
        },
      })).resolves.toEqual({ kind: 'CONFLICT', affectedRows: 0 });
    },
  );

  it('renders every MySQL-specific Sync operation as native SQL', () => {
    const parameters = Array.from(
      { length: 20 },
      (_value, index) => `fixture-${index}`,
    );

    for (const operation of [
      'registerSyncScheduleStorage',
      'upsertSyncAction',
      'insertDesireObservationsOnConflict',
      'insertEntitiesOnConflict',
      'upsertReconciliationMapping',
      'insertPollingRunsOnConflict',
      'failIncompleteReconciliationRun',
      'insertSyncBootstrapReviewCasesOnConflict',
      'insertSyncBootstrapRunsOnConflict',
      'insertSyncLogsOnConflict',
      'insertSystemsOnConflict',
      'recordProcessedSyncTrigger',
      'upsertSyncProcessTrigger',
      'updateSyncRunsSetPhaseByIdAndLeaseOwner',
      'releaseSyncOccurrenceStorage',
      'selectPollingRuns',
      'selectActions',
      'selectResults',
      'selectActionDeliveryAttemptsByAttemptNumber',
    ]) {
      const sql = mysqlSyncStorageSql(operation, parameters);
      expect(sql, operation).not.toMatch(
        /\bON CONFLICT\b|\bexcluded\.|RETURNING\s+id\b|::(?:text|integer|bigint|timestamptz|timestamp|double precision)\b|jsonb_array_elements_text|\bINSERT OR IGNORE INTO\b|'system-'\s*\|\|\s*\?/u,
      );
    }
  });

  it('does not classify a suppressed MySQL Trigger insert as a duplicate', async () => {
    const database: AsyncEntityPersistenceDatabase = {
      dialect: 'mysql',
      execute: vi.fn(async () => ({ rows: [], affectedRows: 0 })),
      transaction: vi.fn(),
    };
    const host: RemoteAppPersistenceExecutionHost = {
      database,
      transaction: (operation) => operation(database),
    };
    const execution = selectRemoteAppPersistenceExecution('mysql');

    await expect(execution.logTrigger(
      host,
      'trigger-1',
      'source',
      'created',
      'source-1',
      {},
    )).rejects.toThrow('Trigger insert did not persist exactly one row');
  });

  it.each(['mysql', 'mariadb'] as const)(
    'uses normalized %s cleanup cutoff parameters',
    async (dialect) => {
    const execute = vi.fn<
      AsyncEntityPersistenceDatabase['execute']
    >(async (sql) => ({
      rows: String(sql).includes('information_schema.tables')
        ? [{ table_exists: 0 }]
        : [],
      affectedRows: 0,
    }));
    const database: AsyncEntityPersistenceDatabase = {
      dialect,
      execute,
      transaction: (operation) => operation(database),
    };
    const host: RemoteAppPersistenceExecutionHost = {
      database,
      transaction: (operation) => operation(database),
    };
    const execution = selectRemoteAppPersistenceExecution(dialect);

    await createAsyncEngineRetention({
      effects: execution.retentionEffects(host),
    }).cleanupSync({
      tarRetentionDays: 30,
      syncRetentionDays: 30,
      referenceTime: '2026-01-31T02:03:04.005Z',
    });

    const cleanupQueries = execute.mock.calls.filter(([sql]) =>
      String(sql).includes('AS expired')
    );
    expect(cleanupQueries).toHaveLength(2);
    for (const [sql, parameters] of cleanupQueries) {
      expect(String(sql)).toContain('CAST(? AS DATETIME(6))');
      expect(parameters).toEqual([
        '2026-01-01 02:03:04.005000',
        '2026-01-01 02:03:04.005000',
      ]);
    }
    },
  );

  it('uses exclusive PostgreSQL cleanup cutoff boundaries', async () => {
    const execute = vi.fn<
      AsyncEntityPersistenceDatabase['execute']
    >(async (sql) => ({
      rows: String(sql).includes('information_schema.tables')
        ? [{ table_exists: 0 }]
        : [],
      affectedRows: 0,
    }));
    const database: AsyncEntityPersistenceDatabase = {
      dialect: 'postgres',
      execute,
      transaction: (operation) => operation(database),
    };
    const host: RemoteAppPersistenceExecutionHost = {
      database,
      transaction: (operation) => operation(database),
    };
    const execution = selectRemoteAppPersistenceExecution('postgres');

    await createAsyncEngineRetention({
      effects: execution.retentionEffects(host),
    }).cleanup({
      tarRetentionDays: 30,
      syncRetentionDays: 30,
      referenceTime: '2026-01-31T02:03:04.005Z',
    });

    const candidateQueries = execute.mock.calls
      .map(([sql]) => String(sql))
      .filter((sql) => sql.includes('AS expired')
        || sql.includes('FROM triggers AS candidate'));
    expect(candidateQueries).toHaveLength(3);
    const tarQuery = candidateQueries.find((sql) =>
      sql.includes('FROM triggers AS candidate')
    );
    expect(tarQuery).toContain(
      'candidate.created_at < $1::timestamptz',
    );
    expect(tarQuery).not.toContain(
      'candidate.created_at <=',
    );
    for (const sql of candidateQueries.filter((query) =>
      !query.includes('FROM triggers AS candidate')
    )) {
      expect(sql).toContain(
        'candidate.completed_at <',
      );
      expect(sql).not.toContain(
        'candidate.completed_at <=',
      );
    }
  });

  it.each<MysqlFamilyDialect>(['mysql', 'mariadb'])(
    'normalizes complete %s TAR retention facts before Engine policy',
    async (dialect) => {
      const effects = createMysqlFamilyRetentionEffects(dialect);
      const selection = { cutoffAt: '2026-01-01T00:00:00.000Z' };

      const tarCandidates = await effects.tar.transaction(
        (transaction) => transaction.loadCandidates(selection),
      );

      expect(tarCandidates).toEqual([{
        id: 'tar-candidate',
        expired: true,
        hasPendingDelivery: false,
        syncHistory: {
          classification: 'HISTORICAL',
          protected: false,
        },
      }]);
    },
  );

  it.each<MysqlFamilyDialect>(['mysql', 'mariadb'])(
    'normalizes complete %s snapshot retention facts before Engine policy',
    async (dialect) => {
      const effects = createMysqlFamilyRetentionEffects(dialect);
      const selection = { cutoffAt: '2026-01-01T00:00:00.000Z' };
      const snapshotCandidates = await effects.sync.transaction(
        (transaction) => transaction.loadSnapshotCandidates(selection),
      );

      expect(snapshotCandidates).toEqual([{
        id: 'snapshot-candidate',
        expired: true,
        isRunning: false,
        hasNewerSuccessfulSnapshot: true,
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
      }]);
    },
  );

  it.each<MysqlFamilyDialect>(['mysql', 'mariadb'])(
    'normalizes complete %s Run retention facts before Engine policy',
    async (dialect) => {
      const effects = createMysqlFamilyRetentionEffects(dialect);
      const selection = { cutoffAt: '2026-01-01T00:00:00.000Z' };
      const runCandidates = await effects.sync.transaction(
        (transaction) => transaction.loadRunCandidates(selection),
      );

      expect(runCandidates).toEqual([{
        id: 'run-candidate',
        expired: true,
        hasActiveSchedule: false,
        hasSnapshot: false,
        hasPendingDelivery: false,
        hasBootstrapEvidence: false,
        hasFailedBootstrap: false,
        hasActiveBootstrapReview: false,
        hasSuccessfulBootstrap: false,
      }]);
    },
  );
});

describe.each([
  { dialect: 'postgres' },
  { dialect: 'mysql' },
  { dialect: 'mariadb' },
] as const)(
  '$dialect APP persistence operation execution',
  ({ dialect }) => {
    it('selects the private storage groups at remote adapter composition',
      async () => {
        const execute = vi.fn<
          AsyncEntityPersistenceDatabase['execute']
        >(async () => ({ rows: [], affectedRows: 0 }));
        const session: AsyncAppPersistenceSession = {
          dialect,
          execute,
          transaction: (operation) => operation({ execute }),
          health: async () => ({ dialect, healthy: true }),
          close: async () => undefined,
        };
        const persistence = new RemoteAppPersistence(
          session,
          undefined,
          {},
          selectRemoteAppPersistenceExecution(dialect),
        );

        try {
          const storage = getSelectedSyncStorageCapabilities(persistence);
          expect(storage).toHaveProperty('schedule');
          expect(storage).toHaveProperty('syncOccurrence');
          expect(storage).toHaveProperty('pollingReconciliation');
          expect(storage).toHaveProperty('bootstrap');
          expect(storage).toHaveProperty('identityDesiredState');
          expect(storage).toHaveProperty('syncTarMaterialization');
          expect(persistence.sync).not.toHaveProperty(
            'storageCapabilities',
          );
        } finally {
          await persistence.close();
        }
      });

    it('normalizes remote Sync snapshots and claims at the storage seam',
      async () => {
        const execute = vi.fn<
          AsyncEntityPersistenceDatabase['execute']
        >(async (sql) => {
          const statement = String(sql);
          if (statement.includes('FROM sync_schedules')) {
            return {
              rows: [{
                process_name: 'process-1',
                source_system: 'source-1',
                event_type: 'sync',
                bootstrap_policy: 'none',
                recurrence: '{"type":"hourly","minute":15}',
                time_zone: 'UTC',
                enabled: dialect === 'postgres' ? true : 1,
                next_due_at: dialect === 'postgres'
                  ? new Date('2030-01-01T02:00:00.000Z')
                  : '2030-01-01 02:00:00.000000',
                last_occurrence_at: null,
                active_run_id: null,
                bootstrap_was_enabled: dialect === 'postgres' ? true : 1,
                lease_owner: null,
                lease_expires_at: null,
                revision: dialect === 'postgres' ? 7 : '7',
              }],
              affectedRows: 1,
            };
          }
          if (statement.includes('FROM desired_projections')) {
            return {
              rows: [{
                delivered_projection: '{"id":"record-1"}',
                delivered_at: '2030-01-01 02:03:04.000000',
              }],
              affectedRows: 1,
            };
          }
          if (
            statement.includes('FROM triggers')
            && statement.includes('SELECT')
          ) {
            return {
              rows: [{
                id: 'trigger-1',
                status: 'processed',
                raw_payload: '{"record":1}',
              }],
              affectedRows: 1,
            };
          }
          return { rows: [], affectedRows: 1 };
        });
        const session: AsyncAppPersistenceSession = {
          dialect,
          execute,
          transaction: (operation) => operation({ execute }),
          health: async () => ({ dialect, healthy: true }),
          close: async () => undefined,
        };
        const persistence = new RemoteAppPersistence(
          session,
          undefined,
          {},
          selectRemoteAppPersistenceExecution(dialect),
        );

        try {
          const storage = getSelectedSyncStorageCapabilities(persistence);
          await expect(storage.schedule.load({
            processName: 'process-1',
          })).resolves.toEqual({
            kind: 'FOUND',
            value: {
              processName: 'process-1',
              sourceSystem: 'source-1',
              eventType: 'sync',
              bootstrapPolicy: 'none',
              recurrence: { type: 'hourly', minute: 15 },
              timeZone: 'UTC',
              enabled: true,
              nextDueAt: '2030-01-01T02:00:00.000Z',
              lastOccurrenceAt: null,
              activeRunId: null,
              bootstrapWasEnabled: true,
              leaseOwner: null,
              leaseExpiresAt: null,
              revision: 7,
            },
          });
          await expect(storage.syncOccurrence.claimPhase({
            syncRunId: 'run-1',
            leaseOwner: 'worker-1',
            leaseFenceAt: null,
            phase: 'POLLING',
          })).resolves.toEqual({
            kind: 'CLAIMED',
            affectedRows: 1,
          });
          const claimSql = String(execute.mock.calls.find(([sql]) =>
            String(sql).includes('UPDATE sync_runs')
          )?.[0]);
          expect(claimSql.includes('::timestamptz')).toBe(
            dialect === 'postgres',
          );
          await expect(storage.syncOccurrence.release({
            syncRunId: 'run-1',
            leaseOwner: 'worker-1',
            now: '2030-01-01T02:00:00.000Z',
            errorMessage: 'SOURCE_UNAVAILABLE',
          })).resolves.toEqual({
            kind: 'APPLIED',
            affectedRows: 1,
          });
          const releaseSql = String(execute.mock.calls.find(([sql]) =>
            String(sql).includes("SET phase = 'PENDING_POLL'")
          )?.[0]);
          expect(releaseSql.match(/::timestamptz/gu)?.length ?? 0).toBe(
            dialect === 'postgres' ? 2 : 0,
          );
          await expect(storage.schedule.register({
            processName: 'process-1',
            sourceSystem: 'source-1',
            eventType: 'sync',
            bootstrapPolicy: 'none',
            recurrence: { type: 'hourly', minute: 15 },
            timeZone: 'UTC',
            enabled: true,
            nextDueAt: '2030-01-01T02:00:00.000Z',
          })).resolves.toEqual({
            kind: 'APPLIED',
            affectedRows: 1,
          });
          const registerSql = String(execute.mock.calls.find(([sql]) =>
            String(sql).includes('INSERT')
            && String(sql).includes('INTO sync_schedules')
          )?.[0]);
          expect(registerSql).not.toContain('INSERT IGNORE');
          expect(registerSql.includes('ON DUPLICATE KEY UPDATE')).toBe(
            dialect !== 'postgres',
          );
          await expect(storage.identityDesiredState.load({
            entityId: 'entity-1',
            internalId: 'internal-1',
            sourceSystemId: 'source-1',
            sourceExternalId: 'source-record-1',
            targetSystemId: 'target-1',
          })).resolves.toEqual({
            kind: 'FOUND',
            value: {
              entityId: 'entity-1',
              internalId: 'internal-1',
              targetSystemId: 'target-1',
              deliveredProjection: { id: 'record-1' },
              deliveredAt: '2030-01-01T02:03:04.000Z',
            },
          });
          const desiredRead = execute.mock.calls.find(([sql]) =>
            String(sql).includes('FROM desired_projections')
          );
          expect(desiredRead?.[1]).toEqual([
            'entity-1',
            'internal-1',
            'source-1',
            'source-record-1',
            'target-1',
          ]);
          const triggerReadCount = execute.mock.calls.filter(([sql]) =>
            String(sql).includes('FROM triggers')
          ).length;
          await expect(storage.syncTarMaterialization.load({
            transactionId: 'trigger-1',
          })).resolves.toEqual({
            kind: 'FOUND',
            value: {
              transactionId: 'trigger-1',
              status: 'processed',
              rawPayload: { record: 1 },
            },
          });
          expect(execute.mock.calls.filter(([sql]) =>
            String(sql).includes('FROM triggers')
          )).toHaveLength(triggerReadCount + 1);
        } finally {
          await persistence.close();
        }
      });

    it('treats matched idempotent Schedule effects as no change',
      async () => {
        const execute = vi.fn<
          AsyncEntityPersistenceDatabase['execute']
        >(async () => ({ rows: [], affectedRows: 0 }));
        const session: AsyncAppPersistenceSession = {
          dialect,
          execute,
          transaction: (operation) => operation({ execute }),
          health: async () => ({ dialect, healthy: true }),
          close: async () => undefined,
        };
        const persistence = new RemoteAppPersistence(
          session,
          undefined,
          {},
          selectRemoteAppPersistenceExecution(dialect),
        );
        try {
          const schedule =
            getSelectedSyncStorageCapabilities(persistence).schedule;
          await expect(schedule.register({
            processName: 'process-1',
            sourceSystem: 'source-1',
            eventType: 'sync',
            bootstrapPolicy: 'none',
            recurrence: { type: 'hourly', minute: 15 },
            timeZone: 'UTC',
            enabled: true,
            nextDueAt: '2030-01-01T02:00:00.000Z',
          })).resolves.toEqual({ kind: 'NO_CHANGE', affectedRows: 0 });
          await expect(schedule.applyBootstrapGate({
            processName: 'process-1',
            required: false,
          })).resolves.toEqual({ kind: 'NO_CHANGE', affectedRows: 0 });
          await expect(schedule.applyIntent({
            processName: 'process-1',
            bootstrapWasEnabled: null,
            enabled: true,
            revisionIncrement: 0,
          })).resolves.toEqual({ kind: 'NO_CHANGE', affectedRows: 0 });
        } finally {
          await persistence.close();
        }
      });

    it('loads normalized TAR facts and orders concrete delete effects',
      async () => {
        const execute = vi.fn<
          AsyncEntityPersistenceDatabase['execute']
        >(async (sql) => {
          const statement = String(sql);
          if (statement.includes('FROM triggers AS candidate')) {
            return {
              rows: [{
                id: 'tar-delete',
                expired: 1,
                haspendingdelivery: 0,
                iscurrent: 0,
                isfailedrecoverable: 0,
                isactivereview: 0,
                isactivating: 0,
                issuccessful: 0,
              }, {
                id: 'tar-protected',
                expired: 1,
                haspendingdelivery: 0,
                iscurrent: 1,
                isfailedrecoverable: 0,
                isactivereview: 0,
                isactivating: 0,
                issuccessful: 0,
              }],
              affectedRows: 2,
            };
          }
          return {
            rows: [],
            affectedRows: statement.includes('DELETE FROM triggers') ? 1 : 7,
          };
        });
        const execution = selectRemoteAppPersistenceExecution(dialect);
        const database = {
          dialect,
          execute,
          transaction: vi.fn(),
        } satisfies AsyncEntityPersistenceDatabase;
        const host: RemoteAppPersistenceExecutionHost = {
          database,
          transaction: (operation) => operation(database),
        };

        await expect(createAsyncEngineRetention({
          effects: execution.retentionEffects(host),
        }).cleanupTar({
          tarRetentionDays: 30,
          syncRetentionDays: 30,
          referenceTime: '2026-01-31T02:03:04.005Z',
        })).resolves.toBe(1);

        const candidateQuery = execute.mock.calls.find(([sql]) =>
          String(sql).includes('FROM triggers AS candidate')
        );
        expect(candidateQuery?.[1]).toEqual(
          dialect === 'postgres'
            ? ['2026-01-01T02:03:04.005Z']
            : [
                '2026-01-01 02:03:04.005000',
                '2026-01-01 02:03:04.005000',
              ],
        );
        const deleteCalls = execute.mock.calls
          .map(([sql, parameters]) => ({
            sql: String(sql),
            parameters,
          }))
          .filter(({ sql }) => sql.includes('DELETE FROM'));
        expect(deleteCalls.map(({ sql }) => {
          if (sql.includes('DELETE FROM results')) return 'results';
          if (sql.includes('DELETE FROM action_delivery_attempts')) {
            return 'delivery-attempts';
          }
          if (sql.includes('DELETE FROM actions')) return 'actions';
          if (sql.includes('DELETE FROM sync_runs')) return 'sync-runs';
          return 'triggers';
        })).toEqual([
          'results',
          'delivery-attempts',
          'actions',
          'sync-runs',
          'triggers',
        ]);
        expect(deleteCalls.map(({ parameters }) => parameters)).toEqual([
          ['tar-delete'],
          ['tar-delete'],
          ['tar-delete'],
          ['tar-delete'],
          ['tar-delete'],
        ]);
      });

    it('loads normalized Sync facts and orders semantic delete effects',
      async () => {
        const execute = vi.fn<
          AsyncEntityPersistenceDatabase['execute']
        >(async (sql) => {
          const statement = String(sql);
          if (statement.includes('information_schema.tables')) {
            return { rows: [{ table_exists: 1 }], affectedRows: 1 };
          }
          if (statement.includes('FROM polling_runs AS candidate')) {
            return {
              rows: [{
                id: 'snapshot-delete',
                expired: 1,
                isrunning: 0,
                hasnewersuccessfulsnapshot: 1,
                haspendingdelivery: 0,
                hasactiverun: 0,
                hasopenreview: 0,
                hasbootstrapevidence: 0,
                hasfailedbootstrap: 0,
                hasactivebootstrapreview: 0,
                hassuccessfulbootstrap: 0,
                hasopenbootstrapreview: 0,
                hasactiveschedule: 0,
                hasdesiredprojectionreference: 0,
              }, {
                id: 'snapshot-protected',
                expired: 1,
                isrunning: 0,
                hasnewersuccessfulsnapshot: 1,
                haspendingdelivery: 0,
                hasactiverun: 0,
                hasopenreview: 1,
                hasbootstrapevidence: 0,
                hasfailedbootstrap: 0,
                hasactivebootstrapreview: 0,
                hassuccessfulbootstrap: 0,
                hasopenbootstrapreview: 0,
                hasactiveschedule: 0,
                hasdesiredprojectionreference: 0,
              }],
              affectedRows: 2,
            };
          }
          if (statement.includes('FROM sync_runs AS candidate')) {
            return {
              rows: [{
                id: 'run-delete',
                expired: 1,
                hasactiveschedule: 0,
                hassnapshot: 0,
                haspendingdelivery: 0,
                hasbootstrapevidence: 0,
                hasfailedbootstrap: 0,
                hasactivebootstrapreview: 0,
                hassuccessfulbootstrap: 0,
              }, {
                id: 'run-protected',
                expired: 1,
                hasactiveschedule: 1,
                hassnapshot: 0,
                haspendingdelivery: 0,
                hasbootstrapevidence: 0,
                hasfailedbootstrap: 0,
                hasactivebootstrapreview: 0,
                hassuccessfulbootstrap: 0,
              }],
              affectedRows: 2,
            };
          }
          return {
            rows: [],
            affectedRows: statement.includes('DELETE FROM sync_logs')
              ? 2
              : statement.includes('DELETE FROM polling_runs') ||
                  statement.includes('DELETE FROM sync_runs')
                ? 1
                : 0,
          };
        });
        const execution = selectRemoteAppPersistenceExecution(dialect);
        const database = {
          dialect,
          execute,
          transaction: vi.fn(),
        } satisfies AsyncEntityPersistenceDatabase;
        const host: RemoteAppPersistenceExecutionHost = {
          database,
          transaction: (operation) => operation(database),
        };

        await expect(createAsyncEngineRetention({
          effects: execution.retentionEffects(host),
        }).cleanupSync({
          tarRetentionDays: 30,
          syncRetentionDays: 30,
          referenceTime: '2026-01-31T00:00:00.000Z',
        })).resolves.toBe(4);

        const deleteCalls = execute.mock.calls
          .map(([sql, parameters]) => ({
            sql: String(sql),
            parameters,
          }))
          .filter(({ sql }) => sql.includes('DELETE FROM'));
        expect(deleteCalls.map(({ sql }) => {
          if (sql.includes('DELETE FROM sync_logs')) return 'logs';
          if (sql.includes('DELETE FROM polling_runs')) return 'snapshots';
          return 'runs';
        })).toEqual(['logs', 'snapshots', 'runs']);
        expect(deleteCalls.map(({ parameters }) => parameters)).toEqual([
          ['snapshot-delete'],
          ['snapshot-delete'],
          ['run-delete'],
        ]);
      });

    it('executes Sync lifecycle effects through typed storage capabilities',
      async () => {
        const execute = vi.fn<
          AsyncEntityPersistenceDatabase['execute']
        >(async () => ({
          rows: [],
          affectedRows: 0,
        }));
        const execution = selectRemoteAppPersistenceExecution(dialect);
        const database = {
          dialect,
          execute,
          transaction: vi.fn(),
        } satisfies AsyncEntityPersistenceDatabase;
        const host: RemoteAppPersistenceExecutionHost = {
          database,
          transaction: (operation) => operation(database),
        };

        const storage = execution.syncStorage(host);
        await storage.schedule.load({ processName: 'effects-process' });
        await storage.schedule.updateRecurrence({
          processName: 'effects-process',
          recurrence: { type: 'hourly', minute: 30 },
          timeZone: 'UTC',
          nextDueAt: '2030-01-01',
          expectedRevision: 0,
        });

        expect(execute).toHaveBeenCalledTimes(2);
        expect(execution).not.toHaveProperty('syncStatements');
      });

    it('returns the persisted Action identifier', async () => {
      const execute = vi.fn<
        AsyncEntityPersistenceDatabase['execute']
      >(async (sql) => ({
        rows: String(sql).includes('SELECT id')
          || String(sql).includes('RETURNING id')
          ? [{ id: 'persisted-action-id' }]
          : [],
        affectedRows: 1,
      }));
      const execution = selectRemoteAppPersistenceExecution(dialect);
      const database = { execute };

      await expect(execution.logAction(
        database,
        {
          transactionId: 'trigger-1',
          actionIndex: 2,
          targetSystem: 'destination',
          transformedPayload: { record: 7 },
          operation: 'fixture.operation',
          targetId: 'record-7',
          mappingIntent: { entityId: 'entity-fixture' },
          dependencyActionIndexes: [0, 1],
        },
      )).resolves.toBe('persisted-action-id');

      expect(execution.dialect).toBe(dialect);
    });
  },
);

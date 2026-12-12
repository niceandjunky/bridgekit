// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { AsyncEntityPersistenceDatabase } from '../../src/contracts/entity-persistence.js';
import type {
  RemoteAppPersistenceExecutionHost,
} from '../../src/persistence/remote-app-persistence-execution-contract.js';
import {
  selectRemoteAppPersistenceExecution,
} from '../../src/persistence/remote-app-persistence-execution.js';
import {
  resolveMysqlRemoteSyncStatement,
} from '../../src/persistence/mysql-sync-persistence-statements.js';
import {
  remoteSyncStatements,
} from '../../src/persistence/remote-sync-persistence-statements.js';

describe('MySQL APP persistence statement adaptation', () => {
  it('resolves every Sync operation to native MySQL SQL', () => {
    const parameters = Array.from(
      { length: 20 },
      (_value, index) => `fixture-${index}`,
    );

    for (const operation of Object.values(remoteSyncStatements)) {
      const sql = resolveMysqlRemoteSyncStatement(operation, parameters);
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

    await execution.deleteExpiredSyncRecords(host, {
      cutoffAt: '2026-01-01T02:03:04.005Z',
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
});

describe.each([
  { dialect: 'postgres' },
  { dialect: 'mysql' },
  { dialect: 'mariadb' },
] as const)(
  '$dialect APP persistence operation execution',
  ({ dialect }) => {
    it('executes Sync lifecycle effects through the semantic operation seam',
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

        await execution.syncStatements.read(
          host,
          remoteSyncStatements.selectSyncSchedule,
          ['effects-process'],
        );
        await execution.syncStatements.write(
          host,
          remoteSyncStatements.updateSyncSchedulesSetRecurrenceByProcessName,
          ['{"type":"hourly","minute":30}', 'UTC', '2030-01-01', 'process'],
        );

        expect(execute).toHaveBeenCalledTimes(2);
        expect(execution.syncStatements).not.toHaveProperty('execute');
        expect(execution.syncLifecycle.createEffects).toBeTypeOf('function');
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

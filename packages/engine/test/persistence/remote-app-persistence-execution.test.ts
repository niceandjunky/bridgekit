// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { AsyncEntityPersistenceDatabase } from '../../src/contracts/entity-persistence.js';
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
});

describe.each([
  { dialect: 'postgres' },
  { dialect: 'mysql' },
  { dialect: 'mariadb' },
] as const)(
  '$dialect APP persistence operation execution',
  ({ dialect }) => {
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

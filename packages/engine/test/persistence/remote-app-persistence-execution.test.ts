// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { AsyncEntityPersistenceDatabase } from '../../src/contracts/entity-persistence.js';
import {
  selectRemoteAppPersistenceExecution,
} from '../../src/persistence/remote-app-persistence-execution.js';

describe.each([
  {
    dialect: 'postgres',
    expectedSql: 'ON CONFLICT(transaction_id, action_index) DO UPDATE SET',
    unexpectedSql: 'ON DUPLICATE KEY UPDATE',
    expectedPlaceholder: '$1',
  },
  {
    dialect: 'mysql',
    expectedSql: 'ON DUPLICATE KEY UPDATE',
    unexpectedSql: 'ON CONFLICT(transaction_id, action_index)',
    expectedPlaceholder: '?',
  },
  {
    dialect: 'mariadb',
    expectedSql: 'ON DUPLICATE KEY UPDATE',
    unexpectedSql: 'ON CONFLICT(transaction_id, action_index)',
    expectedPlaceholder: '?',
  },
] as const)(
  '$dialect APP persistence operation execution',
  ({ dialect, expectedSql, unexpectedSql, expectedPlaceholder }) => {
    it('owns native logAction execution for its Database Dialect', async () => {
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

      await expect(execution.logAction(
        { execute },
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
      const statements = execute.mock.calls.map(([sql]) => String(sql));
      expect(statements.some((sql) => sql.includes(expectedSql))).toBe(true);
      expect(statements.some((sql) =>
        sql.includes(unexpectedSql),
      )).toBe(false);
      expect(statements.join('\n')).toContain(expectedPlaceholder);
    });
  },
);

// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { AsyncEntityPersistenceDatabase } from '../../src/contracts/entity-persistence.js';
import {
  selectRemoteAppPersistenceExecution,
} from '../../src/persistence/remote-app-persistence-execution.js';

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

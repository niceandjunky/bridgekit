// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  initializeDatabase,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import {
  createEntityPersistenceContribution,
} from '../../src/contracts/entity-persistence.js';
import type {
  SyncPersistenceContributionContext,
} from '../../src/contracts/sync-persistence.js';

interface ContextRepository {
  load(database: unknown, id: string): string;
}

describe('Sync persistence contribution context', () => {
  it('exposes semantic sync and database-bound entity repositories only', () => {
    const entityPersistence = createEntityPersistenceContribution({
      repositories: [{
        name: 'RecordRepository',
        entity: 'Record',
        repository: {
          load(database: unknown, id: string) {
            expect(database).toBeInstanceOf(Object);
            return `bound:${id}`;
          },
        } satisfies ContextRepository,
      }],
    });
    let received: SyncPersistenceContributionContext | undefined;
    const database: DatabaseConnection = initializeDatabase(
      ':memory:',
      undefined,
      entityPersistence,
      (context) => {
        received = context;
        return {};
      },
    );
    try {
      expect(received).toBeDefined();
      expect(Object.keys(received!)).toEqual(['sync', 'entities']);
      expect(received!.sync).toBe(database.sync);
      expect(received!.sync).not.toHaveProperty('database');
      expect(received!.sync).not.toHaveProperty('persistence');
      expect(received).not.toHaveProperty('database');
      expect(received).not.toHaveProperty('prepare');
      expect(received).not.toHaveProperty('exec');
      expect(received).not.toHaveProperty('transaction');
      expect(Object.keys(received!.entities)).toEqual([]);
      expect(received!.entities).not.toHaveProperty('database');
      expect(received!.entities).not.toHaveProperty('prepare');

      const repository =
        received!.entities.getRepository<ContextRepository>(
          'RecordRepository',
        );
      expect(repository.load('record-id')).toBe('bound:record-id');
      expect(Object.getOwnPropertyNames(repository)).toEqual(['load']);
    } finally {
      database.close();
    }
  });
});

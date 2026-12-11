// SPDX-License-Identifier: Apache-2.0
/**
 * TAR Logger Tests
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'crypto';
import { TARLogger, TriggerLogError } from '../../src/webhooks/tar-logger.js';
import {
  initializeDatabase,
  type AsyncAppPersistence,
  type DatabaseConnection,
} from '../../src/persistence/database.js';

type SqliteRow = Record<string, string | number | null>;

describe('TARLogger', () => {
  let logger: TARLogger;
  let db: DatabaseConnection;

  beforeEach(() => {
    db = initializeDatabase(':memory:');
    logger = new TARLogger();
  });

  afterEach(() => {
    db.close();
  });

  function logTrigger(transactionId: string): void {
    logger.logTrigger(
      db,
      transactionId,
      'source',
      'created',
      transactionId,
      {},
    );
  }

  describe('logTrigger()', () => {
    it('waits for asynchronous Trigger persistence to complete', async () => {
      let releasePersistence: (() => void) | undefined;
      let markPersistenceEntered: (() => void) | undefined;
      const persistenceEntered = new Promise<void>((resolve) => {
        markPersistenceEntered = resolve;
      });
      const persistenceBlocked = new Promise<void>((resolve) => {
        releasePersistence = resolve;
      });
      let persisted = false;
      const persistence = {
        tar: {
          async logTrigger() {
            markPersistenceEntered?.();
            await persistenceBlocked;
            persisted = true;
          },
        },
      } as unknown as AsyncAppPersistence;

      const operation = logger.logTrigger(
        persistence,
        randomUUID(),
        'source',
        'new-record',
        'rec-123',
        {},
      );

      expect(operation).toBeInstanceOf(Promise);
      await persistenceEntered;
      expect(persisted).toBe(false);
      releasePersistence?.();
      await operation;
      expect(persisted).toBe(true);
    });

    it('inserts trigger record', () => {
      const transactionId = randomUUID();
      const payload = {
        specversion: '1.0',
        type: 'com.test.event',
        source: 'https://example.com',
        id: randomUUID(),
      };

      logger.logTrigger(db, transactionId, 'source', 'new-record', 'rec-123', payload);

      const row = db.prepare('SELECT * FROM triggers WHERE id = ?').get<SqliteRow>(transactionId)!;
      expect(row).toBeDefined();
      expect(row.source_system).toBe('source');
      expect(row.event_type).toBe('new-record');
      expect(row.source_id).toBe('rec-123');
      expect(row.status).toBe('pending');
      expect(row.idempotency_key).toBe(`${transactionId}#trigger`);
    });

    it('stores raw payload as JSON', () => {
      const transactionId = randomUUID();
      const payload = { data: 'test' };

      logger.logTrigger(db, transactionId, 'source', 'event', 'id', payload);

      const row = db.prepare('SELECT * FROM triggers WHERE id = ?').get<SqliteRow>(transactionId)!;
      expect(JSON.parse(String(row.raw_payload))).toEqual(payload);
    });

    it('throws TriggerLogError on database error', () => {
      const closedDb = initializeDatabase(':memory:');
      closedDb.close();

      expect(() =>
        logger.logTrigger(
          closedDb,
          randomUUID(),
          'source',
          'event',
          'id',
          {},
        ),
      ).toThrow(TriggerLogError);
    });
  });

  describe('logAction()', () => {
    it('inserts action record and returns action ID', () => {
      const transactionId = randomUUID();
      const payload = { action: 'transform' };
      logTrigger(transactionId);

      const actionId = logger.logAction(db, transactionId, 0, 'destination-vendor', payload);

      expect(actionId).toBeDefined();
      const row = db.prepare('SELECT * FROM actions WHERE id = ?').get<SqliteRow>(actionId)!;
      expect(row).toBeDefined();
      expect(row.transaction_id).toBe(transactionId);
      expect(row.action_index).toBe(0);
      expect(row.target_system).toBe('destination-vendor');
      expect(row.status).toBe('PENDING');
      expect(row.idempotency_key).toBe(`${transactionId}#0#action`);
    });

    it('stores transformed payload as JSON', () => {
      const transactionId = randomUUID();
      const payload = { key: 'value' };
      logTrigger(transactionId);

      const actionId = logger.logAction(db, transactionId, 0, 'target', payload);

      const row = db.prepare('SELECT * FROM actions WHERE id = ?').get<SqliteRow>(actionId)!;
      expect(JSON.parse(String(row.transformed_payload))).toEqual(payload);
    });

    it('returns the existing action ID when re-logged for the same index', () => {
      const transactionId = randomUUID();
      logTrigger(transactionId);

      const first = logger.logAction(db, transactionId, 1, 'destination-vendor', { a: 1 });
      const second = logger.logAction(db, transactionId, 1, 'destination-vendor', { a: 1 });

      expect(second).toBe(first);
      const count = db.prepare('SELECT COUNT(*) AS n FROM actions WHERE transaction_id = ?').get<SqliteRow>(transactionId)!;
      expect(count.n).toBe(1);
    });

    it('throws TriggerLogError on database error', () => {
      const closedDb = initializeDatabase(':memory:');
      closedDb.close();

      expect(() =>
        logger.logAction(closedDb, randomUUID(), 0, 'target', {})
      ).toThrow(TriggerLogError);
    });
  });

  describe('updateActionStatus()', () => {
    it('updates only the Action with the matching index', () => {
      const transactionId = randomUUID();
      logTrigger(transactionId);
      logger.logAction(db, transactionId, 0, 'a', {});
      logger.logAction(db, transactionId, 1, 'b', {});

      logger.updateActionStatus(db, transactionId, 1, 'FAILED');

      const rows = db
        .prepare('SELECT action_index, status FROM actions WHERE transaction_id = ? ORDER BY action_index')
        .all(transactionId);
      expect(rows).toEqual([
        { action_index: 0, status: 'PENDING' },
        { action_index: 1, status: 'FAILED' },
      ]);
    });
  });

  describe('claimTrigger()', () => {
    it('lets only one caller claim a pending trigger', () => {
      const transactionId = randomUUID();
      logger.logTrigger(db, transactionId, 'source', 'new-record-joins', 'src', {});

      expect(logger.claimTrigger(db, transactionId)).toBe(true);
      expect(logger.claimTrigger(db, transactionId)).toBe(false);
      const row = db.prepare('SELECT status FROM triggers WHERE id = ?').get<SqliteRow>(transactionId)!;
      expect(row.status).toBe('processing');
    });

    it('reclaims a processing claim that started before the stale cutoff', () => {
      const transactionId = randomUUID();
      logger.logTrigger(db, transactionId, 'source', 'new-record-joins', 'src', {});
      logger.claimTrigger(db, transactionId);
      db.prepare("UPDATE triggers SET processing_started_at = '2000-01-01 00:00:00' WHERE id = ?")
        .run(transactionId);

      expect(logger.claimTrigger(db, transactionId, '2001-01-01 00:00:00')).toBe(true);
    });

    it('does not reclaim a fresh processing claim', () => {
      const transactionId = randomUUID();
      logger.logTrigger(db, transactionId, 'source', 'new-record-joins', 'src', {});
      logger.claimTrigger(db, transactionId);

      expect(logger.claimTrigger(db, transactionId, '2000-01-01 00:00:00')).toBe(false);
    });
  });

  describe('logResult()', () => {
    it('inserts result record', () => {
      const transactionId = randomUUID();
      const responsePayload = { status: 'ok' };
      logTrigger(transactionId);
      logger.logAction(db, transactionId, 0, 'target', {});

      logger.logResult(db, transactionId, 0, 200, responsePayload, 'SUCCESS');

      const row = db.prepare('SELECT * FROM results WHERE transaction_id = ?').get<SqliteRow>(transactionId)!;
      expect(row).toBeDefined();
      expect(row.transaction_id).toBe(transactionId);
      expect(row.action_index).toBe(0);
      expect(row.http_status).toBe(200);
      expect(row.status).toBe('SUCCESS');
      expect(row.idempotency_key).toBe(`${transactionId}#0#result`);
    });

    it('stores response payload as JSON', () => {
      const transactionId = randomUUID();
      const responsePayload = { error: 'invalid' };
      logTrigger(transactionId);
      logger.logAction(db, transactionId, 0, 'target', {});

      logger.logResult(db, transactionId, 0, 400, responsePayload, 'FAILED');

      const row = db.prepare('SELECT * FROM results WHERE transaction_id = ?').get<SqliteRow>(transactionId)!;
      expect(JSON.parse(String(row.response_payload))).toEqual(responsePayload);
    });

    it('overwrites the current-state Result for the same action index', () => {
      const transactionId = randomUUID();
      logTrigger(transactionId);
      logger.logAction(db, transactionId, 0, 'target', {});

      logger.logResult(db, transactionId, 0, null, null, 'RETRY_PENDING', 'mapping failed');
      logger.logResult(db, transactionId, 0, 200, { externalId: 'LEARN-42' }, 'SUCCESS');

      const rows = db.prepare('SELECT * FROM results WHERE transaction_id = ?').all<SqliteRow>(transactionId);
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe('SUCCESS');
      expect(rows[0].http_status).toBe(200);
      expect(rows[0].message).toBeNull();
    });

    it('stores a null response payload as SQL NULL', () => {
      const transactionId = randomUUID();
      logTrigger(transactionId);
      logger.logAction(db, transactionId, 0, 'target', {});

      logger.logResult(db, transactionId, 0, null, null, 'FAILED', 'transform failed');

      const row = db.prepare('SELECT * FROM results WHERE transaction_id = ?').get<SqliteRow>(transactionId)!;
      expect(row.response_payload).toBeNull();
      expect(row.message).toBe('transform failed');
    });

    it('throws TriggerLogError on database error', () => {
      const closedDb = initializeDatabase(':memory:');
      closedDb.close();

      expect(() =>
        logger.logResult(closedDb, randomUUID(), 0, 200, {}, 'SUCCESS')
      ).toThrow(TriggerLogError);
    });
  });

  describe('updateTriggerStatus()', () => {
    it('updates trigger status', () => {
      const transactionId = randomUUID();
      logger.logTrigger(db, transactionId, 'source', 'event', 'id', {});

      logger.updateTriggerStatus(db, transactionId, 'processing');

      const row = db.prepare('SELECT status FROM triggers WHERE id = ?').get<SqliteRow>(transactionId)!;
      expect(row.status).toBe('processing');
    });

    it('throws TriggerLogError on database error', () => {
      const closedDb = initializeDatabase(':memory:');
      closedDb.close();

      expect(() =>
        logger.updateTriggerStatus(closedDb, randomUUID(), 'processing')
      ).toThrow(TriggerLogError);
    });
  });
});

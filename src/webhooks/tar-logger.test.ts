/**
 * TAR Logger Tests
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'crypto';
import Database from 'better-sqlite3';
import { TARLogger, TriggerLogError } from './tar-logger.js';

describe('TARLogger', () => {
  let logger: TARLogger;
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    
    // Create tables
    db.exec(`
      CREATE TABLE triggers (
        id TEXT PRIMARY KEY,
        source_system TEXT NOT NULL,
        event_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        raw_payload JSON NOT NULL,
        status TEXT DEFAULT 'pending',
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        processing_started_at TIMESTAMP
      )
    `);

    db.exec(`
      CREATE TABLE actions (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL,
        action_index INTEGER NOT NULL,
        target_system TEXT NOT NULL,
        transformed_payload JSON,
        status TEXT DEFAULT 'pending',
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(transaction_id, action_index)
      )
    `);

    db.exec(`
      CREATE TABLE results (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL,
        action_index INTEGER NOT NULL,
        http_status INTEGER,
        response_payload JSON,
        status TEXT,
        message TEXT,
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(transaction_id, action_index)
      )
    `);

    logger = new TARLogger();
  });

  afterEach(() => {
    db.close();
  });

  describe('logTrigger()', () => {
    it('inserts trigger record', () => {
      const transactionId = randomUUID();
      const payload = {
        specversion: '1.0',
        type: 'com.test.event',
        source: 'https://example.com',
        id: randomUUID(),
      };

      logger.logTrigger(db, transactionId, 'hr', 'new-employee', 'emp-123', payload);

      const row = db.prepare('SELECT * FROM triggers WHERE id = ?').get(transactionId);
      expect(row).toBeDefined();
      expect(row.source_system).toBe('hr');
      expect(row.event_type).toBe('new-employee');
      expect(row.source_id).toBe('emp-123');
      expect(row.status).toBe('pending');
      expect(row.idempotency_key).toBe(`${transactionId}#trigger`);
    });

    it('stores raw payload as JSON', () => {
      const transactionId = randomUUID();
      const payload = { data: 'test' };

      logger.logTrigger(db, transactionId, 'hr', 'event', 'id', payload);

      const row = db.prepare('SELECT * FROM triggers WHERE id = ?').get(transactionId);
      expect(JSON.parse(row.raw_payload)).toEqual(payload);
    });

    it('throws TriggerLogError on database error', () => {
      const closedDb = new Database(':memory:');
      closedDb.close();

      expect(() =>
        logger.logTrigger(closedDb, randomUUID(), 'hr', 'event', 'id', {})
      ).toThrow(TriggerLogError);
    });
  });

  describe('logAction()', () => {
    it('inserts action record and returns action ID', () => {
      const transactionId = randomUUID();
      const payload = { action: 'transform' };

      const actionId = logger.logAction(db, transactionId, 0, 'cornerstone', payload);

      expect(actionId).toBeDefined();
      const row = db.prepare('SELECT * FROM actions WHERE id = ?').get(actionId);
      expect(row).toBeDefined();
      expect(row.transaction_id).toBe(transactionId);
      expect(row.action_index).toBe(0);
      expect(row.target_system).toBe('cornerstone');
      expect(row.status).toBe('PENDING');
      expect(row.idempotency_key).toBe(`${transactionId}#0#action`);
    });

    it('stores transformed payload as JSON', () => {
      const transactionId = randomUUID();
      const payload = { key: 'value' };

      const actionId = logger.logAction(db, transactionId, 0, 'target', payload);

      const row = db.prepare('SELECT * FROM actions WHERE id = ?').get(actionId);
      expect(JSON.parse(row.transformed_payload)).toEqual(payload);
    });

    it('returns the existing action ID when re-logged for the same index', () => {
      const transactionId = randomUUID();

      const first = logger.logAction(db, transactionId, 1, 'cornerstone', { a: 1 });
      const second = logger.logAction(db, transactionId, 1, 'cornerstone', { a: 1 });

      expect(second).toBe(first);
      const count = db.prepare('SELECT COUNT(*) AS n FROM actions WHERE transaction_id = ?').get(transactionId);
      expect(count.n).toBe(1);
    });

    it('throws TriggerLogError on database error', () => {
      const closedDb = new Database(':memory:');
      closedDb.close();

      expect(() =>
        logger.logAction(closedDb, randomUUID(), 0, 'target', {})
      ).toThrow(TriggerLogError);
    });
  });

  describe('updateActionStatus()', () => {
    it('updates only the Action with the matching index', () => {
      const transactionId = randomUUID();
      logger.logAction(db, transactionId, 0, 'a', {});
      logger.logAction(db, transactionId, 1, 'b', {});

      logger.updateActionStatus(db, transactionId, 1, 'SHIPPED');

      const rows = db
        .prepare('SELECT action_index, status FROM actions WHERE transaction_id = ? ORDER BY action_index')
        .all(transactionId);
      expect(rows).toEqual([
        { action_index: 0, status: 'PENDING' },
        { action_index: 1, status: 'SHIPPED' },
      ]);
    });
  });

  describe('claimTrigger()', () => {
    it('lets only one caller claim a pending trigger', () => {
      const transactionId = randomUUID();
      logger.logTrigger(db, transactionId, 'hr', 'new-employee-joins', 'src', {});

      expect(logger.claimTrigger(db, transactionId)).toBe(true);
      expect(logger.claimTrigger(db, transactionId)).toBe(false);
      const row = db.prepare('SELECT status FROM triggers WHERE id = ?').get(transactionId);
      expect(row.status).toBe('processing');
    });

    it('reclaims a processing claim that started before the stale cutoff', () => {
      const transactionId = randomUUID();
      logger.logTrigger(db, transactionId, 'hr', 'new-employee-joins', 'src', {});
      logger.claimTrigger(db, transactionId);
      db.prepare("UPDATE triggers SET processing_started_at = '2000-01-01 00:00:00' WHERE id = ?")
        .run(transactionId);

      expect(logger.claimTrigger(db, transactionId, '2001-01-01 00:00:00')).toBe(true);
    });

    it('does not reclaim a fresh processing claim', () => {
      const transactionId = randomUUID();
      logger.logTrigger(db, transactionId, 'hr', 'new-employee-joins', 'src', {});
      logger.claimTrigger(db, transactionId);

      expect(logger.claimTrigger(db, transactionId, '2000-01-01 00:00:00')).toBe(false);
    });
  });

  describe('logResult()', () => {
    it('inserts result record', () => {
      const transactionId = randomUUID();
      const responsePayload = { status: 'ok' };

      logger.logResult(db, transactionId, 0, 200, responsePayload, 'SUCCESS');

      const row = db.prepare('SELECT * FROM results WHERE transaction_id = ?').get(transactionId);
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

      logger.logResult(db, transactionId, 0, 400, responsePayload, 'FAILED');

      const row = db.prepare('SELECT * FROM results WHERE transaction_id = ?').get(transactionId);
      expect(JSON.parse(row.response_payload)).toEqual(responsePayload);
    });

    it('overwrites the current-state Result for the same action index', () => {
      const transactionId = randomUUID();

      logger.logResult(db, transactionId, 0, null, null, 'RETRY_PENDING', 'mapping failed');
      logger.logResult(db, transactionId, 0, 200, { externalId: 'LEARN-42' }, 'SUCCESS');

      const rows = db.prepare('SELECT * FROM results WHERE transaction_id = ?').all(transactionId);
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe('SUCCESS');
      expect(rows[0].http_status).toBe(200);
      expect(rows[0].message).toBeNull();
    });

    it('stores a null response payload as SQL NULL', () => {
      const transactionId = randomUUID();

      logger.logResult(db, transactionId, 0, null, null, 'FAILED', 'transform failed');

      const row = db.prepare('SELECT * FROM results WHERE transaction_id = ?').get(transactionId);
      expect(row.response_payload).toBeNull();
      expect(row.message).toBe('transform failed');
    });

    it('throws TriggerLogError on database error', () => {
      const closedDb = new Database(':memory:');
      closedDb.close();

      expect(() =>
        logger.logResult(closedDb, randomUUID(), 0, 200, {}, 'SUCCESS')
      ).toThrow(TriggerLogError);
    });
  });

  describe('updateTriggerStatus()', () => {
    it('updates trigger status', () => {
      const transactionId = randomUUID();
      logger.logTrigger(db, transactionId, 'hr', 'event', 'id', {});

      logger.updateTriggerStatus(db, transactionId, 'processing');

      const row = db.prepare('SELECT status FROM triggers WHERE id = ?').get(transactionId);
      expect(row.status).toBe('processing');
    });

    it('throws TriggerLogError on database error', () => {
      const closedDb = new Database(':memory:');
      closedDb.close();

      expect(() =>
        logger.updateTriggerStatus(closedDb, randomUUID(), 'processing')
      ).toThrow(TriggerLogError);
    });
  });
});

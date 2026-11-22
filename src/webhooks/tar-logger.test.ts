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
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    db.exec(`
      CREATE TABLE actions (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL,
        action_index INTEGER NOT NULL,
        target_system TEXT NOT NULL,
        transformed_payload JSON NOT NULL,
        status TEXT DEFAULT 'pending',
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    db.exec(`
      CREATE TABLE results (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL,
        action_index INTEGER NOT NULL,
        http_status INTEGER NOT NULL,
        response_payload JSON NOT NULL,
        status TEXT,
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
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
      expect(row.status).toBe('pending');
      expect(row.idempotency_key).toBe(`${transactionId}#0#action`);
    });

    it('stores transformed payload as JSON', () => {
      const transactionId = randomUUID();
      const payload = { key: 'value' };

      const actionId = logger.logAction(db, transactionId, 0, 'target', payload);

      const row = db.prepare('SELECT * FROM actions WHERE id = ?').get(actionId);
      expect(JSON.parse(row.transformed_payload)).toEqual(payload);
    });

    it('throws TriggerLogError on database error', () => {
      const closedDb = new Database(':memory:');
      closedDb.close();

      expect(() =>
        logger.logAction(closedDb, randomUUID(), 0, 'target', {})
      ).toThrow(TriggerLogError);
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

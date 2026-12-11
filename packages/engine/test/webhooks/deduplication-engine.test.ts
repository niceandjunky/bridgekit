// SPDX-License-Identifier: Apache-2.0
/**
 * Deduplication Engine Tests
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  initializeDatabase,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import { DeduplicationEngine, DeduplicationError } from '../../src/webhooks/deduplication-engine.js';

describe('DeduplicationEngine', () => {
  let engine: DeduplicationEngine;
  let db: DatabaseConnection;

  beforeEach(() => {
    db = initializeDatabase(':memory:');

    engine = new DeduplicationEngine();
  });

  afterEach(() => {
    db.close();
  });

  describe('checkDup()', () => {
    it('returns isDuplicate: false for new event', () => {
      const result = engine.checkDup(db, 'source', 'event-123');
      expect(result).toEqual({
        isDuplicate: false,
        sourceSystem: 'source',
        sourceId: 'event-123',
      });
    });

    it('returns isDuplicate: true for cached event', () => {
      engine.addToCache(db, 'source', 'event-123');
      const result = engine.checkDup(db, 'source', 'event-123');
      expect(result.isDuplicate).toBe(true);
    });

    it('returns isDuplicate: false after the one-hour window expires', () => {
      const pastTime = new Date(
        Date.now() - 61 * 60 * 1000,
      ).toISOString();
      db.prepare(`
        INSERT INTO dedup_cache (source_system, source_id, seen_at)
        VALUES (?, ?, ?)
      `).run('source', 'event-123', pastTime);

      const result = engine.checkDup(db, 'source', 'event-123');
      expect(result.isDuplicate).toBe(false);
    });

    it('does not collide between different source IDs', () => {
      engine.addToCache(db, 'source', 'event-123');
      const result = engine.checkDup(db, 'source', 'event-456');
      expect(result.isDuplicate).toBe(false);
    });

    it('does not collide between different source systems', () => {
      engine.addToCache(db, 'source', 'event-123');
      const result = engine.checkDup(db, 'payroll', 'event-123');
      expect(result.isDuplicate).toBe(false);
    });
  });

  describe('addToCache()', () => {
    it('adds entry to cache', () => {
      engine.addToCache(db, 'source', 'event-123');
      const result = engine.checkDup(db, 'source', 'event-123');
      expect(result.isDuplicate).toBe(true);
    });

    it('replaces an existing cache timestamp without duplicating the entry', () => {
      db.prepare(`
        INSERT INTO dedup_cache (source_system, source_id, seen_at)
        VALUES (?, ?, ?)
      `).run('source', 'event-123', '2000-01-01 00:00:00');

      engine.addToCache(db, 'source', 'event-123');

      const entries = db.prepare(`
        SELECT seen_at
        FROM dedup_cache
        WHERE source_system = ? AND source_id = ?
      `).all('source', 'event-123');
      expect(entries).toHaveLength(1);
      expect(entries[0]).not.toEqual({ seen_at: '2000-01-01 00:00:00' });
    });
  });

  describe('error handling', () => {
    it('throws DeduplicationError when database is closed', () => {
      const closedDb = initializeDatabase(':memory:');
      closedDb.close();

      expect(() => engine.checkDup(closedDb, 'source', 'event-123')).toThrow(
        DeduplicationError
      );
    });
  });
});

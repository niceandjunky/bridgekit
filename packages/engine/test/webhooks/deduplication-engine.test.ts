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

    it('returns isDuplicate: false for expired cache entry', () => {
      // Insert an entry with a past timestamp (older than 1 hour)
      const pastTime = new Date(Date.now() - 3700000).toISOString(); // 1 hour + 100ms ago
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

    it('replaces existing cache entry', () => {
      engine.addToCache(db, 'source', 'event-123');
      const firstCheck = engine.checkDup(db, 'source', 'event-123');
      expect(firstCheck.isDuplicate).toBe(true);

      // Add again (should replace)
      engine.addToCache(db, 'source', 'event-123');
      const secondCheck = engine.checkDup(db, 'source', 'event-123');
      expect(secondCheck.isDuplicate).toBe(true);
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

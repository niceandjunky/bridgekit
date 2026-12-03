// SPDX-License-Identifier: Apache-2.0
/**
 * Deduplication Tests
 * 
 * Tests the deduplication logic that prevents duplicate Trigger records
 * from retries or accidental webhook duplicates from origin-vendor.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  initializeDatabase,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import { checkDeduplication, addToDeduplicationCache, extractDedupKey } from '../../src/webhooks/deduplication.js';
import { CloudEvent } from '../../src/webhooks/schemas.js';

function createValidCloudEvent(overrides: Record<string, unknown> = {}): CloudEvent {
  return {
    specversion: '1.0',
    type: 'com.origin-vendor.source.record.joined',
    source: 'https://origin-vendor.example.com/source',
    id: 'event-id-123',
    data: {
      recordId: 'rec-123',
      firstName: 'Jane',
      lastName: 'Doe',
    },
    ...overrides,
  } as CloudEvent;
}

describe('Deduplication', () => {
  let db: DatabaseConnection;

  beforeEach(async () => {
    // Create in-memory test database
    db = initializeDatabase(':memory:');
  });

  afterEach(async () => {
    db.close();
  });

  describe('extractDedupKey', () => {
    it('should extract source_system and source_id from CloudEvent', () => {
      const event = createValidCloudEvent({ id: 'event-456' });
      const key = extractDedupKey('source', event);

      expect(key.sourceSystem).toBe('source');
      expect(key.sourceId).toBe('event-456');
    });

    it('should use CloudEvent id field as source_id', () => {
      const event = createValidCloudEvent({ id: 'unique-id-xyz' });
      const key = extractDedupKey('source', event);

      expect(key.sourceId).toBe('unique-id-xyz');
    });
  });

  describe('checkDeduplication', () => {
    it('should return isDuplicate=false for a new event not in cache', () => {
      const result = checkDeduplication(db, 'source', 'new-event-id');

      expect(result.isDuplicate).toBe(false);
      expect(result.wasCached).toBe(false);
    });

    it('should return isDuplicate=true for a cached event within 24 hours', () => {
      // Add event to cache
      addToDeduplicationCache(db, 'source', 'event-id-123');

      // Check immediately
      const result = checkDeduplication(db, 'source', 'event-id-123');

      expect(result.isDuplicate).toBe(true);
      expect(result.wasCached).toBe(true);
    });

    it('should return isDuplicate=false for a stale cache entry (older than 24 hours)', () => {
      // Manually insert a stale entry (25 hours ago)
      const twentyFiveHoursAgo = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
      db.prepare('INSERT INTO dedup_cache (source_system, source_id, seen_at) VALUES (?, ?, ?)')
        .run('source', 'old-event-id', twentyFiveHoursAgo);

      // Check deduplication - should clean up and return not duplicate
      const result = checkDeduplication(db, 'source', 'old-event-id');

      expect(result.isDuplicate).toBe(false);
      expect(result.wasCached).toBe(false);

      // Verify the stale entry was deleted
      const remaining = db
        .prepare('SELECT COUNT(*) as count FROM dedup_cache')
        .get() as { count: number };
      expect(remaining.count).toBe(0);
    });

    it('should clean up all stale cache entries older than 24 hours', () => {
      // Insert multiple entries: some recent, some stale
      const now = new Date().toISOString();
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      const twentyFiveHoursAgo = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();

      db.prepare('INSERT INTO dedup_cache (source_system, source_id, seen_at) VALUES (?, ?, ?)')
        .run('source', 'recent-event-1', now);
      db.prepare('INSERT INTO dedup_cache (source_system, source_id, seen_at) VALUES (?, ?, ?)')
        .run('source', 'recent-event-2', twoHoursAgo);
      db.prepare('INSERT INTO dedup_cache (source_system, source_id, seen_at) VALUES (?, ?, ?)')
        .run('source', 'stale-event-1', twentyFiveHoursAgo);
      db.prepare('INSERT INTO dedup_cache (source_system, source_id, seen_at) VALUES (?, ?, ?)')
        .run('source', 'stale-event-2', twentyFiveHoursAgo);

      // Run deduplication check (triggers cleanup)
      checkDeduplication(db, 'source', 'new-event');

      // Verify only recent entries remain
      const remaining = db
        .prepare('SELECT source_id FROM dedup_cache ORDER BY source_id')
        .all() as Array<{ source_id: string }>;
      expect(remaining.length).toBe(2);
      expect(remaining[0].source_id).toBe('recent-event-1');
      expect(remaining[1].source_id).toBe('recent-event-2');
    });

    it('should not interfere with entries from different source_system', () => {
      // Add entries for different source systems
      addToDeduplicationCache(db, 'source', 'event-123');
      addToDeduplicationCache(db, 'payroll', 'event-123');

      // Check source event - should be duplicate
      const sourceResult = checkDeduplication(db, 'source', 'event-123');
      expect(sourceResult.isDuplicate).toBe(true);

      // Check payroll event - should also be duplicate
      const payrollResult = checkDeduplication(db, 'payroll', 'event-123');
      expect(payrollResult.isDuplicate).toBe(true);

      // Check different system - should not be duplicate
      const otherResult = checkDeduplication(db, 'other', 'event-123');
      expect(otherResult.isDuplicate).toBe(false);
    });
  });

  describe('addToDeduplicationCache', () => {
    it('should insert a new cache entry', () => {
      addToDeduplicationCache(db, 'source', 'event-id-123');

      const entry = db
        .prepare('SELECT * FROM dedup_cache WHERE source_system = ? AND source_id = ?')
        .get('source', 'event-id-123') as {
          source_system: string;
          source_id: string;
          seen_at: string;
        };

      expect(entry).toBeDefined();
      expect(entry.source_system).toBe('source');
      expect(entry.source_id).toBe('event-id-123');
      expect(entry.seen_at).toBeDefined();
    });

    it('should update an existing cache entry (upsert)', async () => {
      // Insert first time
      addToDeduplicationCache(db, 'source', 'event-id-123');
      const firstEntry = db
        .prepare('SELECT seen_at FROM dedup_cache WHERE source_system = ? AND source_id = ?')
        .get('source', 'event-id-123') as { seen_at: string };

      // Wait and insert again
      const originalSeenAt = firstEntry.seen_at;
      await new Promise((resolve) => setTimeout(resolve, 10));

      addToDeduplicationCache(db, 'source', 'event-id-123');
      const secondEntry = db
        .prepare('SELECT seen_at FROM dedup_cache WHERE source_system = ? AND source_id = ?')
        .get('source', 'event-id-123') as { seen_at: string };

      // The entry should be updated with a new timestamp (or at least equal)
      expect(new Date(secondEntry.seen_at).getTime()).toBeGreaterThanOrEqual(
        new Date(originalSeenAt).getTime()
      );

      // Only one entry should exist
      const count = db
        .prepare('SELECT COUNT(*) as count FROM dedup_cache')
        .get() as { count: number };
      expect(count.count).toBe(1);
    });
  });

  describe('Integration: new event, duplicate, and stale entry flow', () => {
    it('should handle: new event (not cached) → duplicate (cached) → stale (removed and re-added)', () => {
      const sourceSystem = 'source';
      const sourceId = 'integration-test-event';

      // Step 1: New event - not cached
      let result = checkDeduplication(db, sourceSystem, sourceId);
      expect(result.isDuplicate).toBe(false);
      expect(result.wasCached).toBe(false);

      // Add to cache
      addToDeduplicationCache(db, sourceSystem, sourceId);

      // Step 2: Duplicate event - cached
      result = checkDeduplication(db, sourceSystem, sourceId);
      expect(result.isDuplicate).toBe(true);
      expect(result.wasCached).toBe(true);

      // Step 3: Simulate time passing (25 hours) - entry becomes stale
      const twentyFiveHoursAgo = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
      db.prepare('UPDATE dedup_cache SET seen_at = ? WHERE source_system = ? AND source_id = ?')
        .run(twentyFiveHoursAgo, sourceSystem, sourceId);

      // Check again - should clean up and report as not duplicate
      result = checkDeduplication(db, sourceSystem, sourceId);
      expect(result.isDuplicate).toBe(false);
      expect(result.wasCached).toBe(false);

      // Add to cache again (new event)
      addToDeduplicationCache(db, sourceSystem, sourceId);

      // Should be cached again
      result = checkDeduplication(db, sourceSystem, sourceId);
      expect(result.isDuplicate).toBe(true);
      expect(result.wasCached).toBe(true);
    });
  });
});

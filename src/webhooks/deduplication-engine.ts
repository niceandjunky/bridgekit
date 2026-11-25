/**
 * Deduplication Engine
 * 
 * Manages dedup cache with TTL-based expiration.
 * Prevents duplicate Trigger records from retries or accidental webhook duplicates.
 */

import type { AppPersistence } from '../db/database.js';

export class DeduplicationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeduplicationError';
  }
}

export interface DedupResult {
  isDuplicate: boolean;
  sourceSystem: string;
  sourceId: string;
}

export class DeduplicationEngine {
  private ttlMs = 3600000; // 1 hour (3600000 ms)

  /**
   * Check if an event is a duplicate based on the dedup cache.
   * 
   * @param db - Database connection
   * @param sourceSystem - The source system (e.g., 'hr')
   * @param sourceId - The source event ID
   * @returns DedupResult with isDuplicate flag
   * @throws DeduplicationError on database errors
   */
  checkDup(
    db: AppPersistence,
    sourceSystem: string,
    sourceId: string
  ): DedupResult {
    try {
      const stmt = db.prepare(`
        SELECT seen_at FROM dedup_cache
        WHERE source_system = ? AND source_id = ?
      `);
      const row = stmt.get(sourceSystem, sourceId) as { seen_at: string } | undefined;

      if (!row) {
        return { isDuplicate: false, sourceSystem, sourceId };
      }

      const seenAt = new Date(row.seen_at).getTime();
      const now = Date.now();
      const isExpired = (now - seenAt) > this.ttlMs;

      return {
        isDuplicate: !isExpired,
        sourceSystem,
        sourceId,
      };
    } catch (error) {
      throw new DeduplicationError(
        `Failed to check deduplication: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Add an event to the dedup cache.
   * 
   * @param db - Database connection
   * @param sourceSystem - The source system (e.g., 'hr')
   * @param sourceId - The source event ID
   * @throws DeduplicationError on database errors
   */
  addToCache(
    db: AppPersistence,
    sourceSystem: string,
    sourceId: string
  ): void {
    try {
      const stmt = db.prepare(`
        INSERT OR REPLACE INTO dedup_cache (source_system, source_id, seen_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
      `);
      stmt.run(sourceSystem, sourceId);
    } catch (error) {
      throw new DeduplicationError(
        `Failed to add to dedup cache: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}

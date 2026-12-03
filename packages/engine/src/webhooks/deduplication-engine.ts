// SPDX-License-Identifier: Apache-2.0
/**
 * Deduplication Engine
 * 
 * Manages dedup cache with TTL-based expiration.
 * Prevents duplicate Trigger records from retries or accidental webhook duplicates.
 */

import type { AppPersistence } from '../persistence/database.js';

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
   * @param sourceSystem - The source system (e.g., 'source-system')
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
      return {
        isDuplicate: db.isDuplicate(sourceSystem, sourceId, this.ttlMs),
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
   * @param sourceSystem - The source system (e.g., 'source-system')
   * @param sourceId - The source event ID
   * @throws DeduplicationError on database errors
   */
  addToCache(
    db: AppPersistence,
    sourceSystem: string,
    sourceId: string
  ): void {
    try {
      db.cacheEvent(sourceSystem, sourceId);
    } catch (error) {
      throw new DeduplicationError(
        `Failed to add to dedup cache: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}

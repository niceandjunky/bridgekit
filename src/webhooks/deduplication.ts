/**
 * Deduplication logic for webhook events
 * 
 * Uses (source_system, source_id) as the dedup key with 24-hour TTL.
 * Prevents duplicate Trigger records from retries or accidental webhook duplicates.
 */

import { DatabaseConnection } from '../db/database.js';
import { CloudEvent } from './schemas.js';

export interface DeduplicationResult {
  isDuplicate: boolean;
  wasCached: boolean;
}

/**
 * Extract the dedup key from a CloudEvent payload.
 * 
 * The source_id is derived from the CloudEvent 'id' field.
 * 
 * @param sourceSystem - The source system (e.g., 'hr')
 * @param cloudEvent - The CloudEvent payload
 * @returns The (source_system, source_id) tuple
 */
export function extractDedupKey(sourceSystem: string, cloudEvent: CloudEvent): { sourceSystem: string; sourceId: string } {
  return {
    sourceSystem,
    sourceId: cloudEvent.id,
  };
}

/**
 * Check if an event is a duplicate based on the dedup cache.
 * Also cleans up stale cache entries (older than 24 hours).
 * 
 * @param db - Database connection
 * @param sourceSystem - The source system (e.g., 'hr')
 * @param sourceId - The source event ID (from CloudEvent 'id' field)
 * @returns DeduplicationResult with isDuplicate flag and wasCached indicator
 */
export function checkDeduplication(
  db: DatabaseConnection,
  sourceSystem: string,
  sourceId: string
): DeduplicationResult {
  // Clean up stale cache entries (older than 24 hours)
  const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  db.prepare('DELETE FROM dedup_cache WHERE seen_at < ?').run(twentyFourHoursAgo);

  // Check if this (source_system, source_id) pair was seen recently
  const cached = db
    .prepare('SELECT seen_at FROM dedup_cache WHERE source_system = ? AND source_id = ?')
    .get(sourceSystem, sourceId) as { seen_at: string } | undefined;

  return {
    isDuplicate: !!cached,
    wasCached: !!cached,
  };
}

/**
 * Add an event to the dedup cache.
 * 
 * @param db - Database connection
 * @param sourceSystem - The source system (e.g., 'hr')
 * @param sourceId - The source event ID
 */
export function addToDeduplicationCache(
  db: DatabaseConnection,
  sourceSystem: string,
  sourceId: string
): void {
  db.prepare(
    'INSERT OR REPLACE INTO dedup_cache (source_system, source_id, seen_at) VALUES (?, ?, CURRENT_TIMESTAMP)'
  ).run(sourceSystem, sourceId);
}

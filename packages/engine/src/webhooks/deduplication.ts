// SPDX-License-Identifier: Apache-2.0
/**
 * Deduplication logic for webhook events
 * 
 * Uses (source_system, source_id) as the dedup key with 24-hour TTL.
 * Prevents duplicate Trigger records from retries or accidental webhook duplicates.
 */

import type {
  AppPersistence,
} from '../persistence/app-persistence-contract.js';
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
 * @param sourceSystem - The source system (e.g., 'source-system')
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
 * @param sourceSystem - The source system (e.g., 'source-system')
 * @param sourceId - The source event ID (from CloudEvent 'id' field)
 * @returns DeduplicationResult with isDuplicate flag and wasCached indicator
 */
export function checkDeduplication(
  db: AppPersistence,
  sourceSystem: string,
  sourceId: string
): DeduplicationResult {
  const cached = db.isDuplicate(
    sourceSystem,
    sourceId,
    24 * 60 * 60 * 1000,
  );

  return {
    isDuplicate: cached,
    wasCached: cached,
  };
}

/**
 * Add an event to the dedup cache.
 * 
 * @param db - Database connection
 * @param sourceSystem - The source system (e.g., 'source-system')
 * @param sourceId - The source event ID
 */
export function addToDeduplicationCache(
  db: AppPersistence,
  sourceSystem: string,
  sourceId: string
): void {
  db.cacheEvent(sourceSystem, sourceId);
}

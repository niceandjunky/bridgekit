// SPDX-License-Identifier: Apache-2.0
/**
 * Deduplication Engine
 *
 * Exposes webhook acceptance and the legacy deduplication-cache operations.
 */

import type {
  AppPersistence,
  AsyncAppPersistence,
} from '../persistence/app-persistence-contract.js';
import {
  WebhookDeduplicationCacheError,
} from '../persistence/app-persistence-contract.js';
import type { AcceptWebhookResult } from '../persistence/engine-tar.js';
import type { TARLogger } from './tar-logger.js';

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

type PersistenceResult<
  Database extends AppPersistence | AsyncAppPersistence,
  Result,
> = Database extends AsyncAppPersistence ? Promise<Result> : Result;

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
  checkDup<Database extends AppPersistence | AsyncAppPersistence>(
    db: Database,
    sourceSystem: string,
    sourceId: string
  ): PersistenceResult<Database, DedupResult> {
    try {
      const duplicate = db.isDuplicate(sourceSystem, sourceId, this.ttlMs);
      if (isPromiseLike(duplicate)) {
        return duplicate.then((isDuplicate) => ({
          isDuplicate,
          sourceSystem,
          sourceId,
        })).catch((error: unknown) => {
          throw this.checkError(error);
        }) as PersistenceResult<Database, DedupResult>;
      }
      return {
        isDuplicate: duplicate,
        sourceSystem,
        sourceId,
      } as PersistenceResult<Database, DedupResult>;
    } catch (error) {
      throw this.checkError(error);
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
  addToCache<Database extends AppPersistence | AsyncAppPersistence>(
    db: Database,
    sourceSystem: string,
    sourceId: string
  ): PersistenceResult<Database, void> {
    try {
      const cached = db.cacheEvent(sourceSystem, sourceId);
      if (isPromiseLike(cached)) {
        return cached.catch((error: unknown) => {
          throw this.cacheError(error);
        }) as PersistenceResult<Database, void>;
      }
      return undefined as PersistenceResult<Database, void>;
    } catch (error) {
      throw this.cacheError(error);
    }
  }

  acceptEvent<Database extends AppPersistence | AsyncAppPersistence>(
    db: Database,
    logger: TARLogger,
    transactionId: string,
    sourceSystem: string,
    eventType: string,
    sourceId: string,
    rawPayload: unknown,
  ): PersistenceResult<Database, AcceptWebhookResult> {
    try {
      const accepted = logger.acceptWebhook(
        db,
        {
          transactionId,
          sourceSystem,
          eventType,
          sourceId,
          rawPayload,
        },
      );
      if (isPromiseLike(accepted)) {
        return accepted.catch((error: unknown) => {
          throw this.acceptError(error);
        }) as PersistenceResult<Database, AcceptWebhookResult>;
      }
      return accepted as PersistenceResult<Database, AcceptWebhookResult>;
    } catch (error) {
      throw this.acceptError(error);
    }
  }

  private checkError(error: unknown): DeduplicationError {
    return new DeduplicationError(
      `Failed to check deduplication: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  private cacheError(error: unknown): DeduplicationError {
    return new DeduplicationError(
      `Failed to add to dedup cache: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  private acceptError(error: unknown): Error {
    if (error instanceof WebhookDeduplicationCacheError) {
      return this.cacheError(error);
    }
    return error instanceof Error ? error : new Error(String(error));
  }
}

function isPromiseLike<Result>(
  value: Result | Promise<Result>,
): value is Promise<Result> {
  return value !== null
    && (typeof value === 'object' || typeof value === 'function')
    && typeof (value as Promise<Result>).then === 'function';
}

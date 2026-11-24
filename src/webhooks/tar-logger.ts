/**
 * TAR Logger
 * 
 * SQL mechanics for Trigger/Action/Result logging.
 * Handles idempotency keys to ensure transactional integrity.
 */

import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';

export class TriggerLogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TriggerLogError';
  }
}

export interface PendingTrigger {
  id: string;
  source_system: string;
  event_type: string;
  raw_payload: string;
}

export interface StoredResult {
  status: string;
  http_status: number | null;
  response_payload: string | null;
}

export class TARLogger {
  public listPendingTriggers(
    db: Database.Database,
    staleBefore: string,
    limit: number,
  ): PendingTrigger[] {
    try {
      return db.prepare(`
        SELECT id, source_system, event_type, raw_payload
        FROM triggers
        WHERE status = 'pending'
          OR (status = 'processing' AND processing_started_at < ?)
        ORDER BY created_at
        LIMIT ?
      `).all(staleBefore, limit) as PendingTrigger[];
    } catch (error) {
      throw new TriggerLogError(
        `Failed to list pending triggers: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  public loadResult(
    db: Database.Database,
    transactionId: string,
    actionIndex: number,
  ): StoredResult | undefined {
    try {
      return db.prepare(`
        SELECT status, http_status, response_payload
        FROM results
        WHERE transaction_id = ? AND action_index = ?
      `).get(transactionId, actionIndex) as StoredResult | undefined;
    } catch (error) {
      throw new TriggerLogError(
        `Failed to load result: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Log a Trigger to SQLite.
   * 
   * @param db - Database connection
   * @param transactionId - Unique transaction ID
   * @param sourceSystem - The source system (e.g., 'hr')
   * @param eventType - The event type (e.g., 'new-employee-joins')
   * @param sourceId - The source event ID
   * @param rawPayload - The raw CloudEvent payload
   * @throws TriggerLogError on database errors
   */
  logTrigger(
    db: Database.Database,
    transactionId: string,
    sourceSystem: string,
    eventType: string,
    sourceId: string,
    rawPayload: unknown
  ): void {
    try {
      const stmt = db.prepare(`
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload, status, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const idempotencyKey = `${transactionId}#trigger`;
      stmt.run(
        transactionId,
        sourceSystem,
        eventType,
        sourceId,
        JSON.stringify(rawPayload),
        'pending',
        idempotencyKey
      );
    } catch (error) {
      throw new TriggerLogError(
        `Failed to log trigger: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Log an Action to SQLite. Idempotent: re-logging the same
   * (transactionId, actionIndex) returns the existing Action ID.
   * 
   * @param db - Database connection
   * @param transactionId - The transaction ID (references Trigger)
   * @param actionIndex - Index of this action within the transaction
   * @param targetSystem - The target system for this action
   * @param transformedPayload - The transformed payload for the target system
   * @returns The action ID
   * @throws TriggerLogError on database errors
   */
  logAction(
    db: Database.Database,
    transactionId: string,
    actionIndex: number,
    targetSystem: string,
    transformedPayload: unknown
  ): string {
    try {
      const idempotencyKey = `${transactionId}#${actionIndex}#action`;
      db.prepare(`
        INSERT INTO actions (
          id, transaction_id, action_index, target_system, transformed_payload, status, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(transaction_id, action_index) DO UPDATE SET
          target_system = excluded.target_system,
          transformed_payload = excluded.transformed_payload,
          status = excluded.status,
          idempotency_key = excluded.idempotency_key
      `).run(
        randomUUID(),
        transactionId,
        actionIndex,
        targetSystem,
        transformedPayload === null || transformedPayload === undefined
          ? null
          : JSON.stringify(transformedPayload),
        'PENDING',
        idempotencyKey
      );
      const row = db
        .prepare('SELECT id FROM actions WHERE idempotency_key = ?')
        .get(idempotencyKey) as { id: string };
      return row.id;
    } catch (error) {
      throw new TriggerLogError(
        `Failed to log action: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Record the current-state Result for (transactionId, actionIndex). Repeated calls overwrite the previous state.
   * 
   * @param db - Database connection
   * @param transactionId - The transaction ID
   * @param actionIndex - The action index
   * @param httpStatus - The HTTP status code from the target system, or null if no response
   * @param responsePayload - The response payload from the target system, or null
   * @param status - The result status ('SUCCESS', 'FAILED', 'RETRY_PENDING')
   * @param message - Optional failure detail
   * @throws TriggerLogError on database errors
   */
  logResult(
    db: Database.Database,
    transactionId: string,
    actionIndex: number,
    httpStatus: number | null,
    responsePayload: unknown,
    status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING',
    message: string | null = null
  ): void {
    try {
      const idempotencyKey = `${transactionId}#${actionIndex}#result`;
      db.prepare(`
        INSERT INTO results (
          id, transaction_id, action_index, http_status, response_payload, status, message, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(transaction_id, action_index) DO UPDATE SET
          http_status = excluded.http_status,
          response_payload = excluded.response_payload,
          status = excluded.status,
          message = excluded.message,
          idempotency_key = excluded.idempotency_key
      `).run(
        randomUUID(),
        transactionId,
        actionIndex,
        httpStatus,
        responsePayload === null || responsePayload === undefined
          ? null
          : JSON.stringify(responsePayload),
        status,
        message,
        idempotencyKey
      );
    } catch (error) {
      throw new TriggerLogError(
        `Failed to log result: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Update the status of an Action within a Trigger.
   *
   * @throws TriggerLogError on database errors
   */
  updateActionStatus(
    db: Database.Database,
    transactionId: string,
    actionIndex: number,
    status: 'PENDING' | 'SHIPPED' | 'FAILED' | 'PROCESSING'
  ): void {
    try {
      db.prepare(
        'UPDATE actions SET status = ? WHERE transaction_id = ? AND action_index = ?'
      ).run(status, transactionId, actionIndex);
    } catch (error) {
      throw new TriggerLogError(
        `Failed to update action status: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Atomically claim a pending Trigger for processing, or reclaim a Trigger whose
   * processing claim started before `staleBefore` (SQLite CURRENT_TIMESTAMP format).
   *
   * @returns true if this caller won the claim
   * @throws TriggerLogError on database errors
   */
  claimTrigger(db: Database.Database, transactionId: string, staleBefore?: string): boolean {
    try {
      const result = db
        .prepare(`
          UPDATE triggers
          SET status = 'processing', processing_started_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND (status = 'pending' OR (status = 'processing' AND processing_started_at < ?))
        `)
        .run(transactionId, staleBefore ?? '');
      return result.changes === 1;
    } catch (error) {
      throw new TriggerLogError(
        `Failed to claim trigger: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Update the status of a Trigger.
   * 
   * @param db - Database connection
   * @param transactionId - The transaction ID
   * @param status - The new status ('pending', 'processing', 'processed')
   * @throws TriggerLogError on database errors
   */
  updateTriggerStatus(
    db: Database.Database,
    transactionId: string,
    status: 'pending' | 'processing' | 'processed'
  ): void {
    try {
      const stmt = db.prepare(`
        UPDATE triggers SET status = ? WHERE id = ?
      `);
      stmt.run(status, transactionId);
    } catch (error) {
      throw new TriggerLogError(
        `Failed to update trigger status: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}

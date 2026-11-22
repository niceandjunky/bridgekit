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

export class TARLogger {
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
   * Log an Action to SQLite.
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
      const actionId = randomUUID();
      const stmt = db.prepare(`
        INSERT INTO actions (
          id, transaction_id, action_index, target_system, transformed_payload, status, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const idempotencyKey = `${transactionId}#${actionIndex}#action`;
      stmt.run(
        actionId,
        transactionId,
        actionIndex,
        targetSystem,
        JSON.stringify(transformedPayload),
        'pending',
        idempotencyKey
      );
      return actionId;
    } catch (error) {
      throw new TriggerLogError(
        `Failed to log action: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Log a Result to SQLite.
   * 
   * @param db - Database connection
   * @param transactionId - The transaction ID
   * @param actionIndex - The action index
   * @param httpStatus - The HTTP status code from the target system
   * @param responsePayload - The response payload from the target system
   * @param status - The result status ('SUCCESS', 'FAILED', 'RETRY_PENDING')
   * @throws TriggerLogError on database errors
   */
  logResult(
    db: Database.Database,
    transactionId: string,
    actionIndex: number,
    httpStatus: number,
    responsePayload: unknown,
    status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING'
  ): void {
    try {
      const stmt = db.prepare(`
        INSERT INTO results (
          id, transaction_id, action_index, http_status, response_payload, status, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const idempotencyKey = `${transactionId}#${actionIndex}#result`;
      stmt.run(
        randomUUID(),
        transactionId,
        actionIndex,
        httpStatus,
        JSON.stringify(responsePayload),
        status,
        idempotencyKey
      );
    } catch (error) {
      throw new TriggerLogError(
        `Failed to log result: ${error instanceof Error ? error.message : String(error)}`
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

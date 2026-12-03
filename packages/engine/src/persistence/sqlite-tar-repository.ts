// SPDX-License-Identifier: Apache-2.0
/**
 * TAR Logger
 * 
 * SQL mechanics for Trigger/Action/Result logging.
 * Handles idempotency keys to ensure transactional integrity.
 */

import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import type { MappingIntent } from '../contracts/process-reaction.js';
import type { ActionOperation } from '../contracts/action-operation.js';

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
  processing_attempts: number;
}

export interface StoredResult {
  status: string;
  http_status: number | null;
  response_payload: string | null;
}

export interface ActionDefinition {
  actionIndex: number;
  targetSystem: string;
  transformedPayload: unknown;
  operation: ActionOperation;
  targetId?: string;
  mappingIntent?: MappingIntent;
  dependencyActionIndexes?: readonly number[];
}

export interface PendingAction {
  id: string;
  transaction_id: string;
  action_index: number;
  target_system: string;
  transformed_payload: string;
  status: 'PENDING' | 'PROCESSING';
  idempotency_key: string;
  operation: ActionOperation;
  target_id: string | null;
  mapping_intent: string | null;
  dependency_action_indexes: string | null;
  delivery_attempts: number;
  delivery_phase: 'DELIVERY' | 'MAPPING_PERSISTENCE';
  delivery_completed_at: string | null;
  delivery_http_status: number | null;
  delivery_external_id: string | null;
  delivery_response_payload: string | null;
}

export interface DeliveryAttemptRecord {
  actionId: string;
  transactionId: string;
  actionIndex: number;
  attemptNumber: number;
  phase: 'DELIVERY' | 'MAPPING_PERSISTENCE';
  status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING';
  ambiguous?: boolean;
  httpStatus: number | null;
  responsePayload: unknown;
  message?: string;
  idempotencyKey?: string;
  nextActionStatus: 'PENDING' | 'SUCCESS' | 'FAILED';
  nextPhase?: 'DELIVERY' | 'MAPPING_PERSISTENCE';
  deliveryCompleted?: {
    at: string;
    httpStatus: number | null;
    responsePayload: unknown;
    externalId?: string;
  };
}

export class SqliteTarRepository {
  public listPendingTriggers(
    db: Database.Database,
    staleBefore: string,
    limit: number,
  ): PendingTrigger[] {
    try {
      return db.prepare(`
        SELECT id, source_system, event_type, raw_payload, processing_attempts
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

  public logActionSet(
    db: Database.Database,
    transactionId: string,
    actions: readonly ActionDefinition[],
  ): void {
    db.transaction(() => {
      for (const action of actions) {
        this.logAction(
          db,
          transactionId,
          action.actionIndex,
          action.targetSystem,
          action.transformedPayload,
          action.operation,
          action.targetId,
          action.mappingIntent,
          action.dependencyActionIndexes,
        );
      }
    })();
  }

  /**
   * Log a Trigger to SQLite.
   * 
   * @param db - Database connection
   * @param transactionId - Unique transaction ID
   * @param sourceSystem - The source system (e.g., 'source-system')
   * @param eventType - The event type (e.g., 'record-created')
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
    transformedPayload: unknown,
    operation?: ActionOperation,
    targetId?: string,
    mappingIntent?: MappingIntent,
    dependencyActionIndexes?: readonly number[],
  ): string {
    try {
      const idempotencyKey = `${transactionId}#${actionIndex}#action`;
      db.prepare(`
        INSERT INTO actions (
          id, transaction_id, action_index, target_system, transformed_payload,
          status, idempotency_key, operation, target_id, mapping_intent,
          dependency_action_indexes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(transaction_id, action_index) DO UPDATE SET
          target_system = excluded.target_system,
          transformed_payload = excluded.transformed_payload,
          status = excluded.status,
          idempotency_key = excluded.idempotency_key,
          operation = excluded.operation,
          target_id = excluded.target_id,
          mapping_intent = excluded.mapping_intent,
          dependency_action_indexes = excluded.dependency_action_indexes
      `).run(
        randomUUID(),
        transactionId,
        actionIndex,
        targetSystem,
        transformedPayload === null || transformedPayload === undefined
          ? null
          : JSON.stringify(transformedPayload),
        'PENDING',
        idempotencyKey,
        operation ?? null,
        targetId ?? null,
        mappingIntent ? JSON.stringify(mappingIntent) : null,
        dependencyActionIndexes ? JSON.stringify(dependencyActionIndexes) : null,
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

  public listPendingActions(
      db: Database.Database,
      staleBefore: string,
      limit: number,
    ): PendingAction[] {
      try {
        return db.prepare(`
          SELECT
            id, transaction_id, action_index, target_system, transformed_payload,
            status, idempotency_key, operation, target_id, mapping_intent,
            delivery_attempts, delivery_phase, delivery_completed_at,
            delivery_http_status, delivery_external_id, delivery_response_payload,
            dependency_action_indexes
          FROM actions
          WHERE (status = 'PENDING')
            OR (
              status = 'PROCESSING'
              AND COALESCE(delivery_started_at, updated_at, created_at) < ?
            )
          ORDER BY created_at, action_index
          LIMIT ?
        `).all(staleBefore, limit) as PendingAction[];
      } catch (error) {
        throw new TriggerLogError(
          `Failed to list pending actions: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
  }

  public claimAction(
      db: Database.Database,
      actionId: string,
      staleBefore = '',
    ): boolean {
      try {
        const result = db.prepare(`
          UPDATE actions
          SET status = 'PROCESSING',
            delivery_started_at = CURRENT_TIMESTAMP,
            delivery_attempts = delivery_attempts + 1,
            delivery_error = NULL
          WHERE id = ?
            AND (
              status = 'PENDING'
              OR (
                status = 'PROCESSING'
                AND COALESCE(delivery_started_at, updated_at, created_at) < ?
              )
            )
            AND NOT EXISTS (
              SELECT 1
              FROM json_each(
                COALESCE(actions.dependency_action_indexes, '[]')
              ) AS dependency
              LEFT JOIN actions AS prerequisite
                ON prerequisite.transaction_id = actions.transaction_id
               AND prerequisite.action_index = dependency.value
              WHERE prerequisite.id IS NULL
                 OR prerequisite.status <> 'SUCCESS'
            )
        `).run(actionId, staleBefore);
        return result.changes === 1;
      } catch (error) {
        throw new TriggerLogError(
          `Failed to claim action: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
  }

  public loadAction(
      db: Database.Database,
      actionId: string,
    ): PendingAction | undefined {
      return db.prepare(`
        SELECT
          id, transaction_id, action_index, target_system, transformed_payload,
          status, idempotency_key, operation, target_id, mapping_intent,
          delivery_attempts, delivery_phase, delivery_completed_at,
          delivery_http_status, delivery_external_id, delivery_response_payload,
          dependency_action_indexes
        FROM actions
        WHERE id = ?
      `).get(actionId) as PendingAction | undefined;
  }

  public recordDeliveryAttempt(
      db: Database.Database,
      record: DeliveryAttemptRecord,
    ): void {
      const message = record.message ?? null;
      const responsePayload = record.responsePayload === null
        || record.responsePayload === undefined
        ? null
        : JSON.stringify(record.responsePayload);
      const completed = record.deliveryCompleted;

      db.transaction(() => {
        db.prepare(`
          INSERT INTO action_delivery_attempts (
            id, action_id, attempt_number, phase, status, ambiguous,
            http_status, response_payload, message, idempotency_key
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          randomUUID(),
          record.actionId,
          record.attemptNumber,
          record.phase,
          record.status,
          record.ambiguous ? 1 : 0,
          record.httpStatus,
          responsePayload,
          message,
          record.idempotencyKey ?? null,
        );
        this.logResult(
          db,
          record.transactionId,
          record.actionIndex,
          record.httpStatus,
          record.responsePayload,
          record.status,
          message,
        );
        db.prepare(`
          UPDATE actions
          SET
            status = ?,
            delivery_phase = ?,
            delivery_completed_at = COALESCE(?, delivery_completed_at),
            delivery_http_status = COALESCE(?, delivery_http_status),
            delivery_external_id = COALESCE(?, delivery_external_id),
            delivery_response_payload = COALESCE(?, delivery_response_payload),
            delivery_error = ?
          WHERE id = ?
        `).run(
          record.nextActionStatus,
          record.nextPhase ?? record.phase,
          completed?.at ?? null,
          completed?.httpStatus ?? null,
          completed?.externalId ?? null,
          completed
            ? JSON.stringify(completed.responsePayload)
            : null,
          message,
          record.actionId,
        );
      })();
  }

  public markActionDeliveryExhausted(
    db: Database.Database,
    action: PendingAction,
  ): void {
    const message = 'ACTION_DELIVERY_ATTEMPTS_EXHAUSTED';
    db.transaction(() => {
      this.logResult(
        db,
        action.transaction_id,
        action.action_index,
        action.delivery_http_status,
        action.delivery_response_payload === null
          ? null
          : JSON.parse(action.delivery_response_payload) as unknown,
        'FAILED',
        message,
      );
      db.prepare(`
        UPDATE actions
        SET status = 'FAILED', delivery_error = ?
        WHERE id = ?
      `).run(message, action.id);
    })();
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
    status: 'PENDING' | 'FAILED' | 'PROCESSING' | 'SUCCESS'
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
          SET status = 'processing',
              processing_started_at = CURRENT_TIMESTAMP,
              processing_attempts = processing_attempts + 1,
              processing_error = NULL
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
    status: 'pending' | 'processing' | 'processed' | 'failed',
    error?: string,
  ): void {
    try {
      const stmt = db.prepare(`
        UPDATE triggers SET status = ?, processing_error = ? WHERE id = ?
      `);
      stmt.run(status, error ?? null, transactionId);
    } catch (error) {
      throw new TriggerLogError(
        `Failed to update trigger status: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}

/**
 * MCP Core Client
 * 
 * Handles RPC calls to Core for logging Triggers, Actions, and Results.
 * Falls back gracefully when Core is unreachable.
 */

import { DatabaseConnection } from '../db/database.js';
import { randomUUID } from 'crypto';

export interface TriggerLogPayload {
  transactionId: string;
  sourceSystem: string;
  eventType: string;
  rawPayload: unknown;
}

export interface ActionLogPayload {
  transactionId: string;
  actionIndex: number;
  targetSystem: string;
  status: string;
  rawPayload?: unknown;
}

export interface ActionLogResult {
  actionId: string;
  loggedToCore: boolean;
}

export interface ResultLogPayload {
  transactionId: string;
  actionIndex: number;
  httpStatus: number | null;
  status: string;
  message?: string;
  rawPayload?: unknown;
}

export class MCPCoreClient {
  private coreUrl: string;
  private timeoutMs: number;

  constructor(coreUrl?: string, timeoutMs?: number) {
    this.coreUrl = coreUrl || process.env.MCP_CORE_URL || 'http://localhost:3000';
    this.timeoutMs = timeoutMs || 5000;
  }

  /**
   * Log a Trigger to MCP Core via RPC.
   * 
   * @param payload The trigger data to log
   * @param fallbackDb SQLite database for fallback writes
   * @returns true if logged to Core, false if fallback was used
   */
  async logTrigger(
    payload: TriggerLogPayload,
    fallbackDb?: DatabaseConnection
  ): Promise<boolean> {
    try {
      const response = await fetch(`${this.coreUrl}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'core_log_trigger',
          params: {
            transaction_id: payload.transactionId,
            source_system: payload.sourceSystem,
            event_type: payload.eventType,
            raw_payload: payload.rawPayload,
          },
          id: payload.transactionId,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        throw new Error(`Core RPC failed: ${response.status}`);
      }

      return true;
    } catch (error) {
      console.warn('Failed to log trigger to Core, falling back to SQLite', {
        error: error instanceof Error ? error.message : String(error),
        transactionId: payload.transactionId,
      });

      // Fallback: write to SQLite
      if (fallbackDb) {
        try {
          fallbackDb.prepare(`
            INSERT OR IGNORE INTO triggers (
              id, source_system, event_type, source_id, raw_payload, idempotency_key, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(
            payload.transactionId,
            payload.sourceSystem,
            payload.eventType,
            payload.transactionId, // Use transaction ID as source_id
            JSON.stringify(payload.rawPayload),
            payload.transactionId,
            'pending'
          );
          return false;
        } catch (dbError) {
          console.error('Failed to write trigger to fallback database', {
            error: dbError instanceof Error ? dbError.message : String(dbError),
            transactionId: payload.transactionId,
          });
          throw dbError;
        }
      }

      return false;
    }
  }

  /**
   * Log an Action to MCP Core via RPC.
   * 
   * @param payload The action data to log
   * @param fallbackDb SQLite database for fallback writes
   * @returns Object with actionId and loggedToCore flag
   */
  async logAction(
    payload: ActionLogPayload,
    fallbackDb?: DatabaseConnection
  ): Promise<ActionLogResult> {
    const actionId = randomUUID();
    
    try {
      const response = await fetch(`${this.coreUrl}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'core_log_action',
          params: {
            transaction_id: payload.transactionId,
            action_index: payload.actionIndex,
            target_system: payload.targetSystem,
            status: payload.status,
            transformed_payload: payload.rawPayload,
          },
          id: randomUUID(),
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        throw new Error(`Core RPC failed: ${response.status}`);
      }

      return { actionId, loggedToCore: true };
    } catch (error) {
      console.warn('Failed to log action to Core, falling back to SQLite', {
        error: error instanceof Error ? error.message : String(error),
        transactionId: payload.transactionId,
      });

      // Fallback: write to SQLite
      if (fallbackDb) {
        try {
          fallbackDb.prepare(`
            INSERT OR IGNORE INTO actions (
              id, transaction_id, action_index, target_system, status, transformed_payload
            ) VALUES (?, ?, ?, ?, ?, ?)
          `).run(
            actionId,
            payload.transactionId,
            payload.actionIndex,
            payload.targetSystem,
            payload.status,
            payload.rawPayload ? JSON.stringify(payload.rawPayload) : null
          );
          return { actionId, loggedToCore: false };
        } catch (dbError) {
          console.error('Failed to write action to fallback database', {
            error: dbError instanceof Error ? dbError.message : String(dbError),
            transactionId: payload.transactionId,
          });
          throw dbError;
        }
      }

      return { actionId, loggedToCore: false };
    }
  }

  /**
   * Log a Result to MCP Core via RPC.
   * 
   * @param payload The result data to log
   * @param fallbackDb SQLite database for fallback writes
   * @returns true if logged to Core, false if fallback was used
   */
  async logResult(
    payload: ResultLogPayload,
    fallbackDb?: DatabaseConnection
  ): Promise<boolean> {
    try {
      const response = await fetch(`${this.coreUrl}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'core_log_result',
          params: {
            transaction_id: payload.transactionId,
            action_index: payload.actionIndex,
            http_status: payload.httpStatus,
            status: payload.status,
            message: payload.message,
            response_payload: payload.rawPayload,
          },
          id: randomUUID(),
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        throw new Error(`Core RPC failed: ${response.status}`);
      }

      return true;
    } catch (error) {
      console.warn('Failed to log result to Core, falling back to SQLite', {
        error: error instanceof Error ? error.message : String(error),
        transactionId: payload.transactionId,
      });

      // Fallback: write to SQLite
      if (fallbackDb) {
        try {
          const resultId = randomUUID();
          fallbackDb.prepare(`
            INSERT OR IGNORE INTO results (
              id, transaction_id, action_index, http_status, status, message, response_payload
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(
            resultId,
            payload.transactionId,
            payload.actionIndex,
            payload.httpStatus,
            payload.status,
            payload.message || null,
            payload.rawPayload ? JSON.stringify(payload.rawPayload) : null
          );
          return false;
        } catch (dbError) {
          console.error('Failed to write result to fallback database', {
            error: dbError instanceof Error ? dbError.message : String(dbError),
            transactionId: payload.transactionId,
          });
          throw dbError;
        }
      }

      return false;
    }
  }
}

export const mcpCoreClient = new MCPCoreClient();

/**
 * MCP Core Client
 * 
 * Handles RPC calls to Core for logging Triggers, Actions, and Results.
 * Falls back gracefully when Core is unreachable.
 */

import { DatabaseConnection } from '../db/database.js';

export interface TriggerLogPayload {
  transactionId: string;
  sourceSystem: string;
  eventType: string;
  rawPayload: unknown;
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
}

export const mcpCoreClient = new MCPCoreClient();

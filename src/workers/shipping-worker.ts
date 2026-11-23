/**
 * Shipping Worker (Bree Task)
 * 
 * Background worker that runs periodically (every 1 minute by default)
 * and ships unshipped TAR records to Core via MCP RPC.
 * 
 * Runs in an isolated Worker Thread managed by Bree.
 * All errors are caught and logged; worker never crashes the parent.
 */

import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { parentPort } from 'worker_threads';
import { MCPRPCDriver, TARSequence, TARAction } from './shipping-drivers/mcp-rpc.js';
import { config } from '../env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface WorkerData {
  dbPath: string;
  shippingUrl: string;
  shippingSecret?: string;
  shippingIntervalMs: number;
  stuckThresholdSeconds?: number;
}

/**
 * Main worker function executed by Bree
 * 
 * This function is called on each interval and receives worker data.
 */
async function runShippingWorker(configData?: WorkerData): Promise<void> {
  try {
    console.log('[shipping-worker] Starting shipping worker');

    // Use provided config or fallback to environment config
    const shippingUrl = configData?.shippingUrl || config.shippingUrl || process.env.SHIPPING_URL || 'http://localhost:3000';
    const shippingSecret = configData?.shippingSecret || config.shippingSecret || process.env.SHIPPING_SECRET;
    const dbPath = configData?.dbPath || path.join(__dirname, '../../.data/core-fallback.db');

    // Open database connection
    const db = new Database(dbPath);
    db.pragma('journal_mode = WAL');

    // Initialize driver
    const driver = new MCPRPCDriver({
      url: shippingUrl,
      secret: shippingSecret,
      timeoutMs: 10000,
    });

    const stuckThresholdSeconds = configData?.stuckThresholdSeconds ?? config.stuckThresholdSeconds;
    const stuckActions = db
      .prepare(`
        SELECT id, transaction_id, updated_at
        FROM actions
        WHERE status = 'PROCESSING'
          AND datetime(updated_at) <= datetime('now', ?)
        ORDER BY updated_at
      `)
      .all(`-${stuckThresholdSeconds} seconds`) as Array<{
        id: string;
        transaction_id: string;
        updated_at: string;
      }>;

    for (const action of stuckActions) {
      console.warn('[shipping-worker] Stuck action detected', {
        actionId: action.id,
        transactionId: action.transaction_id,
        updatedAt: action.updated_at,
        stuckThresholdSeconds,
      });
    }

    // Query only actions eligible for initial shipping or retry.
    const eligibleRecords = db
      .prepare(`
        SELECT
          t.id,
          t.source_system,
          t.event_type,
          t.raw_payload,
          a.id AS action_id
        FROM triggers t
        LEFT JOIN actions a ON a.transaction_id = t.id
        WHERE t.shipped_to_core_at IS NULL
          AND (a.id IS NULL OR a.status IN ('PENDING', 'FAILED'))
        ORDER BY t.created_at
        LIMIT 100
      `)
      .all() as Array<{
        id: string;
        source_system: string;
        event_type: string;
        raw_payload: string;
        action_id: string | null;
      }>;

    console.log(`[shipping-worker] Found ${eligibleRecords.length} unshipped records`);

    // Process each eligible trigger/action pair
    for (const trigger of eligibleRecords) {
      try {
        const tar = buildTARSequence(db, trigger, trigger.action_id);
        if (trigger.action_id) {
          const claimed = db
            .prepare(`
              UPDATE actions
              SET status = 'PROCESSING', updated_at = CURRENT_TIMESTAMP
              WHERE id = ?
                AND status IN ('PENDING', 'FAILED')
            `)
            .run(trigger.action_id);

          if (claimed.changes !== 1) {
            continue;
          }
        }

        const statusCode = await driver.ship(tar);

        if (statusCode >= 200 && statusCode < 300) {
          db.transaction(() => {
            if (trigger.action_id) {
              db.prepare(`
                UPDATE actions
                SET status = 'SHIPPED', updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
              `).run(trigger.action_id);
            }
            const outstandingAction = trigger.action_id
              ? db.prepare(`
                  SELECT id
                  FROM actions
                  WHERE transaction_id = ?
                    AND status != 'SHIPPED'
                  LIMIT 1
                `).get(trigger.id)
              : undefined;

            if (!outstandingAction) {
              db.prepare(`
                UPDATE triggers
                SET shipped_to_core_at = CURRENT_TIMESTAMP
                WHERE id = ?
              `).run(trigger.id);
            }
          })();

          console.log(`[shipping-worker] Successfully shipped trigger ${trigger.id}`);
        } else {
          if (trigger.action_id) {
            db.prepare(`
              UPDATE actions
              SET status = 'FAILED', updated_at = CURRENT_TIMESTAMP
              WHERE id = ?
            `).run(trigger.action_id);
          }
          console.error(`[shipping-worker] Failed to ship trigger ${trigger.id}: HTTP ${statusCode}`);
        }
      } catch (error) {
        if (trigger.action_id) {
          db.prepare(`
            UPDATE actions
            SET status = 'FAILED', updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `).run(trigger.action_id);
        }
        console.error(`[shipping-worker] Error shipping trigger ${trigger.id}:`, error);
        // Continue processing other triggers
      }
    }

    db.close();
    console.log('[shipping-worker] Shipping worker completed');
  } catch (error) {
    console.error('[shipping-worker] Fatal error in shipping worker:', error);
    throw error;
  }
}

/**
 * Construct a TAR sequence from a trigger and its linked actions/results
 */
function buildTARSequence(
  db: Database.Database,
  trigger: {
    id: string;
    source_system: string;
    event_type: string;
    raw_payload: string;
  },
  actionId: string | null
): TARSequence {
  // Parse raw payload
  let rawPayload: unknown;
  try {
    rawPayload = JSON.parse(trigger.raw_payload);
  } catch {
    rawPayload = trigger.raw_payload;
  }

  // Fetch linked actions
  const actions = (actionId
    ? db.prepare(`
        SELECT id, action_type, status, raw_payload
        FROM actions
        WHERE transaction_id = ? AND id = ?
        ORDER BY created_at
      `).all(trigger.id, actionId)
    : []) as Array<{
      id: string;
      action_type: string;
      status: string;
      raw_payload: string | null;
    }>;

  // For each action, fetch its result
  const tarActions: TARAction[] = actions.map((action) => {
    const result = db
      .prepare(`
        SELECT id, status, message, raw_payload
        FROM results
        WHERE action_id = ?
        LIMIT 1
      `)
      .get(action.id) as {
        id: string;
        status: string;
        message: string | null;
        raw_payload: string | null;
      } | undefined;

    let actionRawPayload: unknown;
    try {
      actionRawPayload = action.raw_payload ? JSON.parse(action.raw_payload) : undefined;
    } catch {
      actionRawPayload = action.raw_payload;
    }

    let resultRawPayload: unknown;
    if (result) {
      try {
        resultRawPayload = result.raw_payload ? JSON.parse(result.raw_payload) : undefined;
      } catch {
        resultRawPayload = result.raw_payload;
      }
    }

    return {
      actionId: action.id,
      actionType: action.action_type,
      status: action.status,
      rawPayload: actionRawPayload,
      resultId: result?.id,
      resultStatus: result?.status,
      resultMessage: result?.message || undefined,
      resultPayload: resultRawPayload,
    };
  });

  return {
    triggerId: trigger.id,
    sourceSystem: trigger.source_system,
    eventType: trigger.event_type,
    rawPayload,
    actions: tarActions,
  };
}

// Export for direct execution and testing
export { runShippingWorker };

// When run as a Bree worker, execute the worker function
if (parentPort) {
  runShippingWorker().catch((error) => {
    console.error('[shipping-worker] Unhandled error:', error);
    process.exit(1);
  });
}

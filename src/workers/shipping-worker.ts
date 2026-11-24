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
import { parentPort, workerData } from 'worker_threads';
import { z } from 'zod';
import { MCPRPCDriver, TARSequence, TARAction } from './shipping-drivers/mcp-rpc.js';
import { config } from '../env.js';
import { recordWorkerFailureBestEffort } from './worker-failure.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface WorkerData {
  dbPath: string;
  shippingUrl: string;
  shippingSecret?: string;
  shippingIntervalMs: number;
  stuckThresholdSeconds?: number;
}

const shippingWorkerDataSchema = z.object({
  dbPath: z.string().min(1),
  shippingUrl: z.url(),
  shippingSecret: z.string().min(1).optional(),
  shippingIntervalMs: z.number().int().positive(),
  stuckThresholdSeconds: z.number().int().positive().optional(),
});

/**
 * Main worker function executed by Bree
 * 
 * This function is called on each interval and receives worker data.
 */
async function runShippingWorker(configData?: WorkerData): Promise<void> {
  let db: Database.Database | undefined;
  try {
    console.log('[shipping-worker] Starting shipping worker');

    // Use provided config or fallback to environment config
    const shippingUrl = configData?.shippingUrl || config.shippingUrl || 'http://localhost:3000';
    const shippingSecret = configData?.shippingSecret || config.shippingSecret;
    const dbPath = configData?.dbPath || path.join(__dirname, '../../.data/core-fallback.db');

    // Open database connection
    const database = new Database(dbPath);
    db = database;
    database.pragma('journal_mode = WAL');
    database.pragma('busy_timeout = 5000');

    // Initialize driver
    const driver = new MCPRPCDriver({
      url: shippingUrl,
      secret: shippingSecret,
      timeoutMs: 10000,
    });

    const stuckThresholdSeconds = configData?.stuckThresholdSeconds ?? config.stuckThresholdSeconds;
    const stuckActions = database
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

    // Only processed Triggers are eligible: pending Triggers may still gain Actions.
    const eligibleRecords = database
      .prepare(`
        SELECT t.id, t.source_system, t.event_type, t.raw_payload
        FROM triggers t
        WHERE t.shipped_to_core_at IS NULL
          AND t.status = 'processed'
          AND (
            NOT EXISTS (SELECT 1 FROM actions a WHERE a.transaction_id = t.id)
            OR EXISTS (
              SELECT 1 FROM actions a
              WHERE a.transaction_id = t.id AND a.status IN ('PENDING', 'FAILED')
            )
          )
        ORDER BY t.created_at
        LIMIT 100
      `)
      .all() as Array<{
        id: string;
        source_system: string;
        event_type: string;
        raw_payload: string;
      }>;

    console.log(`[shipping-worker] Found ${eligibleRecords.length} unshipped records`);

    // Process each eligible trigger with all of its outstanding actions
    for (const trigger of eligibleRecords) {
      let claimedActionIds: string[] = [];
      try {
        const claimed = claimOutstandingActions(database, trigger.id);
        if (claimed === null) {
          continue;
        }
        claimedActionIds = claimed;

        const tar = buildTARSequence(database, trigger, claimedActionIds);
        const statusCode = await driver.ship(tar);

        if (statusCode >= 200 && statusCode < 300) {
          database.transaction(() => {
            for (const actionId of claimedActionIds) {
              database.prepare(`
                UPDATE actions
                SET status = 'SHIPPED', updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
              `).run(actionId);
            }
            const outstandingAction = database
              .prepare(`
                SELECT id
                FROM actions
                WHERE transaction_id = ?
                  AND status != 'SHIPPED'
                LIMIT 1
              `)
              .get(trigger.id);

            if (!outstandingAction) {
              database.prepare(`
                UPDATE triggers
                SET shipped_to_core_at = CURRENT_TIMESTAMP
                WHERE id = ?
              `).run(trigger.id);
            }
          })();

          console.log(`[shipping-worker] Successfully shipped trigger ${trigger.id}`);
        } else {
          markActionsFailed(database, claimedActionIds);
          console.error(`[shipping-worker] Failed to ship trigger ${trigger.id}: HTTP ${statusCode}`);
        }
      } catch (error) {
        markActionsFailed(database, claimedActionIds);
        console.error(`[shipping-worker] Error shipping trigger ${trigger.id}:`, error);
        // Continue processing other triggers
      }
    }


    console.log('[shipping-worker] Shipping worker completed');
  } catch (error) {
    console.error('[shipping-worker] Fatal error in shipping worker:', error);
    if (db) {
      recordWorkerFailureBestEffort(db, 'shipping', error);
    }
    throw error;
  } finally {
    db?.close();
  }
}

/**
 * Claims a Trigger's outstanding Actions (PENDING or FAILED) as PROCESSING.
 * Returns the claimed Action IDs, or null when the Trigger has Actions but none
 * remain to ship (another run has already handled them).
 */
function claimOutstandingActions(db: Database.Database, transactionId: string): string[] | null {
  return db.transaction((): string[] | null => {
    const totalActions = db
      .prepare('SELECT COUNT(*) AS count FROM actions WHERE transaction_id = ?')
      .get(transactionId) as { count: number };

    const outstanding = db
      .prepare(`
        SELECT id FROM actions
        WHERE transaction_id = ? AND status IN ('PENDING', 'FAILED')
        ORDER BY action_index
      `)
      .all(transactionId) as Array<{ id: string }>;

    if (totalActions.count > 0 && outstanding.length === 0) {
      return null;
    }

    for (const action of outstanding) {
      db.prepare(`
        UPDATE actions
        SET status = 'PROCESSING', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(action.id);
    }

    return outstanding.map((action) => action.id);
  })();
}

function markActionsFailed(db: Database.Database, actionIds: string[]): void {
  for (const actionId of actionIds) {
    db.prepare(`
      UPDATE actions
      SET status = 'FAILED', updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(actionId);
  }
}

/**
 * Construct a TAR sequence from a trigger and the given actions/results
 */
function buildTARSequence(
  db: Database.Database,
  trigger: {
    id: string;
    source_system: string;
    event_type: string;
    raw_payload: string;
  },
  actionIds: string[]
): TARSequence {
  // Parse raw payload
  let rawPayload: unknown;
  try {
    rawPayload = JSON.parse(trigger.raw_payload);
  } catch {
    rawPayload = trigger.raw_payload;
  }

  // Fetch linked actions
  const actions = actionIds.length === 0
    ? []
    : (db.prepare(`
        SELECT id, action_index, target_system, status, transformed_payload
        FROM actions
        WHERE transaction_id = ? AND id IN (${actionIds.map(() => '?').join(', ')})
        ORDER BY action_index
      `).all(trigger.id, ...actionIds) as Array<{
        id: string;
        action_index: number;
        target_system: string | null;
        status: string;
        transformed_payload: string | null;
      }>);

  // Results are keyed by (transaction_id, action_index), not action_id
  const tarActions: TARAction[] = actions.map((action) => {
    const result = db
      .prepare(`
        SELECT id, status, message, http_status, response_payload
        FROM results
        WHERE transaction_id = ? AND action_index = ?
        LIMIT 1
      `)
      .get(trigger.id, action.action_index) as {
        id: string;
        status: string;
        message: string | null;
        http_status: number | null;
        response_payload: string | null;
      } | undefined;

    let actionRawPayload: unknown;
    try {
      actionRawPayload = action.transformed_payload ? JSON.parse(action.transformed_payload) : undefined;
    } catch {
      actionRawPayload = action.transformed_payload;
    }

    let resultRawPayload: unknown;
    if (result) {
      try {
        resultRawPayload = result.response_payload ? JSON.parse(result.response_payload) : undefined;
      } catch {
        resultRawPayload = result.response_payload;
      }
    }

    return {
      actionId: action.id,
      actionIndex: action.action_index,
      targetSystem: action.target_system ?? 'legacy',
      status: action.status,
      rawPayload: actionRawPayload,
      resultId: result?.id,
      resultHttpStatus: result?.http_status,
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
  Promise.resolve()
    .then(() => runShippingWorker(
      shippingWorkerDataSchema.parse(workerData),
    ))
    .catch((error) => {
    console.error('[shipping-worker] Unhandled error:', error);
  });
}

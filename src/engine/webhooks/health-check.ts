// SPDX-License-Identifier: Apache-2.0
/**
 * Health Check
 * 
 * Health reporting for observability.
 * Independent of webhook flow; extendible for future health signals.
 */

import {
  checkAppPersistenceHealth,
  type AppPersistence,
  type DatabaseConnection,
} from '../persistence/database.js';

export interface SyncHealth {
  schedules: Array<{
    processName: string;
    enabled: boolean;
    nextDueAt: string;
    activeRunId: string | null;
    leaseOwner: string | null;
    leaseExpiresAt: string | null;
  }>;
  activeRuns: Array<{
    id: string;
    processName: string;
    phase: string;
    attempts: number;
    leaseOwner: string | null;
    leaseExpiresAt: string | null;
    updatedAt: string;
  }>;
  snapshots: {
    success: number;
    incomplete: number;
    records: number;
  };
  actions: {
    pending: number;
    processing: number;
    success: number;
    failed: number;
    retryPending: number;
    ambiguous: number;
    superseded: number;
  };
  oldestReviewCase: {
    id: string;
    syncRunId: string;
    source: 'NORMAL_SYNC' | 'BOOTSTRAP';
    reason: string;
    createdAt: string;
  } | null;
}

export interface HealthStatus {
  status: 'healthy' | 'degraded' | 'unhealthy';
  details: {
    appDatabase?: boolean;
    sqlite?: boolean;
    syncObservability?: boolean;
  };
  sync?: SyncHealth;
  timestamp: string;
}

export class HealthCheck {
  constructor(private db: AppPersistence) {}

  /**
   * Check the health of critical systems.
   * 
   * @returns HealthStatus with overall status and details
   */
  check(): HealthStatus {
    const details: HealthStatus['details'] = {};
    let sync: SyncHealth | undefined;
    const driver = (this.db as { driver?: string }).driver;
    const reportsSqlite = driver !== 'postgres'
      && driver !== 'mysql'
      && driver !== 'mariadb';

    try {
      checkAppPersistenceHealth(this.db);
      details.appDatabase = true;
      details.sqlite = reportsSqlite ? true : undefined;
    } catch {
      details.appDatabase = false;
      details.sqlite = reportsSqlite ? false : undefined;
    }
    if (details.appDatabase === true) {
      try {
        sync = this.readSyncHealth();
        details.syncObservability = true;
      } catch {
        details.syncObservability = false;
      }
    }

    // Determine overall status
    const allHealthy = Object.values(details).every(v => v === true);
    const anyUnhealthy = Object.values(details).some(v => v === false);

    return {
      status: allHealthy ? 'healthy' : anyUnhealthy ? 'unhealthy' : 'degraded',
      details,
      ...(sync === undefined ? {} : { sync }),
      timestamp: new Date().toISOString(),
    };
  }

  private readSyncHealth(): SyncHealth {
    const db = this.db as DatabaseConnection;
    const scheduleRows = db.prepare(`
      SELECT process_name, enabled, next_due_at, active_run_id,
             lease_owner, lease_expires_at
      FROM sync_schedules
      ORDER BY process_name
    `).all() as Array<{
      process_name: string;
      enabled: number;
      next_due_at: string;
      active_run_id: string | null;
      lease_owner: string | null;
      lease_expires_at: string | null;
    }>;
    const activeRunRows = db.prepare(`
      SELECT id, process_name, phase, attempts, lease_owner,
             lease_expires_at, updated_at
      FROM sync_runs
      WHERE completed_at IS NULL
      ORDER BY created_at
    `).all() as Array<{
      id: string;
      process_name: string;
      phase: string;
      attempts: number;
      lease_owner: string | null;
      lease_expires_at: string | null;
      updated_at: string;
    }>;
    const snapshot = db.prepare(`
      SELECT
        SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS success,
        SUM(CASE WHEN status <> 'SUCCESS' THEN 1 ELSE 0 END) AS incomplete,
        COALESCE(SUM(record_count), 0) AS records
      FROM polling_runs
    `).get() as {
      success: number | null;
      incomplete: number | null;
      records: number | null;
    };
    const actionRows = db.prepare(`
      SELECT status, COUNT(*) AS count
      FROM actions
      GROUP BY status
    `).all() as Array<{ status: string; count: number }>;
    const result = db.prepare(`
      SELECT
        SUM(CASE WHEN status = 'RETRY_PENDING' THEN 1 ELSE 0 END)
          AS retry_pending
      FROM results
    `).get() as {
      retry_pending: number | null;
    };
    const ambiguous = db.prepare(`
      SELECT COUNT(DISTINCT action_id) AS count
      FROM action_delivery_attempts
      WHERE ambiguous = 1
    `).get() as { count: number };
    const actionCounts = Object.fromEntries(
      actionRows.map(({ status, count }) => [status, count]),
    );
    const oldestReview = db.prepare(`
      SELECT id, sync_run_id, source, reason, created_at
      FROM (
        SELECT id, sync_run_id, 'NORMAL_SYNC' AS source,
               reconciliation_state AS reason, created_at
        FROM sync_logs
        WHERE reconciliation_state = 'PENDING_MANUAL_REVIEW'
        UNION ALL
        SELECT review.id, bootstrap.sync_run_id, 'BOOTSTRAP' AS source,
               review.reason, review.created_at
        FROM sync_bootstrap_review_cases AS review
        INNER JOIN sync_bootstrap_runs AS bootstrap
          ON bootstrap.id = review.bootstrap_run_id
        WHERE review.state = 'OPEN'
      )
      ORDER BY created_at
      LIMIT 1
    `).get() as {
      id: string;
      sync_run_id: string;
      source: 'NORMAL_SYNC' | 'BOOTSTRAP';
      reason: string;
      created_at: string;
    } | undefined;

    return {
      schedules: scheduleRows.map((row) => ({
        processName: row.process_name,
        enabled: row.enabled === 1,
        nextDueAt: row.next_due_at,
        activeRunId: row.active_run_id,
        leaseOwner: row.lease_owner,
        leaseExpiresAt: row.lease_expires_at,
      })),
      activeRuns: activeRunRows.map((row) => ({
        id: row.id,
        processName: row.process_name,
        phase: row.phase,
        attempts: row.attempts,
        leaseOwner: row.lease_owner,
        leaseExpiresAt: row.lease_expires_at,
        updatedAt: row.updated_at,
      })),
      snapshots: {
        success: snapshot.success ?? 0,
        incomplete: snapshot.incomplete ?? 0,
        records: snapshot.records ?? 0,
      },
      actions: {
        pending: actionCounts.PENDING ?? 0,
        processing: actionCounts.PROCESSING ?? 0,
        success: actionCounts.SUCCESS ?? 0,
        failed: actionCounts.FAILED ?? 0,
        retryPending: result.retry_pending ?? 0,
        ambiguous: ambiguous.count,
        superseded: actionCounts.SUPERSEDED ?? 0,
      },
      oldestReviewCase: oldestReview === undefined
        ? null
        : {
            id: oldestReview.id,
            syncRunId: oldestReview.sync_run_id,
            source: oldestReview.source,
            reason: oldestReview.reason,
            createdAt: oldestReview.created_at,
          },
    };
  }
}

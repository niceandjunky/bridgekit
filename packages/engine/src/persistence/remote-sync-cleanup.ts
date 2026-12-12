// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
} from '../contracts/entity-persistence.js';
import type {
  RemoteAppPersistenceExecutionHost,
} from './remote-app-persistence-execution-contract.js';
import {
  selectEngineSyncRunRetentionIds,
  selectEngineSyncSnapshotRetentionIds,
  type EngineRetentionSelection,
} from './engine-retention.js';
import {
  classifyEngineSyncHistory,
  engineSyncHistoryFact,
} from './engine-sync-lifecycle.js';

type Execute = <Row extends Record<string, unknown>>(
  database: AsyncEntityPersistenceDatabase,
  sql: string,
  parameters?: readonly unknown[],
) => Promise<{ rows: Row[]; affectedRows: number }>;

export async function deleteExpiredRemoteSyncRecords(
  host: RemoteAppPersistenceExecutionHost,
  selection: EngineRetentionSelection,
  retentionWindowPredicate: string,
  expiredExpression: string,
  tableExistsSql: string,
  execute: Execute,
): Promise<number> {
  return host.transaction(async (database) => {
    const tableExists = (await execute<{
      table_exists: boolean | number | string;
    }>(database, tableExistsSql)).rows[0]?.table_exists;
    const desiredProjectionReference = (
      tableExists === true || Number(tableExists) === 1
    )
      ? `EXISTS (
          SELECT 1
          FROM desired_projections
          WHERE desired_projections.polling_run_id = candidate.id
        )
      `
      : '0';
    const snapshotCandidateRows = (await execute<{
      id: string;
      expired: boolean | number | string | null;
      isRunning: boolean | number | string | null;
      hasNewerSuccessfulSnapshot: boolean | number | string | null;
      hasPendingDelivery: boolean | number | string | null;
      hasActiveRun: boolean | number | string | null;
      hasOpenReview: boolean | number | string | null;
      hasBootstrapEvidence: boolean | number | string | null;
      hasFailedBootstrap: boolean | number | string | null;
      hasOpenBootstrapReview: boolean | number | string | null;
      hasActiveSchedule: boolean | number | string | null;
      hasDesiredProjectionReference: boolean | number | string | null;
    }
    >(
      database,
      `
        SELECT
          candidate.id,
          ${expiredExpression} AS expired,
          candidate.status = 'RUNNING' AS isRunning,
          EXISTS (
            SELECT 1
            FROM polling_runs AS latest
            WHERE latest.system_id = candidate.system_id
              AND (
                latest.entity_id = candidate.entity_id
                OR (
                  latest.entity_id IS NULL
                  AND candidate.entity_id IS NULL
                )
              )
              AND latest.status = 'SUCCESS'
              AND (
                latest.completed_at > candidate.completed_at
                OR (
                  latest.completed_at = candidate.completed_at
                  AND latest.id > candidate.id
                )
              )
          ) AS hasNewerSuccessfulSnapshot,
          EXISTS (
            SELECT 1
            FROM sync_runs
            INNER JOIN actions
              ON actions.transaction_id = sync_runs.trigger_id
            WHERE sync_runs.id = candidate.sync_run_id
              AND actions.status IN ('PENDING', 'PROCESSING')
          ) AS hasPendingDelivery,
          EXISTS (
            SELECT 1
            FROM sync_runs
            WHERE sync_runs.id = candidate.sync_run_id
              AND sync_runs.completed_at IS NULL
          ) AS hasActiveRun,
          EXISTS (
            SELECT 1
            FROM sync_logs
            WHERE sync_logs.polling_run_id = candidate.id
              AND sync_logs.reconciliation_state = 'PENDING_MANUAL_REVIEW'
          ) AS hasOpenReview,
          EXISTS (
            SELECT 1
            FROM sync_bootstrap_runs
            WHERE (
              sync_bootstrap_runs.source_polling_run_id = candidate.id
              OR sync_bootstrap_runs.target_polling_run_id = candidate.id
            )
            AND sync_bootstrap_runs.status IN (
              'BOOTSTRAPPING',
              'AWAITING_REVIEW',
              'AWAITING_ACTIVATION',
              'SUCCESS'
            )
          ) AS hasBootstrapEvidence,
          EXISTS (
            SELECT 1
            FROM sync_bootstrap_runs
            WHERE (
              sync_bootstrap_runs.source_polling_run_id = candidate.id
              OR sync_bootstrap_runs.target_polling_run_id = candidate.id
            )
              AND sync_bootstrap_runs.status = 'FAILED'
          ) AS hasFailedBootstrap,
          EXISTS (
            SELECT 1
            FROM sync_bootstrap_runs
            INNER JOIN sync_bootstrap_review_cases
              ON sync_bootstrap_review_cases.bootstrap_run_id =
                sync_bootstrap_runs.id
            WHERE (
              sync_bootstrap_runs.source_polling_run_id = candidate.id
              OR sync_bootstrap_runs.target_polling_run_id = candidate.id
            )
            AND sync_bootstrap_review_cases.state = 'OPEN'
            AND sync_bootstrap_review_cases.snapshot_status = 'CURRENT'
          ) AS hasOpenBootstrapReview,
          EXISTS (
            SELECT 1
            FROM sync_schedules
            INNER JOIN sync_runs
              ON sync_runs.id = sync_schedules.active_run_id
            WHERE sync_runs.id = candidate.sync_run_id
          ) AS hasActiveSchedule,
          ${desiredProjectionReference} AS hasDesiredProjectionReference
        FROM polling_runs AS candidate
        WHERE ${retentionWindowPredicate}
      `,
      [selection.cutoffAt, selection.cutoffAt],
    )).rows;
    const snapshotCandidates = snapshotCandidateRows.map((candidate) => ({
      id: candidate.id,
      expired: candidate.expired,
      hasNewerSuccessfulSnapshot: engineSyncHistoryFact(
        candidate,
        'hasNewerSuccessfulSnapshot',
      ),
      syncHistory: classifyEngineSyncHistory({
        current:
          engineSyncHistoryFact(candidate, 'isRunning') ||
          engineSyncHistoryFact(candidate, 'hasActiveRun') ||
          engineSyncHistoryFact(candidate, 'hasActiveSchedule') ||
          engineSyncHistoryFact(
            candidate,
            'hasDesiredProjectionReference',
          ),
        failedRecoverable:
          engineSyncHistoryFact(candidate, 'hasPendingDelivery') ||
          engineSyncHistoryFact(candidate, 'hasFailedBootstrap'),
        historical: engineSyncHistoryFact(
          candidate,
          'hasNewerSuccessfulSnapshot',
        ),
        activeReview:
          engineSyncHistoryFact(candidate, 'hasOpenReview') ||
          engineSyncHistoryFact(candidate, 'hasOpenBootstrapReview'),
        activating:
          engineSyncHistoryFact(candidate, 'hasBootstrapEvidence'),
      }),
    }));
    const pollingRunIds =
      selectEngineSyncSnapshotRetentionIds(snapshotCandidates);

    let deletedLogs = 0;
    let deletedSnapshots = 0;
    for (let offset = 0; offset < pollingRunIds.length; offset += 500) {
      const batch = pollingRunIds.slice(offset, offset + 500);
      const placeholders = batch.map(() => '?').join(', ');
      deletedLogs += (await execute(
        database,
        `DELETE FROM sync_logs
         WHERE polling_run_id IN (${placeholders})`,
        batch,
      )).affectedRows;
      deletedSnapshots += (await execute(
        database,
        `DELETE FROM polling_runs
         WHERE id IN (${placeholders})`,
        batch,
      )).affectedRows;
    }

    const runCandidateRows = (await execute<{
      id: string;
      expired: boolean | number | string | null;
      hasActiveSchedule: boolean | number | string | null;
      hasSnapshot: boolean | number | string | null;
      hasPendingDelivery: boolean | number | string | null;
      hasBootstrapEvidence: boolean | number | string | null;
      hasFailedBootstrap: boolean | number | string | null;
    }>(
      database,
      `
        SELECT
          candidate.id,
          ${expiredExpression} AS expired,
          EXISTS (
            SELECT 1
            FROM sync_schedules
            WHERE sync_schedules.active_run_id = candidate.id
          ) AS hasActiveSchedule,
          EXISTS (
            SELECT 1
            FROM polling_runs
            WHERE polling_runs.sync_run_id = candidate.id
          ) AS hasSnapshot,
          EXISTS (
            SELECT 1
            FROM actions
            WHERE actions.transaction_id = candidate.trigger_id
              AND actions.status IN ('PENDING', 'PROCESSING')
          ) AS hasPendingDelivery,
          EXISTS (
            SELECT 1
            FROM sync_bootstrap_runs
            WHERE sync_bootstrap_runs.sync_run_id = candidate.id
          ) AS hasBootstrapEvidence,
          EXISTS (
            SELECT 1
            FROM sync_bootstrap_runs
            WHERE sync_bootstrap_runs.sync_run_id = candidate.id
              AND sync_bootstrap_runs.status = 'FAILED'
          ) AS hasFailedBootstrap
        FROM sync_runs AS candidate
        WHERE ${retentionWindowPredicate}
      `,
      [selection.cutoffAt, selection.cutoffAt],
    )).rows;
    const runCandidates = runCandidateRows.map((candidate) => ({
      id: candidate.id,
      expired: candidate.expired,
      syncHistory: classifyEngineSyncHistory({
        current:
          engineSyncHistoryFact(candidate, 'hasActiveSchedule') ||
          engineSyncHistoryFact(candidate, 'hasSnapshot'),
        failedRecoverable:
          engineSyncHistoryFact(candidate, 'hasPendingDelivery') ||
          engineSyncHistoryFact(candidate, 'hasFailedBootstrap'),
        activating:
          engineSyncHistoryFact(candidate, 'hasBootstrapEvidence') &&
          !engineSyncHistoryFact(candidate, 'hasFailedBootstrap'),
        historical:
          !engineSyncHistoryFact(candidate, 'hasActiveSchedule') &&
          !engineSyncHistoryFact(candidate, 'hasSnapshot') &&
          !engineSyncHistoryFact(candidate, 'hasPendingDelivery') &&
          !engineSyncHistoryFact(candidate, 'hasBootstrapEvidence'),
      }),
    }));
    const runIds = selectEngineSyncRunRetentionIds(runCandidates);
    let deletedRuns = 0;
    for (let offset = 0; offset < runIds.length; offset += 500) {
      const batch = runIds.slice(offset, offset + 500);
      const placeholders = batch.map(() => '?').join(', ');
      deletedRuns += (await execute(
        database,
        `DELETE FROM sync_runs
         WHERE id IN (${placeholders})`,
        batch,
      )).affectedRows;
    }
    return deletedLogs + deletedSnapshots + deletedRuns;
  });
}

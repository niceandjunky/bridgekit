// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
} from '../contracts/entity-persistence.js';
import type {
  RemoteAppPersistenceExecutionHost,
} from './remote-app-persistence-execution-contract.js';

type Execute = <Row extends Record<string, unknown>>(
  database: AsyncEntityPersistenceDatabase,
  sql: string,
  parameters?: readonly unknown[],
) => Promise<{ rows: Row[]; affectedRows: number }>;

export async function deleteExpiredRemoteSyncRecords(
  host: RemoteAppPersistenceExecutionHost,
  retentionDays: number,
  retentionPredicate: string,
  tableExistsSql: string,
  execute: Execute,
): Promise<number> {
  return host.transaction(async (database) => {
    const tableExists = (await execute<{
      table_exists: boolean | number | string;
    }>(database, tableExistsSql)).rows[0]?.table_exists;
    const desiredProjectionGuard = (
      tableExists === true || Number(tableExists) === 1
    )
      ? `
        AND NOT EXISTS (
          SELECT 1
          FROM desired_projections
          WHERE desired_projections.polling_run_id = candidate.id
        )
      `
      : '';
    const pollingRunIds = (await execute<{ id: string }>(
      database,
      `
        SELECT DISTINCT candidate.id
        FROM polling_runs AS candidate
        WHERE ${retentionPredicate}
          AND candidate.status <> 'RUNNING'
          AND EXISTS (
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
          )
          AND NOT EXISTS (
            SELECT 1
            FROM sync_runs
            INNER JOIN actions
              ON actions.transaction_id = sync_runs.trigger_id
            WHERE sync_runs.id = candidate.sync_run_id
              AND actions.status IN ('PENDING', 'PROCESSING')
          )
          AND NOT EXISTS (
            SELECT 1
            FROM sync_logs
            WHERE sync_logs.polling_run_id = candidate.id
              AND sync_logs.reconciliation_state = 'PENDING_MANUAL_REVIEW'
          )
          AND NOT EXISTS (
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
          )
          AND NOT EXISTS (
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
          )
          AND NOT EXISTS (
            SELECT 1
            FROM sync_schedules
            INNER JOIN sync_runs
              ON sync_runs.id = sync_schedules.active_run_id
            WHERE sync_runs.id = candidate.sync_run_id
          )
          ${desiredProjectionGuard}
      `,
      [retentionDays],
    )).rows.map(({ id }) => id);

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

    const deletedRuns = (await execute(
      database,
      `
        DELETE FROM sync_runs
        WHERE ${retentionPredicate.replaceAll('candidate.', 'sync_runs.')}
          AND NOT EXISTS (
            SELECT 1
            FROM sync_schedules
            WHERE sync_schedules.active_run_id = sync_runs.id
          )
          AND NOT EXISTS (
            SELECT 1
            FROM polling_runs
            WHERE polling_runs.sync_run_id = sync_runs.id
          )
          AND NOT EXISTS (
            SELECT 1
            FROM actions
            WHERE actions.transaction_id = sync_runs.trigger_id
              AND actions.status IN ('PENDING', 'PROCESSING')
          )
          AND NOT EXISTS (
            SELECT 1
            FROM sync_bootstrap_runs
            WHERE sync_bootstrap_runs.sync_run_id = sync_runs.id
          )
      `,
      [retentionDays],
    )).affectedRows;
    return deletedLogs + deletedSnapshots + deletedRuns;
  });
}

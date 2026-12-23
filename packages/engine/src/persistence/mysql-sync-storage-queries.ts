// SPDX-License-Identifier: Apache-2.0
import {
  postgresSyncStorageSql,
} from './postgres-sync-storage-queries.js';
import type {
  RemoteSyncStorageOperation,
} from './remote-sync-storage-operation.js';

const mysqlSyncStorageQueries = {
  registerSyncScheduleStorage: `
    INSERT INTO sync_schedules (
      process_name, source_system, event_type, bootstrap_policy, recurrence,
      time_zone, enabled, next_due_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE process_name = process_name
  `,
    upsertSyncAction: `
          INSERT INTO actions (
            id, transaction_id, action_index, target_system,
            transformed_payload, status, idempotency_key, operation,
            target_id, mapping_intent, dependency_action_indexes
          ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE
            target_system = VALUES(target_system),
            transformed_payload = VALUES(transformed_payload),
            status = VALUES(status),
            idempotency_key = VALUES(idempotency_key),
            operation = VALUES(operation),
            target_id = VALUES(target_id),
            mapping_intent = VALUES(mapping_intent),
            dependency_action_indexes = VALUES(dependency_action_indexes),
            updated_at = CURRENT_TIMESTAMP
        `,
  insertDesireObservationsOnConflict: `
          INSERT INTO desire_observations (
            entity_id, internal_id, source_system_id, source_external_id,
            target_system_id, source_version_kind, source_version, observed_at,
            complete_snapshot, desired_signature, generation
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
          ON DUPLICATE KEY UPDATE entity_id = entity_id
        `,
    insertEntitiesOnConflict: `
      INSERT INTO entities (id, name, zod_schema)
      VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE id = id
    `,
  upsertReconciliationMapping: `
        INSERT INTO mappings (
          id, entity_id, system_id, internal_id, external_id,
          identifier, state
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE identifier = VALUES(identifier),
          state = CASE
            WHEN mappings.state = 'MAPPED' THEN mappings.state
            ELSE VALUES(state)
          END,
          updated_at = CURRENT_TIMESTAMP
      `,
    insertPollingRunsOnConflict: `
      INSERT INTO polling_runs (
        id, system_id, entity_id, record_count, status
      ) VALUES (?, ?, ?, 0, 'RUNNING')
      ON DUPLICATE KEY UPDATE id = id
    `,
  stagePollingPage: `
    INSERT INTO polling_pages (
      polling_run_id, page_index, checkpoint_before, checkpoint_after,
      records
    ) VALUES (?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      checkpoint_before = VALUES(checkpoint_before),
      checkpoint_after = VALUES(checkpoint_after),
      records = VALUES(records)
  `,
    failIncompleteReconciliationRun: `
        INSERT INTO reconciliation_runs (
          id, source_system_id, target_system_id, entity_id,
          status, completed_at, policy_satisfied, status_message
        ) VALUES (?, ?, ?, ?, 'PARTIAL', CURRENT_TIMESTAMP, 0, ?)
        ON DUPLICATE KEY UPDATE status = 'PARTIAL',
          completed_at = CURRENT_TIMESTAMP, policy_satisfied = 0,
          status_message = VALUES(status_message)
      `,
  insertSyncBootstrapReviewCasesOnConflict: `
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, evidence, proposal, outcome,
            required_for_activation, snapshot_status, state,
            decision, decision_reason, reviewer, decided_at,
            approved_source_polling_run_id,
            approved_target_polling_run_id, approval_valid
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CURRENT', ?, ?, ?, ?, ?, ?, ?, ?
          )
          ON DUPLICATE KEY UPDATE reason = VALUES(reason),
            candidate_ids = VALUES(candidate_ids),
            evidence = VALUES(evidence), proposal = VALUES(proposal),
            outcome = VALUES(outcome),
            required_for_activation = VALUES(required_for_activation),
            snapshot_status = 'CURRENT', state = VALUES(state),
            decision = VALUES(decision),
            decision_reason = VALUES(decision_reason),
            reviewer = VALUES(reviewer), decided_at = VALUES(decided_at),
            approved_source_polling_run_id =
              VALUES(approved_source_polling_run_id),
            approved_target_polling_run_id =
              VALUES(approved_target_polling_run_id),
            approval_valid = VALUES(approval_valid),
            updated_at = CURRENT_TIMESTAMP
        `,
  insertSyncBootstrapRunsOnConflict: `
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id,
            entity_id, sync_run_id, status, schedule_was_enabled
          ) VALUES (?, ?, ?, ?, ?, ?, 'BOOTSTRAPPING', ?)
          ON DUPLICATE KEY UPDATE
            process_name = VALUES(process_name),
            source_system_id = VALUES(source_system_id),
            target_system_id = VALUES(target_system_id),
            entity_id = VALUES(entity_id),
            sync_run_id = VALUES(sync_run_id),
            status = 'BOOTSTRAPPING',
            report = NULL, error_message = NULL, completed_at = NULL,
            schedule_was_enabled = COALESCE(
              sync_bootstrap_runs.schedule_was_enabled,
              VALUES(schedule_was_enabled)
            )
        `,
  insertSyncLogsOnConflict: `
        INSERT INTO sync_logs (
          id, system_id, entity_id, external_id, identifier, payload,
          identity_projection, transfer_projection, source_representation,
          observation_metadata, sync_run_id, polling_run_id,
          source_version_kind, source_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE system_id = system_id
      `,
  insertSystemsOnConflict: `
      INSERT INTO systems (id, name, type, enabled)
      VALUES (?, ?, ?, 1) ON DUPLICATE KEY UPDATE id = id
    `,
  recordProcessedSyncTrigger: `
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, status
      ) VALUES (?, ?, ?, ?, ?, 'processed')
      ON DUPLICATE KEY UPDATE
        raw_payload = VALUES(raw_payload), status = 'processed'
    `,
  upsertSyncProcessTrigger: `
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload
        ) VALUES (?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE raw_payload = VALUES(raw_payload)
      `,
    updateSyncRunsSetPhaseByIdAndLeaseOwner: `
    UPDATE sync_runs
    SET phase = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND lease_owner = ? AND completed_at IS NULL
      AND (? IS NULL OR lease_expires_at > ?)
  `,
  releaseSyncOccurrenceStorage: `
    UPDATE sync_runs
    SET phase = 'PENDING_POLL',
        error_message = ?,
        lease_owner = NULL,
        lease_expires_at = NULL,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
      AND completed_at IS NULL
      AND lease_owner = ?
      AND (? IS NULL OR lease_expires_at > ?)
  `,
  failSyncOccurrenceStorage: `
    UPDATE sync_runs
    SET phase = 'FAILED',
        error_message = ?,
        completed_at = CURRENT_TIMESTAMP,
        lease_owner = NULL,
        lease_expires_at = NULL,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
      AND completed_at IS NULL
      AND lease_owner = ?
      AND lease_expires_at > ?
  `,
  selectPollingRuns: `
    SELECT
      COALESCE(SUM(
        CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END
      ), 0) AS success,
      COALESCE(SUM(
        CASE WHEN status <> 'SUCCESS' THEN 1 ELSE 0 END
      ), 0) AS incomplete,
      COALESCE(SUM(record_count), 0) AS records
    FROM polling_runs
  `,
  selectActions: `
    SELECT status, COUNT(*) AS count
    FROM actions
    GROUP BY status
  `,
  selectResults: `
    SELECT COALESCE(SUM(
      CASE WHEN status = 'RETRY_PENDING' THEN 1 ELSE 0 END
    ), 0) AS count
    FROM results
  `,
  selectActionDeliveryAttemptsByAttemptNumber: `
    SELECT COUNT(*) AS count
    FROM action_delivery_attempts AS latest
    WHERE latest.ambiguous = 1
      AND latest.attempt_number = (
        SELECT MAX(attempt.attempt_number)
        FROM action_delivery_attempts AS attempt
        WHERE attempt.action_id = latest.action_id
      )
  `,
} satisfies Partial<Record<RemoteSyncStorageOperation, string>>;

export function mysqlSyncStorageSql(
  operation: RemoteSyncStorageOperation,
  parameters: readonly unknown[],
): string {
  return mysqlSyncStorageQueries[operation] ??
    postgresSyncStorageSql(operation, parameters);
}

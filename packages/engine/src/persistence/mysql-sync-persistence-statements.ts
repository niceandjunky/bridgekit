// SPDX-License-Identifier: Apache-2.0
import {
  resolveRemoteSyncStatement,
  type RemoteSyncPersistenceStatement,
} from './remote-sync-persistence-statements.js';

const mysqlSyncSql: Partial<
  Record<RemoteSyncPersistenceStatement, string>
> = {
  registerSyncScheduleStorage: `
    INSERT INTO sync_schedules (
      process_name, source_system, event_type, bootstrap_policy, recurrence,
      time_zone, enabled, next_due_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE process_name = process_name
  `,
  upsertBootstrapActivationAction: `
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
          operation = VALUES(operation), target_id = VALUES(target_id),
          mapping_intent = VALUES(mapping_intent),
          dependency_action_indexes = VALUES(dependency_action_indexes)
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
  insertDesiredProjectionsOnConflict: `
      INSERT INTO desired_projections (
        entity_id, internal_id, source_system_id, source_external_id,
        target_system_id, projection, source_present, polling_run_id,
        delivered_projection, delivered_at, source_version_kind,
        source_version, desire_generation
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE source_external_id = VALUES(source_external_id),
        projection = VALUES(projection),
        delivered_projection = VALUES(delivered_projection),
        delivered_at = VALUES(delivered_at),
        source_present = VALUES(source_present),
        polling_run_id = VALUES(polling_run_id),
        source_version_kind = VALUES(source_version_kind),
        source_version = VALUES(source_version),
        desire_generation = VALUES(desire_generation),
        updated_at = CURRENT_TIMESTAMP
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
  upsertMappedIdentity: `
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (?, ?, ?, ?, ?, 'MAPPED')
      ON DUPLICATE KEY UPDATE state = 'MAPPED',
        updated_at = CURRENT_TIMESTAMP,
        archived_at = NULL
    `,
  insertPollingRunsOnConflict: `
      INSERT INTO polling_runs (
        id, system_id, entity_id, record_count, status
      ) VALUES (?, ?, ?, 0, 'RUNNING')
      ON DUPLICATE KEY UPDATE id = id
    `,
  completeReconciliationRun: `
        INSERT INTO reconciliation_runs (
          id, source_system_id, target_system_id, entity_id,
          matched_count, unmapped_count, pending_manual_review_count,
          status, policy_satisfied, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON DUPLICATE KEY UPDATE
          matched_count = VALUES(matched_count),
          unmapped_count = VALUES(unmapped_count),
          pending_manual_review_count =
            VALUES(pending_manual_review_count),
          status = VALUES(status),
          policy_satisfied = VALUES(policy_satisfied),
          completed_at = VALUES(completed_at)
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
  selectCanonicalIdentity: `SELECT internal_id, system_id, external_id, state
       FROM mappings
       WHERE entity_id = ?
         AND external_id = ?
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
};

export function resolveMysqlRemoteSyncStatement(
  operation: RemoteSyncPersistenceStatement,
  parameters: readonly unknown[],
): string {
  return mysqlSyncSql[operation] ??
    resolveRemoteSyncStatement(operation, parameters);
}

// SPDX-License-Identifier: Apache-2.0

export const remoteSyncStatements = {
  deleteSyncBootstrapOutcomesByBootstrapRunId: 'deleteSyncBootstrapOutcomesByBootstrapRunId',
  deleteSyncLogsByPollingRunId: 'deleteSyncLogsByPollingRunId',
  upsertBootstrapActivationAction: 'upsertBootstrapActivationAction',
  upsertSyncAction: 'upsertSyncAction',
  insertDesireObservationsOnConflict: 'insertDesireObservationsOnConflict',
  insertDesiredProjectionsOnConflict: 'insertDesiredProjectionsOnConflict',
  insertEntitiesOnConflict: 'insertEntitiesOnConflict',
  upsertReconciliationMapping: 'upsertReconciliationMapping',
  upsertMappedIdentity: 'upsertMappedIdentity',
  insertPollingRunsOnConflict: 'insertPollingRunsOnConflict',
  completeReconciliationRun: 'completeReconciliationRun',
  insertReconciliationRuns: 'insertReconciliationRuns',
  failIncompleteReconciliationRun: 'failIncompleteReconciliationRun',
  insertSyncBootstrapOutcomes: 'insertSyncBootstrapOutcomes',
  insertSyncBootstrapReviewCasesOnConflict: 'insertSyncBootstrapReviewCasesOnConflict',
  insertSyncBootstrapRunsOnConflict: 'insertSyncBootstrapRunsOnConflict',
  insertSyncBootstrapRuns: 'insertSyncBootstrapRuns',
  insertSyncLogsOnConflict: 'insertSyncLogsOnConflict',
  insertSyncRuns: 'insertSyncRuns',
  insertSystemsOnConflict: 'insertSystemsOnConflict',
  recordProcessedSyncTrigger: 'recordProcessedSyncTrigger',
  insertTriggers: 'insertTriggers',
  upsertSyncProcessTrigger: 'upsertSyncProcessTrigger',
  selectActionDeliveryAttemptsByActionId: 'selectActionDeliveryAttemptsByActionId',
  selectActionsByTransactionId: 'selectActionsByTransactionId',
  selectActionsById: 'selectActionsById',
  selectActionsByDesireEntityIdAndDesireSourceSystemId: 'selectActionsByDesireEntityIdAndDesireSourceSystemId',
  selectActionsByTransactionIdForUpdate: 'selectActionsByTransactionIdForUpdate',
  selectDesireObservationsByEntityIdAndSourceSystemIdForUpdate: 'selectDesireObservationsByEntityIdAndSourceSystemIdForUpdate',
  selectDesireObservationsByEntityIdAndSourceSystemId: 'selectDesireObservationsByEntityIdAndSourceSystemId',
  selectDesireObservationsByEntityIdAndInternalId: 'selectDesireObservationsByEntityIdAndInternalId',
  selectDesiredProjectionsByEntityIdAndSourceSystemId: 'selectDesiredProjectionsByEntityIdAndSourceSystemId',
  selectDesiredProjectionsByEntityIdAndInternalIdForUpdate: 'selectDesiredProjectionsByEntityIdAndInternalIdForUpdate',
  selectDesiredProjectionDeliveryState: 'selectDesiredProjectionDeliveryState',
  selectSyncDesiredProjectionStorageState: 'selectSyncDesiredProjectionStorageState',
  selectMappingsByEntityId: 'selectMappingsByEntityId',
  selectCanonicalIdentity: 'selectCanonicalIdentity',
  selectActiveIdentityMapping: 'selectActiveIdentityMapping',
  lockUnresolvedIdentityMapping: 'lockUnresolvedIdentityMapping',
  lockMappedIdentity: 'lockMappedIdentity',
  selectOtherMappedExternalRecord: 'selectOtherMappedExternalRecord',
  selectMappedTargetState: 'selectMappedTargetState',
  selectActiveMappingsForReplacement: 'selectActiveMappingsForReplacement',
  selectInactiveMappingForReplacement: 'selectInactiveMappingForReplacement',
  selectPollingRunsByIdForUpdate: 'selectPollingRunsByIdForUpdate',
  selectLatestCompletePollingRun: 'selectLatestCompletePollingRun',
  selectCompletedPollingRunSummary: 'selectCompletedPollingRunSummary',
  selectPollingRunsByIdAndSystemIdForUpdate: 'selectPollingRunsByIdAndSystemIdForUpdate',
  selectLatestSyncLogs: 'selectLatestSyncLogs',
  selectReconciliationPollingPrerequisite: 'selectReconciliationPollingPrerequisite',
  selectPollingRunForReconciliation: 'selectPollingRunForReconciliation',
  selectPollingRunForHandoff: 'selectPollingRunForHandoff',
  selectCurrentPollingRunForReconciliation:
    'selectCurrentPollingRunForReconciliation',
  selectPollingRunsById: 'selectPollingRunsById',
  selectLatestPollingStatus: 'selectLatestPollingStatus',
  selectPublishedPollingRunForSync: 'selectPublishedPollingRunForSync',
  selectPollingRunsByIdAndSystemId: 'selectPollingRunsByIdAndSystemId',
  selectReconciliationRunsById: 'selectReconciliationRunsById',
  selectReconciliationRunsBySyncRunIdAndId: 'selectReconciliationRunsBySyncRunIdAndId',
  selectSyncBootstrapOutcomesByBootstrapRunId: 'selectSyncBootstrapOutcomesByBootstrapRunId',
  selectSyncBootstrapOutcomesByBootstrapRunIdAndSystemId: 'selectSyncBootstrapOutcomesByBootstrapRunIdAndSystemId',
  selectSyncBootstrapOutcomesByBootstrapRunIdAndExternalIdForUpdate: 'selectSyncBootstrapOutcomesByBootstrapRunIdAndExternalIdForUpdate',
  selectSyncBootstrapReviewCasesByBootstrapRunIdForUpdate: 'selectSyncBootstrapReviewCasesByBootstrapRunIdForUpdate',
  selectBootstrapProposalOutcomesForUpdate: 'selectBootstrapProposalOutcomesForUpdate',
  selectBootstrapProposalReviewCasesForUpdate: 'selectBootstrapProposalReviewCasesForUpdate',
  selectBootstrapActivationReviewState: 'selectBootstrapActivationReviewState',
  selectOpenBootstrapReviewCase: 'selectOpenBootstrapReviewCase',
  selectBootstrapInspectionReviewCases: 'selectBootstrapInspectionReviewCases',
  selectSyncBootstrapReviewCasesByBootstrapRunIdAndSystemIdForUpdate: 'selectSyncBootstrapReviewCasesByBootstrapRunIdAndSystemIdForUpdate',
  selectBootstrapReviewDecisions: 'selectBootstrapReviewDecisions',
  selectSuccessfulBootstrapRun: 'selectSuccessfulBootstrapRun',
  selectSyncBootstrapRunsByProcessNameForUpdate: 'selectSyncBootstrapRunsByProcessNameForUpdate',
  selectSyncBootstrapRunByIdForUpdate: 'selectSyncBootstrapRunByIdForUpdate',
  selectBootstrapActivationEvidence: 'selectBootstrapActivationEvidence',
  selectBootstrapRunById: 'selectBootstrapRunById',
  selectLatestBootstrapRunId: 'selectLatestBootstrapRunId',
  selectBootstrapSnapshots: 'selectBootstrapSnapshots',
  selectLatestBootstrapStatus: 'selectLatestBootstrapStatus',
  selectLatestBootstrapSummary: 'selectLatestBootstrapSummary',
  selectLatestBootstrapRun: 'selectLatestBootstrapRun',
  selectPollingEvidenceByPollingRunId: 'selectPollingEvidenceByPollingRunId',
  selectPollingEvidenceByPollingRunIdForUpdate:
    'selectPollingEvidenceByPollingRunIdForUpdate',
  selectSyncLogsByPollingRunId: 'selectSyncLogsByPollingRunId',
  selectSyncLogsForPollingRun: 'selectSyncLogsForPollingRun',
  selectBootstrapActivationLogs: 'selectBootstrapActivationLogs',
  selectBootstrapActivationProjections: 'selectBootstrapActivationProjections',
  selectSyncLogsBySyncRunIdAndTransactionId: 'selectSyncLogsBySyncRunIdAndTransactionId',
  selectSyncRunsByTriggerIdAndPhase: 'selectSyncRunsByTriggerIdAndPhase',
  selectSyncRunsByIdForUpdate: 'selectSyncRunsByIdForUpdate',
  selectSyncOccurrenceStorage: 'selectSyncOccurrenceStorage',
  selectSyncOccurrenceStorageBySchedule:
    'selectSyncOccurrenceStorageBySchedule',
  selectSyncOccurrenceFinalizationStorage:
    'selectSyncOccurrenceFinalizationStorage',
  selectSyncOccurrenceTriggerStorage:
    'selectSyncOccurrenceTriggerStorage',
  selectSyncRunsByProcessNameAndScheduledOccurrenceAt: 'selectSyncRunsByProcessNameAndScheduledOccurrenceAt',
  lockEffectiveScheduleEnabled: 'lockEffectiveScheduleEnabled',
  selectScheduleInspectionState: 'selectScheduleInspectionState',
  lockBootstrapScheduleIntent: 'lockBootstrapScheduleIntent',
  lockSyncSchedule: 'lockSyncSchedule',
  selectBootstrapPolicy: 'selectBootstrapPolicy',
  selectEffectiveScheduleEnabled: 'selectEffectiveScheduleEnabled',
  selectSyncSchedule: 'selectSyncSchedule',
  lockSyncSchedulePresence: 'lockSyncSchedulePresence',
  selectTriggerDeliverySummary: 'selectTriggerDeliverySummary',
  selectBootstrapActivationActionCounts: 'selectBootstrapActivationActionCounts',
  selectSyncProcessPayload: 'selectSyncProcessPayload',
  selectSyncTarMaterializationStorageState: 'selectSyncTarMaterializationStorageState',
  updateActionsSetStatusByDesireEntityIdAndDesireSourceSystemId: 'updateActionsSetStatusByDesireEntityIdAndDesireSourceSystemId',
  updateActionsSetDesireEntityIdByTransactionIdAndActionIndex: 'updateActionsSetDesireEntityIdByTransactionIdAndActionIndex',
  advanceDesireObservation: 'advanceDesireObservation',
  backfillDesireObservationInternalId: 'backfillDesireObservationInternalId',
  supersedeDesireObservationInternalId: 'supersedeDesireObservationInternalId',
  updateDesiredProjectionsSetDeliveredProjectionByEntityIdAndInternalId: 'updateDesiredProjectionsSetDeliveredProjectionByEntityIdAndInternalId',
  updateMappingsSetStateById: 'updateMappingsSetStateById',
  reactivateMappingById: 'reactivateMappingById',
  updateMappingsSetStateByEntityIdAndInternalId: 'updateMappingsSetStateByEntityIdAndInternalId',
  archiveUnpresentedMappings: 'archiveUnpresentedMappings',
  archiveSupersededMappings: 'archiveSupersededMappings',
  updatePollingRunsSetRecordCountById: 'updatePollingRunsSetRecordCountById',
  updatePollingRunsSetStatusById: 'updatePollingRunsSetStatusById',
  completeReconciliationRunResult: 'completeReconciliationRunResult',
  failReconciliationRun: 'failReconciliationRun',
  updateSyncBootstrapOutcomesSetProposalByBootstrapRunIdAndSystemId: 'updateSyncBootstrapOutcomesSetProposalByBootstrapRunIdAndSystemId',
  updateSyncBootstrapReviewCasesSetRequiredForActivationByBootstrapRunId: 'updateSyncBootstrapReviewCasesSetRequiredForActivationByBootstrapRunId',
  insertAcceptedBootstrapReviewCase: 'insertAcceptedBootstrapReviewCase',
  updateAcceptedBootstrapReviewCase: 'updateAcceptedBootstrapReviewCase',
  classifyBootstrapTargetOnly: 'classifyBootstrapTargetOnly',
  recordBootstrapPairingDecision: 'recordBootstrapPairingDecision',
  updateBootstrapDeliveryStatus: 'updateBootstrapDeliveryStatus',
  startBootstrapRun: 'startBootstrapRun',
  resetBootstrapDeliveryError: 'resetBootstrapDeliveryError',
  failBootstrapRun: 'failBootstrapRun',
  advanceBootstrapRunPhase: 'advanceBootstrapRunPhase',
  activateBootstrapRun: 'activateBootstrapRun',
  updateSyncBootstrapRunsSetSourcePollingRunIdById: 'updateSyncBootstrapRunsSetSourcePollingRunIdById',
  updateSyncLogsSetReconciliationStateById: 'updateSyncLogsSetReconciliationStateById',
  updateSyncRunsSetPhaseByIdAndLeaseOwner: 'updateSyncRunsSetPhaseByIdAndLeaseOwner',
  updateSyncRunsSetPhaseById: 'updateSyncRunsSetPhaseById',
  updateSyncRunsSetPhaseByTriggerId: 'updateSyncRunsSetPhaseByTriggerId',
  disableSyncScheduleForBootstrap: 'disableSyncScheduleForBootstrap',
  restoreSyncScheduleAfterBootstrap: 'restoreSyncScheduleAfterBootstrap',
  updateSyncSchedulesSetActiveRunIdByActiveRunIdAndTriggerId: 'updateSyncSchedulesSetActiveRunIdByActiveRunIdAndTriggerId',
  updateSyncSchedulesSetRecurrenceByProcessName: 'updateSyncSchedulesSetRecurrenceByProcessName',
  updateSyncSchedulesSetRecurrenceByProcessNameAndRevision: 'updateSyncSchedulesSetRecurrenceByProcessNameAndRevision',
  updateSyncSchedulesSetActiveRunIdByProcessName: 'updateSyncSchedulesSetActiveRunIdByProcessName',
  updateSyncSchedulesSetBootstrapWasEnabledByProcessName: 'updateSyncSchedulesSetBootstrapWasEnabledByProcessName',
  updateSyncSchedulesSetNextDueAtByProcessName: 'updateSyncSchedulesSetNextDueAtByProcessName',
  registerSyncScheduleStorage: 'registerSyncScheduleStorage',
  updateSyncSchedulePolicyStorage: 'updateSyncSchedulePolicyStorage',
  applySyncScheduleBootstrapGateStorage:
    'applySyncScheduleBootstrapGateStorage',
  applySyncScheduleIntentStorage: 'applySyncScheduleIntentStorage',
  attachSyncScheduleOccurrenceStorage:
    'attachSyncScheduleOccurrenceStorage',
  preserveSyncScheduleOccurrenceStorage:
    'preserveSyncScheduleOccurrenceStorage',
  claimSyncScheduleLeaseStorage: 'claimSyncScheduleLeaseStorage',
  renewSyncScheduleLeaseStorage: 'renewSyncScheduleLeaseStorage',
  releaseSyncScheduleLeaseStorage: 'releaseSyncScheduleLeaseStorage',
  completeSyncScheduleOccurrenceStorage:
    'completeSyncScheduleOccurrenceStorage',
  claimSyncOccurrenceStorage: 'claimSyncOccurrenceStorage',
  renewSyncOccurrenceStorage: 'renewSyncOccurrenceStorage',
  releaseSyncOccurrenceStorage: 'releaseSyncOccurrenceStorage',
  finalizeSyncOccurrenceStorage: 'finalizeSyncOccurrenceStorage',
  updateFinalSyncOccurrenceStorage: 'updateFinalSyncOccurrenceStorage',
  createSyncOccurrenceStorage: 'createSyncOccurrenceStorage',
  updateTriggerStatusFromActionResult: 'updateTriggerStatusFromActionResult',
  updateTriggersSetRawPayloadById: 'updateTriggersSetRawPayloadById',
  completeBootstrapActivationTrigger: 'completeBootstrapActivationTrigger',
  selectActiveReconciliationMapping: 'selectActiveReconciliationMapping',
  selectSpecificReconciliationMapping: 'selectSpecificReconciliationMapping',
  updateDesiredProjectionsSetSourcePresentByEntityIdAndSourceSystemId: 'updateDesiredProjectionsSetSourcePresentByEntityIdAndSourceSystemId',
  markMissingDesiredProjectionsAbsent: 'markMissingDesiredProjectionsAbsent',
  archiveUnseenSyncMappings: 'archiveUnseenSyncMappings',
  selectSyncSchedules: 'selectSyncSchedules',
  selectSyncRuns: 'selectSyncRuns',
  selectPollingRuns: 'selectPollingRuns',
  selectActions: 'selectActions',
  selectResults: 'selectResults',
  selectActionDeliveryAttemptsByAttemptNumber: 'selectActionDeliveryAttemptsByAttemptNumber',
  selectSyncLogs: 'selectSyncLogs',
} as const;

export type RemoteSyncPersistenceStatement =
  (typeof remoteSyncStatements)[keyof typeof remoteSyncStatements];

export type RemoteSyncPersistenceReadStatement =
  Extract<
    RemoteSyncPersistenceStatement,
    `select${string}` | `lock${string}`
  >;

export type RemoteSyncPersistenceWriteStatement =
  Exclude<
    RemoteSyncPersistenceStatement,
    RemoteSyncPersistenceReadStatement
  >;

export function isRemoteSyncPersistenceStatement(
  value: string,
): value is RemoteSyncPersistenceStatement {
  return Object.values(remoteSyncStatements).includes(
    value as RemoteSyncPersistenceStatement,
  );
}

export function isRemoteSyncPersistenceReadStatement(
  value: string,
): value is RemoteSyncPersistenceReadStatement {
  return isRemoteSyncPersistenceStatement(value) &&
    (value.startsWith('select') || value.startsWith('lock'));
}

export function isRemoteSyncPersistenceWriteStatement(
  value: string,
): value is RemoteSyncPersistenceWriteStatement {
  return isRemoteSyncPersistenceStatement(value) &&
    !isRemoteSyncPersistenceReadStatement(value);
}

const remoteSyncSql: Record<RemoteSyncPersistenceStatement, string> = {
  deleteSyncBootstrapOutcomesByBootstrapRunId: `
      DELETE FROM sync_bootstrap_outcomes WHERE bootstrap_run_id = ?
    `,
  deleteSyncLogsByPollingRunId: `DELETE FROM sync_logs WHERE polling_run_id = ?`,
  upsertBootstrapActivationAction: `
        INSERT INTO actions (
          id, transaction_id, action_index, target_system,
          transformed_payload, status, idempotency_key, operation,
          target_id, mapping_intent, dependency_action_indexes
        ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)
        ON CONFLICT(transaction_id, action_index) DO UPDATE SET
          target_system = excluded.target_system,
          transformed_payload = excluded.transformed_payload,
          status = excluded.status,
          idempotency_key = excluded.idempotency_key,
          operation = excluded.operation, target_id = excluded.target_id,
          mapping_intent = excluded.mapping_intent,
          dependency_action_indexes = excluded.dependency_action_indexes
      `,
  upsertSyncAction: `
          INSERT INTO actions (
            id, transaction_id, action_index, target_system,
            transformed_payload, status, idempotency_key, operation,
            target_id, mapping_intent, dependency_action_indexes
          ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)
          ON CONFLICT(transaction_id, action_index) DO UPDATE SET
            target_system = excluded.target_system,
            transformed_payload = excluded.transformed_payload,
            status = excluded.status,
            idempotency_key = excluded.idempotency_key,
            operation = excluded.operation,
            target_id = excluded.target_id,
            mapping_intent = excluded.mapping_intent,
            dependency_action_indexes = excluded.dependency_action_indexes,
            updated_at = CURRENT_TIMESTAMP
        `,
  insertDesireObservationsOnConflict: `
          INSERT INTO desire_observations (
            entity_id, internal_id, source_system_id, source_external_id,
            target_system_id, source_version_kind, source_version, observed_at,
            complete_snapshot, desired_signature, generation
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
          ON CONFLICT(
            entity_id, source_system_id, source_external_id, target_system_id
          ) DO NOTHING
        `,
  insertDesiredProjectionsOnConflict: `
      INSERT INTO desired_projections (
        entity_id, internal_id, source_system_id, source_external_id,
        target_system_id, projection, source_present, polling_run_id,
        delivered_projection, delivered_at, source_version_kind,
        source_version, desire_generation
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(entity_id, source_system_id, target_system_id, internal_id)
      DO UPDATE SET source_external_id = excluded.source_external_id,
        projection = excluded.projection,
        delivered_projection = excluded.delivered_projection,
        delivered_at = excluded.delivered_at,
        source_present = excluded.source_present,
        polling_run_id = excluded.polling_run_id,
        source_version_kind = excluded.source_version_kind,
        source_version = excluded.source_version,
        desire_generation = excluded.desire_generation,
        updated_at = CURRENT_TIMESTAMP
    `,
  insertEntitiesOnConflict: `
      INSERT INTO entities (id, name, zod_schema)
      VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING
    `,
  upsertReconciliationMapping: `
        INSERT INTO mappings (
          id, entity_id, system_id, internal_id, external_id,
          identifier, state
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(entity_id, system_id, internal_id, external_id)
        DO UPDATE SET identifier = excluded.identifier,
          state = CASE
            WHEN mappings.state = 'MAPPED' THEN mappings.state
            ELSE excluded.state
          END,
          updated_at = CURRENT_TIMESTAMP
      `,
  upsertMappedIdentity: `
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (?, ?, ?, ?, ?, 'MAPPED')
      ON CONFLICT(entity_id, system_id, internal_id, external_id)
      DO UPDATE SET state = 'MAPPED',
        updated_at = CURRENT_TIMESTAMP,
        archived_at = NULL
    `,
  insertPollingRunsOnConflict: `
      INSERT INTO polling_runs (
        id, system_id, entity_id, record_count, status
      ) VALUES (?, ?, ?, 0, 'RUNNING')
      ON CONFLICT(id) DO NOTHING
    `,
  completeReconciliationRun: `
        INSERT INTO reconciliation_runs (
          id, source_system_id, target_system_id, entity_id,
          matched_count, unmapped_count, pending_manual_review_count,
          status, policy_satisfied, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(id) DO UPDATE SET
          matched_count = EXCLUDED.matched_count,
          unmapped_count = EXCLUDED.unmapped_count,
          pending_manual_review_count =
            EXCLUDED.pending_manual_review_count,
          status = EXCLUDED.status,
          policy_satisfied = EXCLUDED.policy_satisfied,
          completed_at = EXCLUDED.completed_at
      `,
  insertReconciliationRuns: `
      INSERT INTO reconciliation_runs (
        id, source_system_id, target_system_id, entity_id
      ) VALUES (?, ?, ?, ?)
    `,
  failIncompleteReconciliationRun: `
        INSERT INTO reconciliation_runs (
          id, source_system_id, target_system_id, entity_id,
          status, completed_at, policy_satisfied, status_message
        ) VALUES (?, ?, ?, ?, 'PARTIAL', CURRENT_TIMESTAMP, 0, ?)
        ON CONFLICT(id) DO UPDATE SET status = 'PARTIAL',
          completed_at = CURRENT_TIMESTAMP, policy_satisfied = 0,
          status_message = excluded.status_message
      `,
  insertSyncBootstrapOutcomes: `
        INSERT INTO sync_bootstrap_outcomes (
          bootstrap_run_id, system_id, external_id, outcome, reason,
          candidate_ids, evidence, proposal
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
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
          ON CONFLICT(bootstrap_run_id, system_id, external_id)
          DO UPDATE SET reason = excluded.reason,
            candidate_ids = excluded.candidate_ids,
            evidence = excluded.evidence, proposal = excluded.proposal,
            outcome = excluded.outcome,
            required_for_activation = excluded.required_for_activation,
            snapshot_status = 'CURRENT', state = excluded.state,
            decision = excluded.decision,
            decision_reason = excluded.decision_reason,
            reviewer = excluded.reviewer, decided_at = excluded.decided_at,
            approved_source_polling_run_id =
              excluded.approved_source_polling_run_id,
            approved_target_polling_run_id =
              excluded.approved_target_polling_run_id,
            approval_valid = excluded.approval_valid,
            updated_at = CURRENT_TIMESTAMP
        `,
  insertSyncBootstrapRunsOnConflict: `
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id,
            entity_id, sync_run_id, status, schedule_was_enabled
          ) VALUES (?, ?, ?, ?, ?, ?, 'BOOTSTRAPPING', ?)
          ON CONFLICT(id) DO UPDATE SET
            process_name = excluded.process_name,
            source_system_id = excluded.source_system_id,
            target_system_id = excluded.target_system_id,
            entity_id = excluded.entity_id,
            sync_run_id = excluded.sync_run_id,
            status = 'BOOTSTRAPPING',
            report = NULL, error_message = NULL, completed_at = NULL,
            schedule_was_enabled = COALESCE(
              sync_bootstrap_runs.schedule_was_enabled,
              excluded.schedule_was_enabled
            )
        `,
  insertSyncBootstrapRuns: `
            INSERT INTO sync_bootstrap_runs (
              id, process_name, source_system_id, target_system_id,
              entity_id, sync_run_id, status, schedule_was_enabled
            ) VALUES (?, ?, ?, ?, ?, ?, 'AWAITING_START', ?)
          `,
  insertSyncLogsOnConflict: `
        INSERT INTO sync_logs (
          id, system_id, entity_id, external_id, identifier, payload,
          identity_projection, transfer_projection, source_representation,
          observation_metadata, sync_run_id, polling_run_id,
          source_version_kind, source_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(system_id, entity_id, external_id, sync_run_id) DO NOTHING
      `,
  insertSyncRuns: `
        INSERT INTO sync_runs (
          id, process_name, scheduled_occurrence_at, trigger_id
        ) VALUES (?, ?, ?, ?)
      `,
  insertSystemsOnConflict: `
      INSERT INTO systems (id, name, type, enabled)
      VALUES (?, ?, ?, 1) ON CONFLICT(id) DO NOTHING
    `,
  recordProcessedSyncTrigger: `
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, status
      ) VALUES (?, ?, ?, ?, ?, 'processed')
      ON CONFLICT(id) DO UPDATE SET
        raw_payload = excluded.raw_payload, status = 'processed'
    `,
  insertTriggers: `
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload,
          status, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, 'pending', ?)
      `,
  upsertSyncProcessTrigger: `
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET raw_payload = excluded.raw_payload
      `,
  selectActionDeliveryAttemptsByActionId: `SELECT ambiguous FROM action_delivery_attempts
         WHERE action_id = ?
         ORDER BY attempt_number DESC, id DESC LIMIT 1`,
  selectActionsByTransactionId: `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS success,
                SUM(CASE WHEN status IN ('FAILED', 'SUPERSEDED')
                         THEN 1 ELSE 0 END) AS failed
         FROM actions WHERE transaction_id = ?`,
  selectActionsById: `SELECT desire_entity_id, desire_source_system_id,
              desire_source_external_id, desire_target_system_id,
              desire_generation, status, delivery_phase
       FROM actions WHERE id = ?`,
  selectActionsByDesireEntityIdAndDesireSourceSystemId: `SELECT 1 AS present FROM actions
       WHERE desire_entity_id = ? AND desire_source_system_id = ?
         AND desire_source_external_id = ? AND desire_target_system_id = ?
         AND desire_generation < ? AND status IN ('PENDING', 'PROCESSING')
       LIMIT 1`,
  selectActionsByTransactionIdForUpdate: `SELECT id FROM actions WHERE transaction_id = ? FOR UPDATE`,
  selectDesireObservationsByEntityIdAndSourceSystemIdForUpdate: `SELECT internal_id, source_version_kind, source_version, observed_at,
                complete_snapshot, desired_signature, generation
         FROM desire_observations
         WHERE entity_id = ? AND source_system_id = ?
           AND source_external_id = ? AND target_system_id = ?
         FOR UPDATE`,
  selectDesireObservationsByEntityIdAndSourceSystemId: `SELECT generation FROM desire_observations
       WHERE entity_id = ? AND source_system_id = ?
         AND source_external_id = ? AND target_system_id = ?`,
  selectDesireObservationsByEntityIdAndInternalId: `SELECT source_system_id, source_external_id, generation
             FROM desire_observations
             WHERE entity_id = ? AND internal_id = ?
               AND target_system_id = ?
             ORDER BY generation DESC LIMIT 1`,
  selectDesiredProjectionsByEntityIdAndSourceSystemId: `SELECT desired.internal_id, desired.source_external_id,
              target.external_id AS target_external_id
       FROM desired_projections AS desired
       INNER JOIN mappings AS source
         ON source.entity_id = desired.entity_id
        AND source.internal_id = desired.internal_id
        AND source.system_id = desired.source_system_id
        AND source.external_id = desired.source_external_id
        AND source.state = 'MAPPED'
       LEFT JOIN mappings AS target
         ON target.entity_id = desired.entity_id
        AND target.internal_id = desired.internal_id
        AND target.system_id = desired.target_system_id
        AND target.state = 'MAPPED'
       WHERE desired.entity_id = ? AND desired.source_system_id = ?
         AND desired.target_system_id = ? AND desired.source_present = 0
         AND desired.polling_run_id = ?`,
  selectDesiredProjectionsByEntityIdAndInternalIdForUpdate: `SELECT 1 AS present FROM desired_projections
       WHERE entity_id = ? AND internal_id = ? AND source_system_id = ?
         AND source_external_id = ? AND target_system_id = ?
         AND source_present = 0 FOR UPDATE`,
  selectDesiredProjectionDeliveryState: `SELECT
         delivered_projection, delivered_at
       FROM desired_projections
       WHERE entity_id = ? AND internal_id = ? AND target_system_id = ?
       LIMIT 1 FOR UPDATE`,
  selectSyncDesiredProjectionStorageState: `SELECT
         delivered_projection, delivered_at
       FROM desired_projections
       WHERE entity_id = ? AND internal_id = ?
         AND source_system_id = ? AND source_external_id = ?
         AND target_system_id = ?
       LIMIT 1`,
  selectMappingsByEntityId: `SELECT COUNT(*) AS count FROM (
         SELECT internal_id FROM mappings
         WHERE entity_id = ? AND state = 'MAPPED'
         GROUP BY system_id, internal_id HAVING COUNT(*) > 1
       ) AS violations`,
  selectCanonicalIdentity: `SELECT internal_id, system_id, external_id, state
       FROM mappings
       WHERE entity_id = ?
         AND external_id = ?
       `,
  selectActiveIdentityMapping: `SELECT 1 AS present FROM mappings
       WHERE entity_id = ? AND internal_id = ? AND state = 'MAPPED' LIMIT 1`,
  lockUnresolvedIdentityMapping: `SELECT id, internal_id, state, identifier FROM mappings
         WHERE entity_id = ? AND system_id = ? AND external_id = ?
           AND state IN ('PENDING_MANUAL_REVIEW', 'UNMAPPED') FOR UPDATE`,
  lockMappedIdentity: `SELECT internal_id FROM mappings
         WHERE entity_id = ? AND system_id = ? AND external_id = ?
           AND state = 'MAPPED' FOR UPDATE`,
  selectOtherMappedExternalRecord: `SELECT 1 AS present FROM mappings
       WHERE entity_id = ? AND system_id = ? AND internal_id = ?
         AND external_id != ? AND state = 'MAPPED' LIMIT 1`,
  selectMappedTargetState: `SELECT mappings.external_id, mappings.state,
              desired_projections.delivered_projection
       FROM mappings LEFT JOIN desired_projections
         ON desired_projections.entity_id = mappings.entity_id
        AND desired_projections.internal_id = mappings.internal_id
        AND desired_projections.target_system_id = mappings.system_id
       WHERE mappings.entity_id = ? AND mappings.internal_id = ?
         AND mappings.system_id = ?
       `,
  selectActiveMappingsForReplacement: `SELECT
         id, internal_id, external_id
       FROM mappings
       WHERE entity_id = ? AND system_id = ?
         AND (internal_id = ? OR external_id = ?)
         AND state = 'MAPPED'
       FOR UPDATE`,
  selectInactiveMappingForReplacement: `SELECT id
       FROM mappings
       WHERE entity_id = ? AND system_id = ? AND internal_id = ?
         AND external_id = ? AND state <> 'MAPPED'
       LIMIT 1
       FOR UPDATE`,
  selectPollingRunsByIdForUpdate: `SELECT id, completed_at FROM polling_runs
       WHERE id IN (?, ?) AND status = 'SUCCESS' FOR UPDATE`,
  selectLatestCompletePollingRun: `SELECT id FROM polling_runs
       WHERE system_id = ? AND entity_id = ? AND status = 'SUCCESS'
       ORDER BY completed_at DESC, started_at DESC, id DESC LIMIT 1`,
  selectCompletedPollingRunSummary: `SELECT id, record_count FROM polling_runs
       WHERE system_id = ? AND entity_id = ? AND sync_run_id = ?
         AND status = 'SUCCESS' LIMIT 1`,
  selectPollingRunsByIdAndSystemIdForUpdate: `SELECT 1 AS present FROM polling_runs
           WHERE id = ? AND system_id = ? AND entity_id = ?
             AND status = 'RUNNING' FOR UPDATE`,
  selectLatestSyncLogs: `WITH latest_poll AS (
         SELECT id FROM polling_runs
         WHERE system_id = ? AND entity_id = ? AND status = 'SUCCESS'
         ORDER BY completed_at DESC, started_at DESC, id DESC LIMIT 1
       )
       SELECT id, system_id, external_id, identifier, payload,
              transfer_projection, observation_metadata, polling_run_id
       FROM sync_logs
       WHERE polling_run_id = (SELECT id FROM latest_poll)
       ORDER BY external_id`,
  selectReconciliationPollingPrerequisite: `SELECT id
       FROM polling_runs
       WHERE id = ? AND sync_run_id = ? AND status = 'SUCCESS'
       LIMIT 1`,
  selectPollingRunForReconciliation: `SELECT
               id, status, completed_at, error_message, record_count,
               sync_run_id, system_id, entity_id
           FROM polling_runs
           WHERE id = ? AND sync_run_id = ?
             AND system_id = ? AND entity_id = ?`,
  selectPollingRunForHandoff: `SELECT
               id, status, completed_at, error_message, record_count,
               sync_run_id, system_id, entity_id
           FROM polling_runs
           WHERE id = ? AND sync_run_id = ?
             AND system_id = ? AND entity_id = ?
           FOR UPDATE`,
  selectCurrentPollingRunForReconciliation: `SELECT id
           FROM polling_runs
           WHERE sync_run_id = ?
             AND system_id = ? AND entity_id = ?
           ORDER BY started_at DESC, id DESC
           LIMIT 1
           FOR UPDATE`,
  selectPollingRunsById: `SELECT id, status, completed_at, record_count,
           error_message, sync_run_id, system_id, entity_id
       FROM polling_runs WHERE id = ?`,
  selectLatestPollingStatus: `SELECT
           id, status, completed_at, error_message, record_count,
           sync_run_id, system_id, entity_id FROM polling_runs
           WHERE system_id = ? AND entity_id = ?
           ORDER BY started_at DESC, id DESC LIMIT 1`,
  selectPublishedPollingRunForSync: `SELECT id FROM polling_runs
           WHERE system_id = ? AND entity_id = ? AND sync_run_id = ?
             AND status = 'SUCCESS' LIMIT 1`,
  selectPollingRunsByIdAndSystemId: `SELECT 1 AS present FROM polling_runs
       WHERE id = ? AND system_id = ? AND entity_id = ?
         AND status = 'RUNNING'`,
  selectReconciliationRunsById: `SELECT status, completed_at, matched_count,
              unmapped_count, pending_manual_review_count, policy_satisfied,
              status_message
       FROM reconciliation_runs WHERE id = ?`,
  selectReconciliationRunsBySyncRunIdAndId: `SELECT reconciliation.id
           FROM reconciliation_runs AS reconciliation
           INNER JOIN polling_runs AS polling
             ON polling.id = ?
            AND polling.sync_run_id = ?
            AND polling.status = 'SUCCESS'
           WHERE reconciliation.id = ?
             AND reconciliation.source_system_id = polling.system_id
             AND reconciliation.entity_id = polling.entity_id
             AND reconciliation.status IN ('SUCCESS', 'PARTIAL')
             AND reconciliation.completed_at >= polling.completed_at
           LIMIT 1`,
  selectSyncBootstrapOutcomesByBootstrapRunId: `SELECT system_id, external_id, outcome, proposal
       FROM sync_bootstrap_outcomes WHERE bootstrap_run_id = ?
       ORDER BY external_id`,
  selectSyncBootstrapOutcomesByBootstrapRunIdAndSystemId: `SELECT proposal FROM sync_bootstrap_outcomes
       WHERE bootstrap_run_id = ? AND system_id = ?
         AND external_id = ?`,
  selectSyncBootstrapOutcomesByBootstrapRunIdAndExternalIdForUpdate: `SELECT system_id, external_id, proposal
       FROM sync_bootstrap_outcomes
       WHERE bootstrap_run_id = ?
         AND ((system_id = ? AND external_id = ?)
           OR (system_id = ? AND external_id = ?))
       FOR UPDATE`,
  selectSyncBootstrapReviewCasesByBootstrapRunIdForUpdate: `SELECT id, system_id, external_id,
              outcome, reason, candidate_ids, evidence, proposal, state,
              decision, decision_reason, reviewer, decided_at,
              approved_source_polling_run_id,
              approved_target_polling_run_id, approval_valid
       FROM sync_bootstrap_review_cases
       WHERE bootstrap_run_id = ? AND required_for_activation = 1
         AND snapshot_status = 'CURRENT' FOR UPDATE`,
  selectBootstrapActivationReviewState: `SELECT outcome, state,
              snapshot_status, decision,
              approval_valid, approved_source_polling_run_id,
              approved_target_polling_run_id
       FROM sync_bootstrap_review_cases
       WHERE bootstrap_run_id = ? AND required_for_activation = 1 FOR UPDATE`,
  selectBootstrapProposalOutcomesForUpdate: `SELECT system_id, external_id, outcome, reason,
              candidate_ids, evidence, proposal
       FROM sync_bootstrap_outcomes
       WHERE bootstrap_run_id = ?
       FOR UPDATE`,
  selectBootstrapProposalReviewCasesForUpdate: `SELECT id, system_id, external_id, outcome, reason,
              candidate_ids, evidence, proposal, state, decision,
              decision_reason, reviewer, decided_at,
              approved_source_polling_run_id,
              approved_target_polling_run_id, approval_valid
       FROM sync_bootstrap_review_cases
       WHERE bootstrap_run_id = ? AND snapshot_status = 'CURRENT'
       FOR UPDATE`,
  selectOpenBootstrapReviewCase: `SELECT 1 AS present FROM sync_bootstrap_review_cases
       WHERE bootstrap_run_id = ? AND required_for_activation = 1
         AND snapshot_status = 'CURRENT' AND state = 'OPEN' LIMIT 1`,
  selectBootstrapInspectionReviewCases: `SELECT id, bootstrap_run_id,
              system_id, external_id, reason, outcome, state, candidate_ids,
              snapshot_status, proposal, updated_at
       FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ? ORDER BY id`,
  selectSyncBootstrapReviewCasesByBootstrapRunIdAndSystemIdForUpdate: `SELECT id, proposal FROM sync_bootstrap_review_cases
       WHERE bootstrap_run_id = ? AND system_id = ? AND external_id = ?
         AND outcome = 'UNMANAGED' AND required_for_activation = 1
         AND snapshot_status = 'CURRENT' FOR UPDATE`,
  selectBootstrapReviewDecisions: `SELECT system_id, external_id, evidence, proposal, decision,
              decision_reason, reviewer, decided_at,
              approved_source_polling_run_id,
              approved_target_polling_run_id, approval_valid
       FROM sync_bootstrap_review_cases
       WHERE bootstrap_run_id = ?`,
  selectSuccessfulBootstrapRun: `SELECT 1 AS present FROM sync_bootstrap_runs
       WHERE process_name = ? AND status = 'SUCCESS' LIMIT 1`,
  selectSyncBootstrapRunsByProcessNameForUpdate: `SELECT * FROM sync_bootstrap_runs
           WHERE process_name = ?
           ORDER BY started_at DESC, id DESC LIMIT 1 FOR UPDATE`,
  selectBootstrapActivationEvidence: `SELECT source_system_id, target_system_id, entity_id,
              source_polling_run_id, target_polling_run_id
       FROM sync_bootstrap_runs WHERE id = ?`,
  selectBootstrapRunById: `SELECT * FROM sync_bootstrap_runs WHERE id = ?`,
  selectSyncBootstrapRunByIdForUpdate: `SELECT * FROM sync_bootstrap_runs
       WHERE id = ? FOR UPDATE`,
  selectLatestBootstrapRunId: `SELECT id FROM sync_bootstrap_runs WHERE process_name = ?
       ORDER BY started_at DESC, id DESC LIMIT 1`,
  selectBootstrapSnapshots: `SELECT source_polling_run_id, target_polling_run_id
       FROM sync_bootstrap_runs
       WHERE id = ? AND source_polling_run_id IS NOT NULL
         AND target_polling_run_id IS NOT NULL`,
  selectLatestBootstrapStatus: `SELECT status FROM sync_bootstrap_runs WHERE process_name = ?
       ORDER BY started_at DESC, id DESC LIMIT 1`,
  selectLatestBootstrapSummary: `SELECT id, sync_run_id, status FROM sync_bootstrap_runs
       WHERE process_name = ?
       ORDER BY started_at DESC, id DESC LIMIT 1`,
  selectLatestBootstrapRun: `SELECT * FROM sync_bootstrap_runs
           WHERE process_name = ?
           ORDER BY started_at DESC, id DESC LIMIT 1`,
  selectPollingEvidenceByPollingRunId: `SELECT
         id, system_id, entity_id, external_id, sync_run_id, polling_run_id
       FROM sync_logs WHERE polling_run_id = ?`,
  selectPollingEvidenceByPollingRunIdForUpdate: `SELECT
         id, system_id, entity_id, external_id, sync_run_id, polling_run_id
       FROM sync_logs
       WHERE polling_run_id = ?
       ORDER BY id
       FOR UPDATE`,
  selectSyncLogsByPollingRunId: `SELECT id, system_id, external_id, identity_projection,
              transfer_projection, polling_run_id
       FROM sync_logs WHERE polling_run_id IN (?, ?)`,
  selectSyncLogsForPollingRun: `SELECT id, system_id, external_id, identifier, payload,
              transfer_projection, observation_metadata, polling_run_id
       FROM sync_logs
       WHERE polling_run_id = ? AND system_id = ? AND entity_id = ?
       ORDER BY external_id`,
  selectBootstrapActivationLogs: `SELECT external_id, payload, transfer_projection
       FROM sync_logs WHERE polling_run_id = ? AND system_id = ?
         AND entity_id = ?`,
  selectBootstrapActivationProjections: `SELECT external_id, transfer_projection
       FROM sync_logs WHERE polling_run_id = ? AND system_id = ?
         AND entity_id = ?`,
  selectSyncLogsBySyncRunIdAndTransactionId: `SELECT EXISTS (
             SELECT 1 FROM sync_logs
             WHERE sync_run_id = ?
               AND reconciliation_state = 'PENDING_MANUAL_REVIEW'
           ) AS has_review,
           EXISTS (
             SELECT 1 FROM actions
             WHERE transaction_id = ?
               AND status != 'SUCCESS'
           ) AS has_incomplete_action`,
  selectSyncRunsByTriggerIdAndPhase: `SELECT id FROM sync_runs WHERE trigger_id = ?
           AND phase IN ('COMPLETE', 'PARTIAL', 'ACTIONS_READY')`,
  selectSyncRunsByIdForUpdate: `SELECT phase, lease_owner, lease_expires_at,
            completed_at
     FROM sync_runs
     WHERE id = ?
     FOR UPDATE`,
  selectSyncOccurrenceStorage: `SELECT id, process_name,
       scheduled_occurrence_at, trigger_id, phase, attempts, lease_owner,
       lease_expires_at, completed_at, error_message
     FROM sync_runs
     WHERE id = ?`,
  selectSyncOccurrenceStorageBySchedule: `SELECT id, process_name,
       scheduled_occurrence_at, trigger_id, phase, attempts, lease_owner,
       lease_expires_at, completed_at, error_message
     FROM sync_runs
     WHERE process_name = ? AND scheduled_occurrence_at = ?`,
  selectSyncOccurrenceTriggerStorage: `SELECT id
    FROM triggers
    WHERE source_system = ? AND source_id = ?`,
  selectSyncOccurrenceFinalizationStorage: `SELECT
      sync_runs.id, sync_runs.process_name, sync_runs.lease_owner,
      sync_runs.completed_at,
      EXISTS (
        SELECT 1 FROM sync_logs
        WHERE sync_logs.sync_run_id = sync_runs.id
          AND sync_logs.reconciliation_state = 'PENDING_MANUAL_REVIEW'
      ) AS has_pending_manual_review,
      EXISTS (
        SELECT 1 FROM actions
        WHERE actions.transaction_id = ?
          AND actions.status != 'SUCCESS'
      ) AS has_incomplete_action
    FROM sync_runs
    WHERE sync_runs.trigger_id = ?`,
  selectSyncRunsByProcessNameAndScheduledOccurrenceAt: `SELECT id FROM sync_runs
         WHERE process_name = ? AND scheduled_occurrence_at = ?`,
  lockEffectiveScheduleEnabled: `SELECT COALESCE(bootstrap_was_enabled, enabled) AS enabled
           FROM sync_schedules WHERE process_name = ? FOR UPDATE`,
  selectScheduleInspectionState: `SELECT enabled, next_due_at FROM sync_schedules
       WHERE process_name = ?`,
  lockBootstrapScheduleIntent: `SELECT bootstrap_was_enabled, enabled FROM sync_schedules
       WHERE process_name = ? FOR UPDATE`,
  lockSyncSchedule: `SELECT * FROM sync_schedules
         WHERE process_name = ? FOR UPDATE`,
  selectBootstrapPolicy: `SELECT bootstrap_policy FROM sync_schedules WHERE process_name = ?`,
  selectEffectiveScheduleEnabled: `SELECT COALESCE(bootstrap_was_enabled, enabled) AS enabled
             FROM sync_schedules WHERE process_name = ?`,
  selectSyncSchedule: `SELECT * FROM sync_schedules WHERE process_name = ?`,
  lockSyncSchedulePresence: `SELECT process_name
       FROM sync_schedules
       WHERE process_name = ?
       FOR UPDATE`,
  selectTriggerDeliverySummary: `SELECT triggers.status AS trigger_status,
                COUNT(actions.id) AS action_count,
                SUM(CASE WHEN actions.status IN ('PENDING', 'PROCESSING')
                         THEN 1 ELSE 0 END) AS pending
         FROM triggers LEFT JOIN actions
           ON actions.transaction_id = triggers.id
         WHERE triggers.id = ? GROUP BY triggers.id`,
  selectBootstrapActivationActionCounts: `SELECT triggers.id, COUNT(actions.id) AS action_count,
              COALESCE(SUM(CASE WHEN actions.status = 'PENDING'
                               THEN 1 ELSE 0 END), 0) AS pending_count,
              COALESCE(SUM(CASE WHEN actions.status = 'PROCESSING'
                               THEN 1 ELSE 0 END), 0) AS processing_count,
              COALESCE(SUM(CASE WHEN actions.status = 'SUCCESS'
                               THEN 1 ELSE 0 END), 0) AS success_count,
              COALESCE(SUM(CASE WHEN actions.status = 'FAILED'
                               THEN 1 ELSE 0 END), 0) AS failed_count
       FROM triggers LEFT JOIN actions
         ON actions.transaction_id = triggers.id
       WHERE triggers.id = ? GROUP BY triggers.id`,
  selectSyncProcessPayload: `SELECT raw_payload FROM triggers WHERE id = ?`,
  selectSyncTarMaterializationStorageState: `SELECT
          id, status, raw_payload
        FROM triggers
        WHERE id = ?`,
  updateActionsSetStatusByDesireEntityIdAndDesireSourceSystemId: `
          UPDATE actions
          SET status = 'SUPERSEDED',
              delivery_error =
                'SUPERSEDED: newer desired state is authoritative'
          WHERE desire_entity_id = ? AND desire_source_system_id = ?
            AND desire_source_external_id = ? AND desire_target_system_id = ?
            AND desire_generation < ? AND status = 'PENDING'
            AND NOT EXISTS (
              SELECT 1 FROM action_delivery_attempts
              WHERE action_delivery_attempts.action_id = actions.id
                AND action_delivery_attempts.ambiguous = 1
            )
        `,
  updateActionsSetDesireEntityIdByTransactionIdAndActionIndex: `
      UPDATE actions
      SET desire_entity_id = ?, desire_internal_id = ?,
          desire_source_system_id = ?, desire_source_external_id = ?,
          desire_target_system_id = ?, desire_generation = ?
      WHERE transaction_id = ? AND action_index = ?
    `,
  advanceDesireObservation: `
        UPDATE desire_observations
        SET internal_id = COALESCE(?, internal_id), source_version_kind = ?,
            source_version = ?, observed_at = ?, complete_snapshot = ?,
            desired_signature = ?, generation = ?, updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ? AND source_system_id = ?
          AND source_external_id = ? AND target_system_id = ?
      `,
  backfillDesireObservationInternalId: `
              UPDATE desire_observations SET internal_id = ?,
                updated_at = CURRENT_TIMESTAMP
              WHERE entity_id = ? AND source_system_id = ?
                AND source_external_id = ? AND target_system_id = ?
            `,
  supersedeDesireObservationInternalId: `
        UPDATE desire_observations SET internal_id = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ? AND source_system_id = ?
          AND source_external_id = ? AND target_system_id = ?
          AND generation = ? AND (internal_id IS NULL OR internal_id = ?)
      `,
  updateDesiredProjectionsSetDeliveredProjectionByEntityIdAndInternalId: `
      UPDATE desired_projections
      SET delivered_projection = NULL, delivered_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ? AND internal_id = ? AND source_system_id = ?
        AND source_external_id = ? AND target_system_id = ?
        AND source_present = 0
    `,
  updateMappingsSetStateById: `
            UPDATE mappings SET state = 'ARCHIVED',
              updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `,
  reactivateMappingById: `
      UPDATE mappings
      SET state = 'MAPPED',
          updated_at = CURRENT_TIMESTAMP,
          archived_at = NULL
      WHERE id = ?
    `,
  updateMappingsSetStateByEntityIdAndInternalId: `
        UPDATE mappings
        SET state = 'ARCHIVED', updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ? AND internal_id = ? AND system_id = ?
          AND external_id = ? AND state = 'MAPPED'
      `,
  archiveUnpresentedMappings: `
        UPDATE mappings SET state = 'ARCHIVED',
          updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ? AND system_id = ? AND state != 'ARCHIVED'
      `,
  archiveSupersededMappings: `
      UPDATE mappings SET state = 'ARCHIVED',
        updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ? AND system_id = ? AND state = 'MAPPED'
        AND (internal_id != ? OR external_id != ?)
    `,
  updatePollingRunsSetRecordCountById: `
      UPDATE polling_runs
      SET record_count = ?, status = 'SUCCESS', sync_run_id = ?,
          completed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `,
  updatePollingRunsSetStatusById: `
          UPDATE polling_runs
          SET status = 'FAILED', error_message = ?,
              completed_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `,
  completeReconciliationRunResult: `
      UPDATE reconciliation_runs
      SET completed_at = CURRENT_TIMESTAMP, matched_count = ?,
          unmapped_count = ?, pending_manual_review_count = ?,
          status = ?, policy_satisfied = ?, status_message = ?
      WHERE id = ?
    `,
  failReconciliationRun: `
          UPDATE reconciliation_runs
          SET completed_at = CURRENT_TIMESTAMP, status = 'PARTIAL',
              policy_satisfied = 0, status_message = ?
          WHERE id = ?
        `,
  updateSyncBootstrapOutcomesSetProposalByBootstrapRunIdAndSystemId: `
      UPDATE sync_bootstrap_outcomes
      SET proposal = ?
      WHERE bootstrap_run_id = ? AND system_id = ?
        AND external_id = ?
    `,
  updateSyncBootstrapReviewCasesSetRequiredForActivationByBootstrapRunId: `
      UPDATE sync_bootstrap_review_cases
      SET required_for_activation = 0, snapshot_status = 'STALE',
          updated_at = CURRENT_TIMESTAMP
      WHERE bootstrap_run_id = ?
    `,
  insertAcceptedBootstrapReviewCase: `
      INSERT INTO sync_bootstrap_review_cases (
        id, bootstrap_run_id, system_id, external_id, reason,
        candidate_ids, evidence, proposal, outcome, state,
        required_for_activation, snapshot_status, decision,
        decision_reason, reviewer, decided_at,
        approved_source_polling_run_id,
        approved_target_polling_run_id, approval_valid, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RESOLVED', ?, 'CURRENT',
        ?, ?, ?, ?, ?, ?, 1, ?
      )
    `,
  updateAcceptedBootstrapReviewCase: `
      UPDATE sync_bootstrap_review_cases
      SET state = 'RESOLVED',
          decision = ?,
          decision_reason = ?,
          reviewer = ?,
          decided_at = ?,
          approved_source_polling_run_id = ?,
          approved_target_polling_run_id = ?,
          approval_valid = 1,
          proposal = ?,
          updated_at = ?
      WHERE id = ?
    `,
  classifyBootstrapTargetOnly: `
      UPDATE sync_bootstrap_review_cases
      SET state = 'RESOLVED', decision = 'CLASSIFY_TARGET_ONLY',
          decision_reason = ?, reviewer = ?, decided_at = ?,
          approval_valid = 1, proposal = ?,
          approved_source_polling_run_id = ?,
          approved_target_polling_run_id = ?,
          updated_at = ?
      WHERE id = ?
    `,
  recordBootstrapPairingDecision: `
        UPDATE sync_bootstrap_review_cases
        SET state = ?, decision = ?, decision_reason = ?, reviewer = ?,
            decided_at = ?,
            approved_source_polling_run_id = ?,
            approved_target_polling_run_id = ?,
            approval_valid = ?, proposal = ?, updated_at = ?
        WHERE id = ?
      `,
  updateBootstrapDeliveryStatus: `
          UPDATE sync_bootstrap_runs
          SET delivery_status = ?
          WHERE id = ?
        `,
  startBootstrapRun: `
          UPDATE sync_bootstrap_runs SET status = 'BOOTSTRAPPING'
          WHERE id = ? AND status = 'AWAITING_START'
        `,
  resetBootstrapDeliveryError: `
      UPDATE sync_bootstrap_runs
      SET delivery_status = ?, delivery_error = NULL
      WHERE id = ?
    `,
  failBootstrapRun: `
          UPDATE sync_bootstrap_runs SET status = 'FAILED',
            error_message = ?, completed_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND status IN (
              'BOOTSTRAPPING', 'AWAITING_REVIEW', 'AWAITING_ACTIVATION'
            )
        `,
  advanceBootstrapRunPhase: `
      UPDATE sync_bootstrap_runs
      SET status = ?
      WHERE id = ? AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
    `,
  activateBootstrapRun: `
      UPDATE sync_bootstrap_runs
      SET status = 'SUCCESS', activated_by = ?, activation_reason = ?,
          activated_source_polling_run_id = ?,
          activated_target_polling_run_id = ?,
          maximum_snapshot_age_ms = ?, activated_at = ?,
          completed_at = COALESCE(completed_at, ?)
      WHERE id = ?
        AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
    `,
  updateSyncBootstrapRunsSetSourcePollingRunIdById: `
      UPDATE sync_bootstrap_runs
      SET source_polling_run_id = ?, target_polling_run_id = ?,
          status = ?, report = ?, completed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `,
  updateSyncLogsSetReconciliationStateById: `
            UPDATE sync_logs
            SET reconciliation_state = ?,
                reconciled_at = CASE WHEN ? = 'MAPPED'
                  THEN COALESCE(reconciled_at, CURRENT_TIMESTAMP)
                  ELSE NULL END
            WHERE id = ?
          `,
  updateSyncRunsSetPhaseByIdAndLeaseOwner: `
    UPDATE sync_runs
    SET phase = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND lease_owner = ? AND completed_at IS NULL
      AND (?::timestamptz IS NULL OR lease_expires_at > ?::timestamptz)
  `,
  updateSyncRunsSetPhaseById: `
          UPDATE sync_runs
          SET phase = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `,
  updateSyncRunsSetPhaseByTriggerId: `
      UPDATE sync_runs
      SET phase = 'COMPLETE', completed_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP, lease_owner = NULL,
          lease_expires_at = NULL
      WHERE trigger_id = ?
    `,
  disableSyncScheduleForBootstrap: `
          UPDATE sync_schedules SET enabled = 0,
            updated_at = CURRENT_TIMESTAMP WHERE process_name = ?
        `,
  restoreSyncScheduleAfterBootstrap: `
        UPDATE sync_schedules
        SET enabled = ?, bootstrap_was_enabled = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `,
  updateSyncSchedulesSetActiveRunIdByActiveRunIdAndTriggerId: `
      UPDATE sync_schedules
      SET active_run_id = NULL, last_occurrence_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE active_run_id = (
        SELECT id FROM sync_runs WHERE trigger_id = ?
      )
    `,
  updateSyncSchedulesSetRecurrenceByProcessName: `
        UPDATE sync_schedules
        SET recurrence = ?, time_zone = ?, next_due_at = ?,
            revision = revision + 1,
            updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `,
  updateSyncSchedulesSetRecurrenceByProcessNameAndRevision: `
        UPDATE sync_schedules
        SET recurrence = ?, time_zone = ?, next_due_at = ?,
            revision = revision + 1,
            updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ? AND revision = ?
      `,
  updateSyncSchedulesSetActiveRunIdByProcessName: `
        UPDATE sync_schedules
        SET active_run_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `,
  updateSyncSchedulesSetBootstrapWasEnabledByProcessName: `
        UPDATE sync_schedules
        SET bootstrap_was_enabled = ?,
            enabled = ?,
            revision = revision + ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `,
  updateSyncSchedulesSetNextDueAtByProcessName: `
          UPDATE sync_schedules
          SET next_due_at = ?, updated_at = CURRENT_TIMESTAMP
          WHERE process_name = ?
        `,
        registerSyncScheduleStorage: `
          INSERT INTO sync_schedules (
            process_name, source_system, event_type, bootstrap_policy, recurrence,
            time_zone, enabled, next_due_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(process_name) DO NOTHING
        `,
        updateSyncSchedulePolicyStorage: `
          UPDATE sync_schedules
          SET bootstrap_policy = ?,
              revision = revision + CASE WHEN bootstrap_policy != ? THEN 1 ELSE 0 END,
              updated_at = CURRENT_TIMESTAMP
          WHERE process_name = ?
        `,
        applySyncScheduleBootstrapGateStorage: `
          UPDATE sync_schedules
          SET bootstrap_was_enabled = CASE
                WHEN ? THEN COALESCE(bootstrap_was_enabled, enabled)
                ELSE NULL
              END,
              enabled = CASE
                WHEN ? THEN 0
                ELSE COALESCE(bootstrap_was_enabled, enabled)
              END,
              updated_at = CURRENT_TIMESTAMP
          WHERE process_name = ?
        `,
        applySyncScheduleIntentStorage: `
          UPDATE sync_schedules
          SET bootstrap_was_enabled = ?,
              enabled = ?,
              next_due_at = COALESCE(?, next_due_at),
              revision = revision + ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE process_name = ?
        `,
        attachSyncScheduleOccurrenceStorage: `
          UPDATE sync_schedules
          SET next_due_at = COALESCE(?, next_due_at),
              last_occurrence_at = ?,
              active_run_id = ?,
              lease_owner = ?,
              lease_expires_at = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE process_name = ?
        `,
        preserveSyncScheduleOccurrenceStorage: `
          UPDATE sync_schedules
          SET next_due_at = ?,
              active_run_id = NULL,
              lease_owner = NULL,
              lease_expires_at = NULL,
              updated_at = CURRENT_TIMESTAMP
          WHERE process_name = ?
        `,
        claimSyncScheduleLeaseStorage: `
          UPDATE sync_schedules
          SET lease_owner = ?,
              lease_expires_at = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE process_name = ? AND active_run_id = ?
        `,
        renewSyncScheduleLeaseStorage: `
          UPDATE sync_schedules
          SET lease_expires_at = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE process_name = ?
            AND active_run_id = ?
            AND lease_owner = ?
        `,
        releaseSyncScheduleLeaseStorage: `
          UPDATE sync_schedules
          SET lease_owner = NULL,
              lease_expires_at = NULL,
              updated_at = CURRENT_TIMESTAMP
          WHERE process_name = ?
            AND active_run_id = ?
            AND lease_owner = ?
        `,
        completeSyncScheduleOccurrenceStorage: `
          UPDATE sync_schedules
          SET active_run_id = NULL,
              lease_owner = NULL,
              lease_expires_at = NULL,
              updated_at = CURRENT_TIMESTAMP
          WHERE process_name = ? AND active_run_id = ?
        `,
        claimSyncOccurrenceStorage: `
          UPDATE sync_runs
          SET lease_owner = ?,
              lease_expires_at = ?,
              attempts = attempts + 1,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND completed_at IS NULL
            AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
        `,
        renewSyncOccurrenceStorage: `
          UPDATE sync_runs
          SET lease_expires_at = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND completed_at IS NULL
            AND lease_owner = ?
            AND lease_expires_at > ?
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
            AND (?::timestamptz IS NULL
              OR lease_expires_at > ?::timestamptz)
        `,
        finalizeSyncOccurrenceStorage: `
          UPDATE sync_runs
          SET phase = ?,
              error_message = NULL,
              completed_at = CURRENT_TIMESTAMP,
              lease_owner = NULL,
              lease_expires_at = NULL,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND completed_at IS NULL AND lease_owner IS NOT NULL
        `,
        updateFinalSyncOccurrenceStorage: `
          UPDATE sync_runs
          SET phase = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `,
        createSyncOccurrenceStorage: `
          INSERT INTO sync_runs (
            id, process_name, scheduled_occurrence_at, trigger_id, phase,
            attempts, lease_owner, lease_expires_at
          ) VALUES (?, ?, ?, ?, 'PENDING_POLL', ?, ?, ?)
        `,
  updateTriggerStatusFromActionResult: `
          UPDATE triggers SET status = ? WHERE id = ?
        `,
  updateTriggersSetRawPayloadById: `
        UPDATE triggers SET raw_payload = ? WHERE id = ?
      `,
  completeBootstrapActivationTrigger: `
        UPDATE triggers
        SET status = 'processed'
        WHERE id = ?
      `,
  selectActiveReconciliationMapping: `
      SELECT internal_id FROM mappings
      WHERE entity_id = ? AND system_id = ? AND external_id = ?
        AND state != 'ARCHIVED'
      ORDER BY CASE state WHEN 'MAPPED' THEN 0
        WHEN 'PENDING_MANUAL_REVIEW' THEN 1 ELSE 2 END,
        updated_at DESC LIMIT 1
    `,
  selectSpecificReconciliationMapping: `
      SELECT internal_id FROM mappings
      WHERE entity_id = ? AND system_id = ? AND external_id = ?
        AND state = ?
      ORDER BY CASE state WHEN 'MAPPED' THEN 0
        WHEN 'PENDING_MANUAL_REVIEW' THEN 1 ELSE 2 END,
        updated_at DESC LIMIT 1
    `,
  updateDesiredProjectionsSetSourcePresentByEntityIdAndSourceSystemId: `
      UPDATE desired_projections
      SET source_present = 0, polling_run_id = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ? AND source_system_id = ?
        AND target_system_id = ?
    `,
  markMissingDesiredProjectionsAbsent: '',
  archiveUnseenSyncMappings: '',
  selectSyncSchedules: `
    SELECT process_name, enabled, next_due_at, active_run_id,
           lease_owner, lease_expires_at
    FROM sync_schedules
    ORDER BY process_name
  `,
  selectSyncRuns: `
    SELECT id, process_name, phase, attempts, lease_owner,
           lease_expires_at, updated_at
    FROM sync_runs
    WHERE completed_at IS NULL
    ORDER BY created_at
  `,
  selectPollingRuns: `
    SELECT
      COALESCE(SUM(
        CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END
      ), 0)::integer AS success,
      COALESCE(SUM(
        CASE WHEN status <> 'SUCCESS' THEN 1 ELSE 0 END
      ), 0)::integer AS incomplete,
      COALESCE(SUM(record_count), 0)::integer AS records
    FROM polling_runs
  `,
  selectActions: `
    SELECT status, COUNT(*)::integer AS count
    FROM actions
    GROUP BY status
  `,
  selectResults: `
    SELECT COALESCE(SUM(
      CASE WHEN status = 'RETRY_PENDING' THEN 1 ELSE 0 END
    ), 0)::integer AS count
    FROM results
  `,
  selectActionDeliveryAttemptsByAttemptNumber: `
    SELECT COUNT(*)::integer AS count
    FROM action_delivery_attempts AS latest
    WHERE latest.ambiguous = 1
      AND latest.attempt_number = (
        SELECT MAX(attempt.attempt_number)
        FROM action_delivery_attempts AS attempt
        WHERE attempt.action_id = latest.action_id
      )
  `,
  selectSyncLogs: `
    SELECT id, sync_run_id, source, reason, created_at
    FROM (
      SELECT id, sync_run_id, 'NORMAL_SYNC' AS source,
             reconciliation_state AS reason, created_at
      FROM sync_logs
      WHERE reconciliation_state = 'PENDING_MANUAL_REVIEW'
      UNION ALL
      SELECT review.id, bootstrap.sync_run_id, 'BOOTSTRAP' AS source,
             'OPEN_BOOTSTRAP_REVIEW' AS reason, review.created_at
      FROM sync_bootstrap_review_cases AS review
      INNER JOIN sync_bootstrap_runs AS bootstrap
        ON bootstrap.id = review.bootstrap_run_id
      WHERE review.state = 'OPEN'
    ) AS oldest
    ORDER BY created_at
    LIMIT 1
  `,
};

export function resolveRemoteSyncStatement(
  operation: RemoteSyncPersistenceStatement,
  parameters: readonly unknown[],
): string {
  if (operation === 'markMissingDesiredProjectionsAbsent') {
    const placeholders = parameters.slice(4).map(() => '?').join(', ');
    return `
      UPDATE desired_projections
      SET source_present = 0, polling_run_id = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ? AND source_system_id = ?
        AND target_system_id = ?
        AND source_external_id NOT IN (${placeholders})
    `;
  }
  if (operation === 'archiveUnseenSyncMappings') {
    const placeholders = parameters.slice(2).map(() => '?').join(', ');
    return `
      UPDATE mappings SET state = 'ARCHIVED',
        updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ? AND system_id = ? AND state != 'ARCHIVED'
        AND external_id NOT IN (${placeholders})
    `;
  }
  return remoteSyncSql[operation];
}

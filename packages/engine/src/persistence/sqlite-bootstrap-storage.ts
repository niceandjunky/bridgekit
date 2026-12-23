// SPDX-License-Identifier: Apache-2.0
import type {
  SyncBootstrapOutcome,
  SyncBootstrapReport,
  SyncBootstrapReviewDecision,
} from '../contracts/sync-persistence.js';
import {
  normalizeSyncBootstrapInspectionReview,
  normalizeSyncBootstrapProposalOutcome,
  normalizeSyncBootstrapProposalReview,
  normalizeSyncStorageBoolean,
  normalizeSyncStorageNumber,
  normalizeSyncStorageTimestamp,
  parseSyncStorageJsonObject,
  runSyncStorageOperation,
  syncStorageMutationOutcome,
  syncStorageSnapshot,
  type SyncBootstrapActivationEvidenceStorageSnapshot,
  type SyncBootstrapEvidenceLogStorageSnapshot,
  type SyncBootstrapInspectionStorageSnapshot,
  type SyncBootstrapStorageRun,
  type SyncStorageBootstrapCapabilities,
} from './sync-storage-capabilities.js';
import type {
  SqlitePersistenceStorage,
  SqliteRow,
} from './sqlite-shared.js';

export function buildBootstrapEvidence(
  record: {
    systemId: string;
    externalId: string;
    candidateIds: string[];
  },
  logsByRecord: ReadonlyMap<string, SyncBootstrapEvidenceLogStorageSnapshot>,
): Record<string, unknown> {
  const ownLog = logsByRecord.get(
    `${record.systemId}:${record.externalId}`,
  );
  if (ownLog === undefined) {
    throw new Error(
      `Bootstrap Sync Log ${record.systemId}:${record.externalId} was not found`,
    );
  }
  const candidates = [...logsByRecord.values()]
    .filter((candidate) =>
      candidate.systemId !== record.systemId &&
      record.candidateIds.includes(candidate.externalId),
    )
    .map((candidate) => ({
      systemId: candidate.systemId,
      systemRecordId: candidate.externalId,
      syncLogId: candidate.id,
      pollingRunId: candidate.pollingRunId,
      normalized: candidate.identityProjection,
    }))
    .sort((left, right) =>
      left.systemRecordId.localeCompare(right.systemRecordId),
    );
  return {
    systemId: ownLog.systemId,
    systemRecordId: ownLog.externalId,
    syncLogId: ownLog.id,
    pollingRunId: ownLog.pollingRunId,
    normalized: ownLog.identityProjection,
    candidates,
  };
}
export function buildBootstrapProposal(
  record: SyncBootstrapReport['records'][number],
  evidence: Record<string, unknown>,
  snapshotLogs: readonly SyncBootstrapEvidenceLogStorageSnapshot[],
  sourceSystemId: string,
  targetSystemId: string,
): Record<string, unknown> {
  if (record.outcome === 'UNMANAGED') {
    return {
      kind: 'CLASSIFY_TARGET',
      classification: 'UNMANAGED',
      systemRecordId: record.externalId,
      stale: true,
      staleLabel: 'LAST_OBSERVED_CANDIDATE_EVIDENCE',
    };
  }
  if (record.outcome === 'PLANNED_CREATE') {
    const sourceLog = snapshotLogs.find(
      ({ systemId, externalId }) =>
        systemId === sourceSystemId &&
        externalId === record.externalId,
    );
    return {
      kind: 'CREATE',
      sourceSystemRecordId: record.externalId,
      payload: sourceLog === undefined
        ? {}
        : sourceLog.transferProjection,
    };
  }
  const candidates = evidence.candidates as Array<{
    systemId: string;
    systemRecordId: string;
  }>;
  const targetCandidates = candidates
    .filter(({ systemId }) => systemId === targetSystemId)
    .map(({ systemRecordId }) => systemRecordId);
  const sourceCandidates = candidates
    .filter(({ systemId }) => systemId === sourceSystemId)
    .map(({ systemRecordId }) => systemRecordId);
  const isSourceRecord = record.systemId === sourceSystemId;
  const sourceSystemRecordId = isSourceRecord
    ? record.externalId
    : sourceCandidates[0];
  const candidateSystemRecordIds = isSourceRecord
    ? targetCandidates
    : sourceCandidates;
  const sourceLog = snapshotLogs.find(
    ({ systemId, externalId }) =>
      systemId === sourceSystemId &&
      externalId === sourceSystemRecordId,
  );
  return {
    kind: record.outcome === 'AUTO_MATCH'
      ? 'APPROVE_MAPPING'
      : 'REVIEW_MAPPING',
    sourceSystemRecordId,
    targetSystemRecordId: isSourceRecord
      ? targetCandidates[0]
      : record.externalId,
    candidateSystemRecordIds,
    mappingKey: 'System Record ID',
    payload: sourceLog === undefined
      ? {}
      : sourceLog.transferProjection,
  };
}

export function createSqliteBootstrapStorageCapabilities(
  persistence: Pick<SqlitePersistenceStorage, 'prepare'>,
): SyncStorageBootstrapCapabilities {
  return {
      inspect: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'inspect',
        },
        execute: () => {
          const run = (
            input.bootstrapRunId === undefined
              ? persistence.prepare(`
                  SELECT *
                  FROM sync_bootstrap_runs
                  WHERE process_name = ?
                  ORDER BY started_at DESC, rowid DESC
                  LIMIT 1
                `).get<SqliteBootstrapStorageRow>(input.processName)
              : persistence.prepare(`
                  SELECT *
                  FROM sync_bootstrap_runs
                  WHERE id = ?
                `).get<SqliteBootstrapStorageRow>(input.bootstrapRunId)
          );
          if (run === undefined) {
            return syncStorageSnapshot<SyncBootstrapInspectionStorageSnapshot>(
              undefined,
            );
          }
          const reviewCases = persistence.prepare(`
            SELECT id, bootstrap_run_id, system_id, external_id, reason,
                   outcome, state, candidate_ids, snapshot_status, proposal,
                   updated_at
            FROM sync_bootstrap_review_cases
            WHERE bootstrap_run_id = ?
            ORDER BY id
          `).all<SqliteBootstrapInspectionReviewRow>(run.id).map((reviewCase) =>
            normalizeSyncBootstrapInspectionReview({
              id: reviewCase.id,
              bootstrapRunId: reviewCase.bootstrap_run_id,
              identity: {
                systemId: reviewCase.system_id,
                externalId: reviewCase.external_id,
              },
              reason: reviewCase.reason,
              outcome: reviewCase.outcome,
              state: reviewCase.state,
              candidateRecordIds: reviewCase.candidate_ids,
              snapshotStatus: reviewCase.snapshot_status,
              proposal: reviewCase.proposal,
              updatedAt: reviewCase.updated_at,
            })
          ) as SyncBootstrapInspectionStorageSnapshot['reviewCases'];
          const schedule = persistence.prepare(`
            SELECT enabled, next_due_at
            FROM sync_schedules
            WHERE process_name = ?
          `).get(input.processName) as
            | { enabled: number; next_due_at: string }
            | undefined;
          const activation = persistence.prepare(`
            SELECT
              triggers.id,
              COUNT(actions.id) AS action_count,
              COALESCE(SUM(
                CASE WHEN actions.status = 'PENDING' THEN 1 ELSE 0 END
              ), 0) AS pending_count,
              COALESCE(SUM(
                CASE WHEN actions.status = 'PROCESSING' THEN 1 ELSE 0 END
              ), 0) AS processing_count,
              COALESCE(SUM(
                CASE WHEN actions.status = 'SUCCESS' THEN 1 ELSE 0 END
              ), 0) AS success_count,
              COALESCE(SUM(
                CASE WHEN actions.status = 'FAILED' THEN 1 ELSE 0 END
              ), 0) AS failed_count
            FROM triggers
            LEFT JOIN actions ON actions.transaction_id = triggers.id
            WHERE triggers.id = ?
            GROUP BY triggers.id
          `).get(run.id) as
            | {
                id: string;
                action_count: number;
                pending_count: number;
                processing_count: number;
                success_count: number;
                failed_count: number;
              }
            | undefined;
          return syncStorageSnapshot({
            run: {
              bootstrapRunId: run.id,
              processName: run.process_name,
              status: run.status,
              syncRunId: run.sync_run_id,
              startedAt: run.started_at,
              completedAt: run.completed_at,
              errorMessage: run.error_message,
              sourceSystemId: run.source_system_id,
              targetSystemId: run.target_system_id,
              entityId: run.entity_id,
              sourcePollingRunId: run.source_polling_run_id,
              targetPollingRunId: run.target_polling_run_id,
              scheduleWasEnabled: run.schedule_was_enabled === null
                ? null
                : normalizeSyncStorageBoolean(run.schedule_was_enabled),
              deliveryStatus: run.delivery_status,
              report: run.report === null
                ? null
                : parseSyncStorageJsonObject(
                    run.report,
                    `Bootstrap run ${run.id} report`,
                  ),
            },
            reviewCases,
            schedule: schedule === undefined
              ? undefined
              : {
                  enabled: normalizeSyncStorageBoolean(schedule.enabled),
                  nextDueAt: schedule.next_due_at,
                },
            activation: activation === undefined
              ? undefined
              : {
                  triggerId: activation.id,
                  actionCount: normalizeSyncStorageNumber(
                    activation.action_count,
                  ),
                  pendingCount: normalizeSyncStorageNumber(
                    activation.pending_count,
                  ),
                  processingCount: normalizeSyncStorageNumber(
                    activation.processing_count,
                  ),
                  successCount: normalizeSyncStorageNumber(
                    activation.success_count,
                  ),
                  failedCount: normalizeSyncStorageNumber(
                    activation.failed_count,
                  ),
                },
          });
        },
      }),
      load: ({ bootstrapRunId }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'load',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT id, process_name, status, started_at, completed_at,
              error_message
            FROM sync_bootstrap_runs
            WHERE id = ?
          `).get<{
            id: string;
            process_name: string;
            status: string;
            started_at: string;
            completed_at: string | null;
            error_message: string | null;
          }>(bootstrapRunId);
          return syncStorageSnapshot(row === undefined ? undefined : {
            bootstrapRunId: row.id,
            processName: row.process_name,
            status: row.status,
            startedAt: requireSqliteSyncTimestamp(row.started_at),
            completedAt: normalizeSyncStorageTimestamp(row.completed_at),
            errorMessage: row.error_message,
          });
        },
      }),
      loadLatest: ({ processName }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadLatest',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT *
            FROM sync_bootstrap_runs
            WHERE process_name = ?
            ORDER BY started_at DESC, rowid DESC
            LIMIT 1
          `).get(processName) as SqliteBootstrapStorageRow | undefined;
          return syncStorageSnapshot(
            row === undefined ? undefined : sqliteBootstrapStorageRun(row),
          );
        },
      }),
      loadLatestForUpdate: ({ processName }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadLatestForUpdate',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT *
            FROM sync_bootstrap_runs
            WHERE process_name = ?
            ORDER BY started_at DESC, rowid DESC
            LIMIT 1
          `).get(processName) as SqliteBootstrapStorageRow | undefined;
          return syncStorageSnapshot(
            row === undefined ? undefined : sqliteBootstrapStorageRun(row),
          );
        },
      }),
      loadForUpdate: ({ bootstrapRunId }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadForUpdate',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT *
            FROM sync_bootstrap_runs
            WHERE id = ?
          `).get(bootstrapRunId) as SqliteBootstrapStorageRow | undefined;
          return syncStorageSnapshot(
            row === undefined ? undefined : sqliteBootstrapStorageRun(row),
          );
        },
      }),
      loadSnapshots: ({ bootstrapRunId }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadSnapshots',
        },
        execute: () => {
          const row = persistence.prepare(`
            SELECT source_polling_run_id, target_polling_run_id
            FROM sync_bootstrap_runs
            WHERE id = ?
              AND source_polling_run_id IS NOT NULL
              AND target_polling_run_id IS NOT NULL
          `).get(bootstrapRunId) as
            | {
                source_polling_run_id: string;
                target_polling_run_id: string;
              }
            | undefined;
          return syncStorageSnapshot(row === undefined ? undefined : {
            sourcePollingRunId: row.source_polling_run_id,
            targetPollingRunId: row.target_polling_run_id,
          });
        },
      }),
      loadRequirement: ({ processName }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadRequirement',
        },
        execute: () => {
          const latest = persistence.prepare(`
            SELECT status
            FROM sync_bootstrap_runs
            WHERE process_name = ?
            ORDER BY started_at DESC, rowid DESC
            LIMIT 1
          `).get(processName) as
            | { status: SyncBootstrapStorageRun['status'] }
            | undefined;
          const schedule = persistence.prepare(`
            SELECT bootstrap_policy
            FROM sync_schedules
            WHERE process_name = ?
          `).get(processName) as
            | { bootstrap_policy: 'none' | 'required-once' }
            | undefined;
          const successful = persistence.prepare(`
            SELECT 1
            FROM sync_bootstrap_runs
            WHERE process_name = ? AND status = 'SUCCESS'
            LIMIT 1
          `).get(processName);
          return {
            policy: schedule?.bootstrap_policy,
            latestStatus: latest?.status,
            hasSuccessfulRun: successful !== undefined,
          };
        },
      }),
      beginPolling: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'beginPolling',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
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
              schedule_was_enabled = COALESCE(
                sync_bootstrap_runs.schedule_was_enabled,
                excluded.schedule_was_enabled
              ),
              status = 'BOOTSTRAPPING',
              report = NULL,
              error_message = NULL,
              completed_at = NULL
          `).run(
            effect.bootstrapRunId,
            effect.processName,
            effect.sourceSystemId,
            effect.targetSystemId,
            effect.entityId,
            effect.syncRunId,
            effect.scheduleWasEnabled === null
              ? null
              : Number(effect.scheduleWasEnabled),
          ).changes,
          expectedRows: 1,
        }),
      }),
      admitForStart: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'admitForStart',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            INSERT INTO sync_bootstrap_runs (
              id, process_name, source_system_id, target_system_id,
              entity_id, sync_run_id, status, schedule_was_enabled
            ) VALUES (?, ?, ?, ?, ?, ?, 'AWAITING_START', ?)
          `).run(
            effect.bootstrapRunId,
            effect.processName,
            effect.sourceSystemId,
            effect.targetSystemId,
            effect.entityId,
            effect.syncRunId,
            effect.scheduleWasEnabled === null
              ? null
              : Number(effect.scheduleWasEnabled),
          ).changes,
          expectedRows: 1,
        }),
      }),
      start: ({ bootstrapRunId }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'start',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_runs
            SET status = 'BOOTSTRAPPING'
            WHERE id = ? AND status = 'AWAITING_START'
          `).run(bootstrapRunId).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
      loadProposalEvidence: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadProposalEvidence',
        },
        execute: () => {
          const outcomes = persistence.prepare(`
            SELECT system_id, external_id, outcome, reason, candidate_ids,
                   evidence, proposal
            FROM sync_bootstrap_outcomes
            WHERE bootstrap_run_id = ?
          `).all<SqliteBootstrapProposalOutcomeRow>(
            input.bootstrapRunId,
          ).map((outcome) =>
            normalizeSyncBootstrapProposalOutcome({
              identity: {
                systemId: outcome.system_id,
                externalId: outcome.external_id,
              },
              outcome: outcome.outcome as SyncBootstrapOutcome,
              reason: outcome.reason,
              candidateRecordIds: outcome.candidate_ids,
              evidence: outcome.evidence,
              proposal: outcome.proposal,
            })
          );
          const reviewCases = persistence.prepare(`
            SELECT id, system_id, external_id, outcome, reason,
                   candidate_ids, evidence, proposal, state, decision,
                   decision_reason, reviewer, decided_at,
                   approved_source_polling_run_id,
                   approved_target_polling_run_id, approval_valid
            FROM sync_bootstrap_review_cases
            WHERE bootstrap_run_id = ?
              AND snapshot_status = 'CURRENT'
              ${input.requiredForActivationOnly
                ? "AND required_for_activation = 1"
                : ''}
          `).all<SqliteBootstrapProposalReviewRow>(
            input.bootstrapRunId,
          ).map((reviewCase) =>
            normalizeSyncBootstrapProposalReview({
              reviewCaseId: reviewCase.id,
              identity: {
                systemId: reviewCase.system_id,
                externalId: reviewCase.external_id,
              },
              outcome: reviewCase.outcome as SyncBootstrapOutcome | null,
              reason: reviewCase.reason,
              candidateRecordIds: reviewCase.candidate_ids,
              evidence: reviewCase.evidence,
              proposal: reviewCase.proposal,
              state: reviewCase.state as 'OPEN' | 'RESOLVED',
              decision: reviewCase.decision as
                SyncBootstrapReviewDecision | null,
              decisionReason: reviewCase.decision_reason,
              reviewer: reviewCase.reviewer,
              decidedAt: reviewCase.decided_at,
              sourcePollingRunId:
                reviewCase.approved_source_polling_run_id,
              targetPollingRunId:
                reviewCase.approved_target_polling_run_id,
              approvalValid: reviewCase.approval_valid,
            })
          );
          return { outcomes, reviewCases };
        },
      }),
      persistOutcomeProposal: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'persistOutcomeProposal',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_outcomes
            SET proposal = ?
            WHERE bootstrap_run_id = ?
              AND system_id = ?
              AND external_id = ?
          `).run(
            JSON.stringify(effect.proposal),
            effect.bootstrapRunId,
            effect.identity.systemId,
            effect.identity.externalId,
          ).changes,
          expectedRows: 1,
        }),
      }),
      persistReviewDecision: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'persistReviewDecision',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_review_cases
            SET state = ?,
                decision = ?,
                decision_reason = ?,
                reviewer = ?,
                decided_at = ?,
                approved_source_polling_run_id = ?,
                approved_target_polling_run_id = ?,
                approval_valid = ?,
                proposal = ?,
                updated_at = ?
            WHERE id = ?
          `).run(
            effect.state,
            effect.decision,
            effect.reason,
            effect.reviewer,
            effect.reviewedAt,
            effect.sourcePollingRunId,
            effect.targetPollingRunId,
            Number(effect.approvalValid),
            JSON.stringify(effect.proposal),
            effect.reviewedAt,
            effect.reviewCaseId,
          ).changes,
          expectedRows: 1,
        }),
      }),
      classifyTargetOnly: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'classifyTargetOnly',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_review_cases
            SET state = ?,
                decision = ?,
                decision_reason = ?,
                reviewer = ?,
                decided_at = ?,
                approved_source_polling_run_id = ?,
                approved_target_polling_run_id = ?,
                approval_valid = ?,
                proposal = ?,
                updated_at = ?
            WHERE id = ?
          `).run(
            effect.state,
            effect.decision,
            effect.reason,
            effect.reviewer,
            effect.reviewedAt,
            effect.sourcePollingRunId,
            effect.targetPollingRunId,
            Number(effect.approvalValid),
            JSON.stringify(effect.proposal),
            effect.reviewedAt,
            effect.reviewCaseId,
          ).changes,
          expectedRows: 1,
        }),
      }),
      insertAcceptedReviewCase: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'insertAcceptedReviewCase',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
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
          `).run(
            effect.reviewCaseId,
            effect.bootstrapRunId,
            effect.identity.systemId,
            effect.identity.externalId,
            effect.reason,
            JSON.stringify(effect.candidateRecordIds),
            JSON.stringify(effect.evidence),
            JSON.stringify(effect.proposal),
            effect.outcome,
            Number(effect.requiredForActivation),
            effect.decision,
            effect.decisionReason,
            effect.reviewer,
            effect.decidedAt,
            effect.sourcePollingRunId,
            effect.targetPollingRunId,
            effect.decidedAt,
          ).changes,
          expectedRows: 1,
        }),
      }),
      updateAcceptedReviewCase: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'updateAcceptedReviewCase',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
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
          `).run(
            effect.decision,
            effect.decisionReason,
            effect.reviewer,
            effect.decidedAt,
            effect.sourcePollingRunId,
            effect.targetPollingRunId,
            JSON.stringify(effect.proposal),
            effect.decidedAt,
            effect.reviewCaseId,
          ).changes,
          expectedRows: 1,
        }),
      }),
      loadRefreshEvidence: (input) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'loadRefreshEvidence',
        },
        execute: () => {
          const priorReviews = persistence.prepare(`
            SELECT system_id, external_id, evidence, proposal, decision,
                   decision_reason, reviewer, decided_at,
                   approved_source_polling_run_id,
                   approved_target_polling_run_id, approval_valid
            FROM sync_bootstrap_review_cases
            WHERE bootstrap_run_id = ?
          `).all<SqliteBootstrapRetentionReviewRow>(
            input.bootstrapRunId,
          ).map((review) => ({
            identity: {
              systemId: review.system_id,
              externalId: review.external_id,
            },
            evidence: parseSyncStorageJsonObject(
              review.evidence,
              `Bootstrap review retention ${review.system_id}:` +
                `${review.external_id} evidence`,
            ),
            proposal: parseSyncStorageJsonObject(
              review.proposal,
              `Bootstrap review retention ${review.system_id}:` +
                `${review.external_id} proposal`,
            ),
            decision: review.decision as SyncBootstrapReviewDecision | null,
            decisionReason: review.decision_reason,
            reviewer: review.reviewer,
            decidedAt: review.decided_at,
            sourcePollingRunId: review.approved_source_polling_run_id,
            targetPollingRunId: review.approved_target_polling_run_id,
            approvalValid: normalizeSyncStorageBoolean(
              review.approval_valid,
            ),
          }));
          const logs = persistence.prepare(`
            SELECT id, system_id, external_id, identity_projection,
                   transfer_projection, polling_run_id
            FROM sync_logs
            WHERE polling_run_id IN (?, ?)
          `).all<SqliteBootstrapEvidenceLogRow>(
            input.sourcePollingRunId,
            input.targetPollingRunId,
          ).map((log) => ({
            id: log.id,
            systemId: log.system_id,
            externalId: log.external_id,
            identityProjection: parseSyncStorageJsonObject(
              log.identity_projection,
              'Bootstrap evidence identity projection',
            ),
            transferProjection: parseSyncStorageJsonObject(
              log.transfer_projection,
              'Bootstrap evidence transfer projection',
            ),
            pollingRunId: log.polling_run_id,
          }));
          return { priorReviews, logs };
        },
      }),
      loadActivationReviewState: ({ bootstrapRunId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'bootstrap',
            name: 'loadActivationReviewState',
          },
          execute: () =>
            persistence.prepare(`
              SELECT outcome, state, snapshot_status, decision, approval_valid,
                     approved_source_polling_run_id,
                     approved_target_polling_run_id
              FROM sync_bootstrap_review_cases
              WHERE bootstrap_run_id = ?
                AND required_for_activation = 1
            `).all<SqliteBootstrapActivationReviewRow>(
              bootstrapRunId,
            ).map((reviewCase) => ({
              outcome: reviewCase.outcome as SyncBootstrapOutcome | null,
              state: reviewCase.state,
              snapshotStatus: reviewCase.snapshot_status,
              decision: reviewCase.decision,
              approvalValid: normalizeSyncStorageBoolean(
                reviewCase.approval_valid,
              ),
              sourcePollingRunId:
                reviewCase.approved_source_polling_run_id,
              targetPollingRunId:
                reviewCase.approved_target_polling_run_id,
            })),
        }),
      loadActivationEvidence: ({ bootstrapRunId }) =>
        runSyncStorageOperation({
          operation: {
            dialect: 'sqlite',
            capability: 'bootstrap',
            name: 'loadActivationEvidence',
          },
          execute: () => {
            const run = persistence.prepare(`
              SELECT source_system_id, target_system_id, entity_id,
                     source_polling_run_id, target_polling_run_id
              FROM sync_bootstrap_runs
              WHERE id = ?
                AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
            `).get<SqliteBootstrapActivationRunRow>(bootstrapRunId);
            if (run === undefined) {
              return syncStorageSnapshot<
                SyncBootstrapActivationEvidenceStorageSnapshot
              >(undefined);
            }
            const sourcePolling = persistence.prepare(`
              SELECT record_count
              FROM polling_runs
              WHERE id = ? AND status = 'SUCCESS'
            `).get(run.source_polling_run_id) as
              | { record_count: number }
              | undefined;
            const targetPolling = persistence.prepare(`
              SELECT record_count
              FROM polling_runs
              WHERE id = ? AND status = 'SUCCESS'
            `).get(run.target_polling_run_id) as
              | { record_count: number }
              | undefined;
            const sourceRecords = sourcePolling === undefined
              ? []
              : persistence.prepare(`
                  SELECT external_id, payload, transfer_projection
                  FROM sync_logs
                  WHERE polling_run_id = ?
                    AND system_id = ? AND entity_id = ?
                `).all<SqliteBootstrapSourceRecordRow>(
                  run.source_polling_run_id,
                  run.source_system_id,
                  run.entity_id,
                ).map((record) => ({
                  externalId: record.external_id,
                  payload: parseSyncStorageJsonObject(
                    record.payload,
                    `Bootstrap activation source ` +
                      `${record.external_id} payload`,
                  ),
                  transferProjection: parseSyncStorageJsonObject(
                    record.transfer_projection,
                    `Bootstrap activation source ${record.external_id} ` +
                      'desired projection',
                  ),
                }));
            const targetRecords = targetPolling === undefined
              ? []
              : persistence.prepare(`
                  SELECT external_id, transfer_projection
                  FROM sync_logs
                  WHERE polling_run_id = ?
                    AND system_id = ? AND entity_id = ?
                `).all<SqliteBootstrapTargetRecordRow>(
                  run.target_polling_run_id,
                  run.target_system_id,
                  run.entity_id,
                ).map((record) => ({
                  externalId: record.external_id,
                  transferProjection: parseSyncStorageJsonObject(
                    record.transfer_projection,
                    `Bootstrap activation target ${record.external_id} ` +
                      'delivered projection',
                  ),
                }));
            const outcomes = persistence.prepare(`
              SELECT system_id, external_id, outcome, proposal
              FROM sync_bootstrap_outcomes
              WHERE bootstrap_run_id = ?
            `).all<SqliteBootstrapActivationOutcomeRow>(
              bootstrapRunId,
            ).map((outcome) => ({
              identity: {
                systemId: outcome.system_id,
                externalId: outcome.external_id,
              },
              outcome: outcome.outcome as SyncBootstrapOutcome,
              proposal: parseSyncStorageJsonObject(
                outcome.proposal,
                `Bootstrap activation outcome ${outcome.system_id}:` +
                  `${outcome.external_id} proposal`,
              ),
            }));
            return syncStorageSnapshot({
              sourceSystemId: run.source_system_id,
              targetSystemId: run.target_system_id,
              entityId: run.entity_id,
              sourcePollingRunId: run.source_polling_run_id,
              targetPollingRunId: run.target_polling_run_id,
              sourceRecordCount: sourcePolling === undefined
                ? null
                : normalizeSyncStorageNumber(sourcePolling.record_count),
              targetRecordCount: targetPolling === undefined
                ? null
                : normalizeSyncStorageNumber(targetPolling.record_count),
              sourceRecords,
              targetRecords,
              outcomes,
            });
          },
        }),
      completeActivation: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'completeActivation',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_runs
            SET status = 'SUCCESS',
                activated_by = ?,
                activation_reason = ?,
                activated_source_polling_run_id = source_polling_run_id,
                activated_target_polling_run_id = target_polling_run_id,
                maximum_snapshot_age_ms = ?,
                activated_at = ?,
                completed_at = ?
            WHERE id = ?
              AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
          `).run(
            effect.reviewer,
            effect.reason,
            effect.maximumSnapshotAgeMs,
            effect.activatedAt,
            effect.activatedAt,
            effect.bootstrapRunId,
          ).changes,
          expectedRows: 1,
          zero: 'NO_CHANGE',
        }),
      }),
      updateDeliveryStatus: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'updateDeliveryStatus',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: (
            effect.clearError
              ? persistence.prepare(`
                  UPDATE sync_bootstrap_runs
                  SET delivery_status = ?, delivery_error = NULL
                  WHERE id = ?
                `).run(effect.status, effect.bootstrapRunId)
              : effect.deliveryError !== undefined
                ? persistence.prepare(`
                    UPDATE sync_bootstrap_runs
                    SET delivery_status = ?, delivery_error = ?
                    WHERE id = ?
                  `).run(
                    effect.status,
                    effect.deliveryError,
                    effect.bootstrapRunId,
                  )
                : persistence.prepare(`
                    UPDATE sync_bootstrap_runs
                    SET delivery_status = ?
                    WHERE id = ?
                  `).run(effect.status, effect.bootstrapRunId)
          ).changes,
          expectedRows: 1,
        }),
      }),
      persistRefresh: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'persistRefresh',
        },
        execute: (operation) => {
          const updated = persistence.prepare(`
            UPDATE sync_bootstrap_runs
            SET source_polling_run_id = ?,
                target_polling_run_id = ?,
                status = ?,
                report = ?,
                completed_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `).run(
            effect.sourcePollingRunId,
            effect.targetPollingRunId,
            effect.status,
            JSON.stringify(effect.report),
            effect.bootstrapRunId,
          );
          syncStorageMutationOutcome({
            operation,
            affectedRows: updated.changes,
            expectedRows: 1,
          });
          persistence.prepare(`
            DELETE FROM sync_bootstrap_outcomes
            WHERE bootstrap_run_id = ?
          `).run(effect.bootstrapRunId);
          persistence.prepare(`
            UPDATE sync_bootstrap_review_cases
            SET required_for_activation = 0,
                snapshot_status = 'STALE',
                updated_at = CURRENT_TIMESTAMP
            WHERE bootstrap_run_id = ?
          `).run(effect.bootstrapRunId);
          const insertOutcome = persistence.prepare(`
            INSERT INTO sync_bootstrap_outcomes (
              bootstrap_run_id, system_id, external_id, outcome,
              reason, candidate_ids, evidence, proposal
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const outcome of effect.outcomes) {
            insertOutcome.run(
              effect.bootstrapRunId,
              outcome.identity.systemId,
              outcome.identity.externalId,
              outcome.outcome,
              outcome.reason,
              JSON.stringify(outcome.candidateRecordIds),
              JSON.stringify(outcome.evidence),
              JSON.stringify(outcome.proposal),
            );
          }
          const insertReviewCase = persistence.prepare(`
            INSERT INTO sync_bootstrap_review_cases (
              id, bootstrap_run_id, system_id, external_id,
              reason, candidate_ids, evidence, proposal, outcome,
              required_for_activation, snapshot_status, state, decision,
              decision_reason, reviewer, decided_at,
              approved_source_polling_run_id,
              approved_target_polling_run_id, approval_valid, updated_at
            ) VALUES (
              ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CURRENT', ?, ?, ?, ?, ?, ?, ?,
              ?, CURRENT_TIMESTAMP
            )
            ON CONFLICT(bootstrap_run_id, system_id, external_id) DO UPDATE SET
              reason = excluded.reason,
              candidate_ids = excluded.candidate_ids,
              evidence = excluded.evidence,
              proposal = excluded.proposal,
              outcome = excluded.outcome,
              required_for_activation = excluded.required_for_activation,
              snapshot_status = 'CURRENT',
              state = excluded.state,
              decision = excluded.decision,
              decision_reason = excluded.decision_reason,
              reviewer = excluded.reviewer,
              decided_at = excluded.decided_at,
              approved_source_polling_run_id =
                excluded.approved_source_polling_run_id,
              approved_target_polling_run_id =
                excluded.approved_target_polling_run_id,
              approval_valid = excluded.approval_valid,
              updated_at = CURRENT_TIMESTAMP
          `);
          for (const reviewCase of effect.reviewCases) {
            insertReviewCase.run(
              reviewCase.reviewCaseId,
              effect.bootstrapRunId,
              reviewCase.identity.systemId,
              reviewCase.identity.externalId,
              reviewCase.reason,
              JSON.stringify(reviewCase.candidateRecordIds),
              JSON.stringify(reviewCase.evidence),
              JSON.stringify(reviewCase.proposal),
              reviewCase.outcome,
              Number(reviewCase.requiredForActivation),
              reviewCase.state,
              reviewCase.decision,
              reviewCase.decisionReason,
              reviewCase.reviewer,
              reviewCase.decidedAt,
              reviewCase.sourcePollingRunId,
              reviewCase.targetPollingRunId,
              Number(reviewCase.approvalValid),
            );
          }
          return { kind: 'APPLIED' as const, affectedRows: 1 };
        },
      }),
      setPhase: ({ bootstrapRunId, phase }) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'setPhase',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_runs
            SET status = ?
            WHERE id = ?
              AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
          `).run(phase, bootstrapRunId).changes,
          expectedRows: 1,
        }),
      }),
      fail: (effect) => runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'bootstrap',
          name: 'fail',
        },
        conflictOnKnownDuplicate: true,
        execute: (storageOperation) => syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: persistence.prepare(`
            UPDATE sync_bootstrap_runs
            SET status = 'FAILED', error_message = ?,
              completed_at = CURRENT_TIMESTAMP
            WHERE id = ? AND status IN (
              'BOOTSTRAPPING', 'AWAITING_REVIEW', 'AWAITING_ACTIVATION'
            )
          `).run(effect.errorMessage, effect.bootstrapRunId).changes,
          expectedRows: 1,
          zero: 'CONFLICT',
        }),
      }),
    };
}

function requireSqliteSyncTimestamp(value: unknown): string {
    const timestamp = normalizeSyncStorageTimestamp(value);
    if (timestamp === null) throw new Error('Expected a timestamp');
    return timestamp;
}

interface SqliteBootstrapInspectionReviewRow extends SqliteRow {
  readonly id: string;
  readonly bootstrap_run_id: string;
  readonly system_id: string;
  readonly external_id: string;
  readonly reason: string;
  readonly outcome: string | null;
  readonly state: 'OPEN' | 'RESOLVED';
  readonly candidate_ids: unknown;
  readonly snapshot_status: 'CURRENT' | 'STALE';
  readonly proposal: unknown;
  readonly updated_at: unknown;
}

interface SqliteBootstrapProposalOutcomeRow extends SqliteRow {
  readonly system_id: string;
  readonly external_id: string;
  readonly outcome: SyncBootstrapOutcome;
  readonly reason: string;
  readonly candidate_ids: unknown;
  readonly evidence: unknown;
  readonly proposal: unknown;
}

interface SqliteBootstrapProposalReviewRow extends SqliteRow {
  readonly id: string;
  readonly system_id: string;
  readonly external_id: string;
  readonly outcome: SyncBootstrapOutcome | null;
  readonly reason: string;
  readonly candidate_ids: unknown;
  readonly evidence: unknown;
  readonly proposal: unknown;
  readonly state: 'OPEN' | 'RESOLVED';
  readonly decision: SyncBootstrapReviewDecision | null;
  readonly decision_reason: string | null;
  readonly reviewer: string | null;
  readonly decided_at: string | null;
  readonly approved_source_polling_run_id: string | null;
  readonly approved_target_polling_run_id: string | null;
  readonly approval_valid: unknown;
}

interface SqliteBootstrapRetentionReviewRow extends SqliteRow {
  readonly system_id: string;
  readonly external_id: string;
  readonly evidence: unknown;
  readonly proposal: unknown;
  readonly decision: SyncBootstrapReviewDecision | null;
  readonly decision_reason: string | null;
  readonly reviewer: string | null;
  readonly decided_at: string | null;
  readonly approved_source_polling_run_id: string | null;
  readonly approved_target_polling_run_id: string | null;
  readonly approval_valid: unknown;
}

interface SqliteBootstrapEvidenceLogRow extends SqliteRow {
  readonly id: string;
  readonly system_id: string;
  readonly external_id: string;
  readonly identity_projection: unknown;
  readonly transfer_projection: unknown;
  readonly polling_run_id: string;
}

interface SqliteBootstrapActivationReviewRow extends SqliteRow {
  readonly outcome: SyncBootstrapOutcome | null;
  readonly state: 'OPEN' | 'RESOLVED';
  readonly snapshot_status: 'CURRENT' | 'STALE';
  readonly decision: SyncBootstrapReviewDecision | null;
  readonly approval_valid: unknown;
  readonly approved_source_polling_run_id: string | null;
  readonly approved_target_polling_run_id: string | null;
}

interface SqliteBootstrapActivationRunRow extends SqliteRow {
  readonly source_system_id: string;
  readonly target_system_id: string;
  readonly entity_id: string;
  readonly source_polling_run_id: string;
  readonly target_polling_run_id: string;
}

interface SqliteBootstrapSourceRecordRow extends SqliteRow {
  readonly external_id: string;
  readonly payload: unknown;
  readonly transfer_projection: unknown;
}

interface SqliteBootstrapTargetRecordRow extends SqliteRow {
  readonly external_id: string;
  readonly transfer_projection: unknown;
}

interface SqliteBootstrapActivationOutcomeRow extends SqliteRow {
  readonly system_id: string;
  readonly external_id: string;
  readonly outcome: SyncBootstrapOutcome;
  readonly proposal: unknown;
}

interface SqliteBootstrapStorageRow {
  readonly id: string;
  readonly process_name: string;
  readonly status: SyncBootstrapStorageRun['status'];
  readonly sync_run_id: string;
  readonly started_at: string;
  readonly completed_at: string | null;
  readonly error_message: string | null;
  readonly source_system_id: string;
  readonly target_system_id: string | null;
  readonly entity_id: string | null;
  readonly source_polling_run_id: string | null;
  readonly target_polling_run_id: string | null;
  readonly schedule_was_enabled: number | null;
  readonly delivery_status: 'PENDING' | 'SUCCESS' | 'FAILED' | null;
  readonly report: string | null;
}

function sqliteBootstrapStorageRun(
  row: SqliteBootstrapStorageRow,
): SyncBootstrapStorageRun {
  return {
    bootstrapRunId: row.id,
    processName: row.process_name,
    status: row.status,
    syncRunId: row.sync_run_id,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    errorMessage: row.error_message,
    sourceSystemId: row.source_system_id,
    targetSystemId: row.target_system_id,
    entityId: row.entity_id,
    sourcePollingRunId: row.source_polling_run_id,
    targetPollingRunId: row.target_polling_run_id,
    scheduleWasEnabled: row.schedule_was_enabled === null
      ? null
      : normalizeSyncStorageBoolean(row.schedule_was_enabled),
    deliveryStatus: row.delivery_status,
    report: row.report === null
      ? null
      : parseSyncStorageJsonObject(
          row.report,
          `Bootstrap run ${row.id} report`,
        ),
  };
}

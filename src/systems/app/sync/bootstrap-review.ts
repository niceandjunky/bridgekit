// SPDX-License-Identifier: Apache-2.0
import type { DatabaseConnection } from '../../../engine/persistence/database.js';
import type {
  ActivateBootstrapReviewInput,
  ActivatedBootstrapReview,
  ApproveBootstrapMappingInput,
  ClassifyBootstrapLearningOnlyInput,
} from '../../../engine/contracts/sync-persistence.js';

export type {
  ActivateBootstrapReviewInput,
  ActivatedBootstrapReview,
  ApproveBootstrapMappingInput,
  ClassifyBootstrapLearningOnlyInput,
} from '../../../engine/contracts/sync-persistence.js';

interface ReviewCaseRow {
  id: string;
  system_id: string;
  external_id: string;
  candidate_ids: string;
  proposal: string;
  required_for_activation: number;
  snapshot_status: string;
}

export interface BootstrapMappingDecisionResult {
  resolvedCaseCount: number;
  sourceSystemRecordId: string;
  targetSystemRecordId: string;
}

export function approveBootstrapMapping(
  database: DatabaseConnection,
  input: ApproveBootstrapMappingInput,
): BootstrapMappingDecisionResult {
  return resolveBootstrapPairing(database, input, 'APPROVE_MAPPING');
}

export function rejectBootstrapPairing(
  database: DatabaseConnection,
  input: ApproveBootstrapMappingInput,
): BootstrapMappingDecisionResult {
  return resolveBootstrapPairing(database, input, 'REJECT_PAIRING');
}

export function classifyBootstrapLearningOnly(
  database: DatabaseConnection,
  input: ClassifyBootstrapLearningOnlyInput,
): void {
  const reviewer = input.reviewer.trim();
  const reason = input.reason.trim();
  if (reviewer.length === 0 || reason.length === 0) {
    throw new Error('Bootstrap review requires a reviewer and reason');
  }

  database.transaction(() => {
    const run = getReviewableBootstrapRun(database, input.bootstrapRunId);
    const reviewCase = database.prepare(`
      SELECT id, proposal
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND system_id = 'system-learning'
        AND external_id = ?
        AND outcome = 'UNMANAGED'
        AND required_for_activation = 1
        AND snapshot_status = 'CURRENT'
    `).get(
      input.bootstrapRunId,
      input.targetSystemRecordId,
    ) as { id: string; proposal: string } | undefined;
    if (reviewCase === undefined) {
      throw new Error(
        `Learning-only record ${input.targetSystemRecordId} ` +
          'is not a current bootstrap review case',
      );
    }
    const proposal = JSON.parse(reviewCase.proposal) as Record<string, unknown>;
    database.prepare(`
      UPDATE sync_bootstrap_review_cases
      SET state = 'RESOLVED',
          decision = 'CLASSIFY_LEARNING_ONLY',
          decision_reason = ?,
          reviewer = ?,
          decided_at = CURRENT_TIMESTAMP,
          approved_source_polling_run_id = ?,
          approved_target_polling_run_id = ?,
          approval_valid = 1,
          proposal = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      reason,
      reviewer,
      run.source_polling_run_id,
      run.target_polling_run_id,
      JSON.stringify({
        ...proposal,
        approvedClassification: input.classification,
      }),
      reviewCase.id,
    );
    advanceBootstrapToActivationIfReady(database, input.bootstrapRunId);
  })();
}

export function activateBootstrapReview(
  database: DatabaseConnection,
  input: ActivateBootstrapReviewInput,
): ActivatedBootstrapReview {
  const reviewer = input.reviewer.trim();
  const reason = input.reason.trim();
  if (
    reviewer.length === 0 ||
    reason.length === 0 ||
    !Number.isFinite(input.maximumSnapshotAgeMs) ||
    input.maximumSnapshotAgeMs < 0
  ) {
    throw new Error(
      'Bootstrap activation requires a reviewer, reason, and non-negative maximum age',
    );
  }
  const now = input.now ?? new Date();

  return database.transaction(() => {
    const run = database.prepare(`
      SELECT process_name, source_polling_run_id, target_polling_run_id,
             status
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(input.bootstrapRunId) as
      | {
          process_name: string;
          source_polling_run_id: string | null;
          target_polling_run_id: string | null;
          status: string;
        }
      | undefined;
    if (
      run === undefined ||
      run.source_polling_run_id !== input.expectedSourcePollingRunId ||
      run.target_polling_run_id !== input.expectedTargetPollingRunId
    ) {
      throw new Error('Bootstrap activation snapshot versions do not match');
    }
    const unresolved = database.prepare(`
      SELECT id
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND required_for_activation = 1
        AND snapshot_status = 'CURRENT'
        AND (
          state <> 'RESOLVED'
          OR approval_valid <> 1
          OR approved_target_polling_run_id <> ?
          OR (
            outcome <> 'UNMANAGED'
            AND approved_source_polling_run_id <> ?
          )
        )
      LIMIT 1
    `).get(
      input.bootstrapRunId,
      run.target_polling_run_id,
      run.source_polling_run_id,
    );
    if (unresolved !== undefined) {
      throw new Error(
        'Bootstrap activation has unresolved bootstrap review cases',
      );
    }
    const pollingRuns = database.prepare(`
      SELECT id, completed_at
      FROM polling_runs
      WHERE id IN (?, ?)
        AND status = 'SUCCESS'
    `).all(
      run.source_polling_run_id,
      run.target_polling_run_id,
    ) as Array<{ id: string; completed_at: string }>;
    if (
      pollingRuns.length !== 2 ||
      pollingRuns.some(({ completed_at }) =>
        !Number.isFinite(parseSqlTimestamp(completed_at).getTime()) ||
        now.getTime() - parseSqlTimestamp(completed_at).getTime() >
          input.maximumSnapshotAgeMs
      )
    ) {
      throw new Error(
        'Bootstrap activation exceeds the snapshot maximum age',
      );
    }

    const updated = database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'SUCCESS',
          activated_by = ?,
          activation_reason = ?,
          activated_source_polling_run_id = source_polling_run_id,
          activated_target_polling_run_id = target_polling_run_id,
          maximum_snapshot_age_ms = ?,
          activated_at = CURRENT_TIMESTAMP,
          completed_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
    `).run(
      reviewer,
      reason,
      input.maximumSnapshotAgeMs,
      input.bootstrapRunId,
    );
    if (updated.changes !== 1) {
      throw new Error('Sync Bootstrap run is not awaiting activation');
    }
    database.prepare(`
      UPDATE sync_schedules
      SET enabled = 1, updated_at = CURRENT_TIMESTAMP
      WHERE process_name = ?
        AND EXISTS (
          SELECT 1
          FROM sync_bootstrap_runs
          WHERE sync_bootstrap_runs.id = ?
            AND sync_bootstrap_runs.schedule_was_enabled = 1
        )
    `).run(run.process_name, input.bootstrapRunId);

    return {
      bootstrapRunId: input.bootstrapRunId,
      status: 'SUCCESS' as const,
      sourcePollingRunId: run.source_polling_run_id,
      targetPollingRunId: run.target_polling_run_id,
    };
  })();
}

function advanceBootstrapToActivationIfReady(
  database: DatabaseConnection,
  bootstrapRunId: string,
): void {
  database.prepare(`
    UPDATE sync_bootstrap_runs
    SET status = 'AWAITING_ACTIVATION'
    WHERE id = ?
      AND status = 'AWAITING_REVIEW'
      AND NOT EXISTS (
        SELECT 1
        FROM sync_bootstrap_review_cases
        WHERE bootstrap_run_id = sync_bootstrap_runs.id
          AND required_for_activation = 1
          AND snapshot_status = 'CURRENT'
          AND (
            state <> 'RESOLVED'
            OR approval_valid <> 1
            OR approved_target_polling_run_id <>
              sync_bootstrap_runs.target_polling_run_id
            OR (
              outcome <> 'UNMANAGED'
              AND approved_source_polling_run_id <>
                sync_bootstrap_runs.source_polling_run_id
            )
          )
      )
  `).run(bootstrapRunId);
}

function parseSqlTimestamp(value: string): Date {
  return new Date(`${value.replace(' ', 'T')}Z`);
}

function resolveBootstrapPairing(
  database: DatabaseConnection,
  input: ApproveBootstrapMappingInput,
  decision: 'APPROVE_MAPPING' | 'REJECT_PAIRING',
): BootstrapMappingDecisionResult {
  const reviewer = input.reviewer.trim();
  const reason = input.reason.trim();
  if (reviewer.length === 0 || reason.length === 0) {
    throw new Error('Bootstrap review requires a reviewer and reason');
  }

  return database.transaction(() => {
    const run = getReviewableBootstrapRun(database, input.bootstrapRunId);
    const cases = database.prepare(`
      SELECT id, system_id, external_id, candidate_ids, proposal,
             required_for_activation, snapshot_status
      FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ?
        AND required_for_activation = 1
        AND snapshot_status = 'CURRENT'
    `).all(input.bootstrapRunId) as ReviewCaseRow[];
    const selected = cases.filter((reviewCase) => {
      const candidates = JSON.parse(reviewCase.candidate_ids) as string[];
      return (
        reviewCase.system_id === 'system-hr' &&
        reviewCase.external_id === input.sourceSystemRecordId &&
        candidates.includes(input.targetSystemRecordId)
      ) || (
        reviewCase.system_id === 'system-learning' &&
        reviewCase.external_id === input.targetSystemRecordId &&
        candidates.includes(input.sourceSystemRecordId)
      );
    });
    if (selected.length !== 2) {
      throw new Error(
        `Bootstrap mapping ${input.sourceSystemRecordId} -> ` +
          `${input.targetSystemRecordId} is not a current review pairing`,
      );
    }

    for (const reviewCase of selected) {
      const proposal = JSON.parse(reviewCase.proposal) as Record<string, unknown>;
      database.prepare(`
        UPDATE sync_bootstrap_review_cases
        SET state = 'RESOLVED',
            decision = ?,
            decision_reason = ?,
            reviewer = ?,
            decided_at = CURRENT_TIMESTAMP,
            approved_source_polling_run_id = ?,
            approved_target_polling_run_id = ?,
            approval_valid = 1,
            proposal = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        decision,
        reason,
        reviewer,
        run.source_polling_run_id,
        run.target_polling_run_id,
        JSON.stringify({
          ...proposal,
          [decision === 'APPROVE_MAPPING'
            ? 'approvedSourceSystemRecordId'
            : 'rejectedSourceSystemRecordId']: input.sourceSystemRecordId,
          [decision === 'APPROVE_MAPPING'
            ? 'approvedTargetSystemRecordId'
            : 'rejectedTargetSystemRecordId']: input.targetSystemRecordId,
          mappingKey: 'System Record ID',
        }),
        reviewCase.id,
      );
    }
    advanceBootstrapToActivationIfReady(database, input.bootstrapRunId);
    return {
      resolvedCaseCount: selected.length,
      sourceSystemRecordId: input.sourceSystemRecordId,
      targetSystemRecordId: input.targetSystemRecordId,
    };
  })();
}

function getReviewableBootstrapRun(
  database: DatabaseConnection,
  bootstrapRunId: string,
): {
  source_polling_run_id: string;
  target_polling_run_id: string;
} {
  const run = database.prepare(`
    SELECT source_polling_run_id, target_polling_run_id
    FROM sync_bootstrap_runs
    WHERE id = ?
      AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
  `).get(bootstrapRunId) as
    | {
        source_polling_run_id: string | null;
        target_polling_run_id: string | null;
      }
    | undefined;
  if (
    run === undefined ||
    run.source_polling_run_id === null ||
    run.target_polling_run_id === null
  ) {
    throw new Error(
      `Sync Bootstrap run ${bootstrapRunId} is not reviewable`,
    );
  }
  return {
    source_polling_run_id: run.source_polling_run_id,
    target_polling_run_id: run.target_polling_run_id,
  };
}

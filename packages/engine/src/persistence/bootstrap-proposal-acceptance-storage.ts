// SPDX-License-Identifier: Apache-2.0

import {
  SyncPersistenceCommandError,
  type SyncBootstrapOutcome,
  type SyncBootstrapReviewDecision,
} from '../contracts/sync-persistence.js';
import type {
  BootstrapProposalRecord,
  BootstrapProposalReviewEvidence,
} from '../sync/bootstrap-proposal-acceptance.js';
import { normalizeRemoteTimestamp } from './remote-values.js';

export interface BootstrapProposalOutcomeRow {
  system_id: string;
  external_id: string;
  outcome: SyncBootstrapOutcome;
  reason: string;
  candidate_ids: string | unknown;
  evidence: string | Record<string, unknown>;
  proposal: string | Record<string, unknown>;
}

export interface BootstrapProposalReviewCaseRow {
  id: string;
  system_id: string;
  external_id: string;
  outcome: SyncBootstrapOutcome | null;
  reason: string;
  candidate_ids: string | unknown;
  evidence: string | Record<string, unknown>;
  proposal: string | Record<string, unknown>;
  state: 'OPEN' | 'RESOLVED';
  decision: SyncBootstrapReviewDecision | null;
  decision_reason: string | null;
  reviewer: string | null;
  decided_at: string | Date | null;
  approved_source_polling_run_id: string | null;
  approved_target_polling_run_id: string | null;
  approval_valid: number | boolean;
}

export interface BootstrapReviewRetentionRow {
  decision: SyncBootstrapReviewDecision | null;
  decision_reason: string | null;
  reviewer: string | null;
  decided_at: string | Date | null;
  approved_source_polling_run_id: string | null;
  approved_target_polling_run_id: string | null;
  approval_valid: number | boolean;
  evidence: string | Record<string, unknown>;
  proposal: string | Record<string, unknown>;
}

export interface DecodedBootstrapReviewRetention {
  evidence: Record<string, unknown>;
  proposal: Record<string, unknown>;
  decision: SyncBootstrapReviewDecision | null;
  decisionReason: string | null;
  reviewer: string | null;
  decidedAt: string | null;
  sourcePollingRunId: string | null;
  targetPollingRunId: string | null;
  approvalValid: boolean;
}

export interface DecodedBootstrapProposalAcceptanceEvidence {
  proposals: BootstrapProposalRecord[];
  reviewCases: BootstrapProposalReviewEvidence[];
}

function corrupt(message: string, cause?: unknown): never {
  throw new SyncPersistenceCommandError(
    'CORRUPT_STATE',
    message,
    cause === undefined ? undefined : { cause },
  );
}

function parseJsonObject(
  value: string | Record<string, unknown>,
  description: string,
): Record<string, unknown> {
  if (typeof value !== 'string') {
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return value;
    }
    return corrupt(`${description} contains malformed JSON`);
  }
  try {
    const parsed = JSON.parse(value) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return corrupt(`${description} must be a JSON object`);
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof SyncPersistenceCommandError) throw error;
    return corrupt(`${description} contains malformed JSON`, error);
  }
}

function parseCandidateIds(value: string | unknown, description: string): string[] {
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch (error) {
      return corrupt(`${description} contains malformed JSON`, error);
    }
  }
  if (
    !Array.isArray(parsed) ||
    !parsed.every((candidate) => typeof candidate === 'string')
  ) {
    return corrupt(`${description} must be a JSON string array`);
  }
  return parsed;
}

function parseApprovalValid(
  value: number | boolean,
  description: string,
): boolean {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  return corrupt(`${description} contains an invalid boolean encoding`);
}

function proposalIdentityDescription(
  systemId: string,
  externalId: string,
): string {
  return `${systemId}:${externalId}`;
}

export function decodeBootstrapReviewRetention(
  row: BootstrapReviewRetentionRow,
): DecodedBootstrapReviewRetention {
  return {
    evidence: parseJsonObject(
      row.evidence,
      'Bootstrap review retention evidence',
    ),
    proposal: parseJsonObject(
      row.proposal,
      'Bootstrap review retention proposal',
    ),
    decision: row.decision,
    decisionReason: row.decision_reason,
    reviewer: row.reviewer,
    decidedAt: row.decided_at === null
      ? null
      : normalizeRemoteTimestamp(row.decided_at),
    sourcePollingRunId: row.approved_source_polling_run_id,
    targetPollingRunId: row.approved_target_polling_run_id,
    approvalValid: parseApprovalValid(
      row.approval_valid,
      'Bootstrap review retention approval validity',
    ),
  };
}

export function decodeBootstrapProposalAcceptanceEvidence(input: {
  outcomes: BootstrapProposalOutcomeRow[];
  reviewCases: BootstrapProposalReviewCaseRow[];
}): DecodedBootstrapProposalAcceptanceEvidence {
  const proposals = input.outcomes.map<BootstrapProposalRecord>((outcome) => {
    const description = proposalIdentityDescription(
      outcome.system_id,
      outcome.external_id,
    );
    return {
      identity: {
        systemId: outcome.system_id,
        externalId: outcome.external_id,
      },
      outcome: outcome.outcome,
      reason: outcome.reason,
      candidateRecordIds: parseCandidateIds(
        outcome.candidate_ids,
        `Bootstrap outcome candidates ${description}`,
      ),
      evidence: parseJsonObject(
        outcome.evidence,
        `Bootstrap outcome evidence ${description}`,
      ),
      proposal: parseJsonObject(
        outcome.proposal,
        `Bootstrap outcome proposal ${description}`,
      ),
    };
  });
  const reviewCases = input.reviewCases.map<BootstrapProposalReviewEvidence>(
    (reviewCase) => {
      return {
        identity: {
          systemId: reviewCase.system_id,
          externalId: reviewCase.external_id,
        },
        outcome: reviewCase.outcome,
        reason: reviewCase.reason,
        candidateRecordIds: parseCandidateIds(
          reviewCase.candidate_ids,
          `Bootstrap review case candidates ${reviewCase.id}`,
        ),
        evidence: parseJsonObject(
          reviewCase.evidence,
          `Bootstrap review case evidence ${reviewCase.id}`,
        ),
        proposal: parseJsonObject(
          reviewCase.proposal,
          `Bootstrap proposal for review case ${reviewCase.id}`,
        ),
        state: reviewCase.state,
        operatorDecision: reviewCase.decision === null
          ? undefined
          : {
              decision: reviewCase.decision,
              reason: reviewCase.decision_reason,
              reviewer: reviewCase.reviewer,
              decidedAt: reviewCase.decided_at === null
                ? null
                : normalizeRemoteTimestamp(reviewCase.decided_at),
              sourcePollingRunId:
                reviewCase.approved_source_polling_run_id,
              targetPollingRunId:
                reviewCase.approved_target_polling_run_id,
              approvalValid: parseApprovalValid(
                reviewCase.approval_valid,
                `Bootstrap review case approval validity ${reviewCase.id}`,
              ),
            },
      };
    },
  );
  return { proposals, reviewCases };
}

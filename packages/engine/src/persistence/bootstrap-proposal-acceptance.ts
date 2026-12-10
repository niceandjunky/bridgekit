// SPDX-License-Identifier: Apache-2.0

import {
  SyncPersistenceCommandError,
  type SyncBootstrapOutcome,
  type SyncBootstrapPairing,
  type SyncBootstrapProposalAcceptanceCounts,
  type SyncBootstrapReviewDecision,
} from '../contracts/sync-persistence.js';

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

export interface AcceptedBootstrapProposalGroup {
  kind: 'AUTO_MATCH'
    | 'PLANNED_CREATE'
    | 'ONE_CANDIDATE_MAPPING'
    | 'UNMANAGED';
  outcomeRows: BootstrapProposalOutcomeRow[];
  reviewCases: BootstrapProposalReviewCaseRow[];
  pairing: SyncBootstrapPairing | undefined;
}

export interface BootstrapAcceptedProposalValues {
  proposal: Record<string, unknown>;
  decision: SyncBootstrapReviewDecision;
  approvalValid: boolean;
  requiredForActivation: number;
}

export interface BootstrapProposalAcceptancePlan {
  acceptedGroups: AcceptedBootstrapProposalGroup[];
  acceptedCounts: SyncBootstrapProposalAcceptanceCounts;
  userDecidedSkipCount: number;
  ambiguousSkipCount: number;
}

function corrupt(message: string, cause?: unknown): never {
  throw new SyncPersistenceCommandError(
    'CORRUPT_STATE',
    message,
    cause === undefined ? undefined : { cause },
  );
}

export function parseBootstrapJsonObject(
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

export function parseBootstrapCandidateIds(
  value: string | unknown,
  description: string,
): string[] {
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

function pairingForOutcome(
  row: BootstrapProposalOutcomeRow,
  candidateId: string,
  sourceSystemId: string,
  targetSystemId: string,
): SyncBootstrapPairing {
  if (row.system_id === sourceSystemId) {
    return {
      sourceSystemRecordId: row.external_id,
      targetSystemRecordId: candidateId,
    };
  }
  if (row.system_id === targetSystemId) {
    return {
      sourceSystemRecordId: candidateId,
      targetSystemRecordId: row.external_id,
    };
  }
  return corrupt(
    `Bootstrap proposal ${row.system_id}:${row.external_id} has an unknown system`,
  );
}

function isApprovalValid(value: number | boolean): boolean {
  return value === true || value === 1;
}

function hasCurrentOperatorDecision(
  reviewCase: BootstrapProposalReviewCaseRow,
  sourcePollingRunId: string,
  targetPollingRunId: string,
): boolean {
  if (reviewCase.decision === null) return false;
  if (
    reviewCase.state === 'RESOLVED' &&
    isApprovalValid(reviewCase.approval_valid) &&
    reviewCase.approved_source_polling_run_id === sourcePollingRunId &&
    reviewCase.approved_target_polling_run_id === targetPollingRunId
  ) {
    return true;
  }
  const proposal = parseBootstrapJsonObject(
    reviewCase.proposal,
    `Bootstrap proposal for review case ${reviewCase.id}`,
  );
  const pairingDecisions = proposal.pairingDecisions;
  if (!Array.isArray(pairingDecisions)) return false;
  return pairingDecisions.some((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return false;
    }
    const decision = entry as Record<string, unknown>;
    return (
      decision.decision === reviewCase.decision &&
      decision.sourcePollingRunId === sourcePollingRunId &&
      decision.targetPollingRunId === targetPollingRunId
    );
  });
}

export function planBootstrapProposalAcceptance(input: {
  outcomes: BootstrapProposalOutcomeRow[];
  reviewCases: BootstrapProposalReviewCaseRow[];
  sourceSystemId: string;
  targetSystemId: string;
  sourcePollingRunId: string;
  targetPollingRunId: string;
}): BootstrapProposalAcceptancePlan {
  const outcomesByNode = new Map(
    input.outcomes.map((outcome) => [
      `${outcome.system_id}:${outcome.external_id}`,
      outcome,
    ]),
  );
  if (outcomesByNode.size !== input.outcomes.length) {
    return corrupt('Bootstrap outcomes contain duplicate record identities');
  }
  const parents = new Map<string, string>();
  const ensure = (node: string): void => {
    if (!parents.has(node)) parents.set(node, node);
  };
  const find = (node: string): string => {
    const parent = parents.get(node);
    if (parent === undefined) return corrupt(`Unknown Bootstrap proposal node ${node}`);
    if (parent === node) return node;
    const root = find(parent);
    parents.set(node, root);
    return root;
  };
  const union = (left: string, right: string): void => {
    ensure(left);
    ensure(right);
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parents.set(rightRoot, leftRoot);
  };
  const pairingsByNode = new Map<string, SyncBootstrapPairing[]>();
  for (const outcome of input.outcomes) {
    const ownNode = `${outcome.system_id}:${outcome.external_id}`;
    ensure(ownNode);
    parseBootstrapJsonObject(
      outcome.proposal,
      `Bootstrap outcome proposal ${ownNode}`,
    );
    const candidates = parseBootstrapCandidateIds(
      outcome.candidate_ids,
      `Bootstrap outcome candidates ${ownNode}`,
    );
    const candidatePairings = new Map<string, SyncBootstrapPairing>();
    if (
      outcome.outcome === 'AUTO_MATCH' ||
      outcome.outcome === 'PENDING_MANUAL_REVIEW'
    ) {
      for (const candidate of candidates) {
        const pairing = pairingForOutcome(
          outcome,
          candidate,
          input.sourceSystemId,
          input.targetSystemId,
        );
        const candidateNode = outcome.system_id === input.sourceSystemId
          ? `${input.targetSystemId}:${candidate}`
          : `${input.sourceSystemId}:${candidate}`;
        union(ownNode, candidateNode);
        candidatePairings.set(
          `${pairing.sourceSystemRecordId}\0${pairing.targetSystemRecordId}`,
          pairing,
        );
      }
    } else if (candidates.length !== 0) {
      return corrupt(
        `Bootstrap ${outcome.outcome} outcome ${ownNode} cannot have candidates`,
      );
    }
    pairingsByNode.set(ownNode, [...candidatePairings.values()]);
  }
  for (const reviewCase of input.reviewCases) {
    const ownNode = `${reviewCase.system_id}:${reviewCase.external_id}`;
    if (!outcomesByNode.has(ownNode)) {
      return corrupt(`Bootstrap review case ${reviewCase.id} has no current outcome`);
    }
    ensure(ownNode);
    parseBootstrapJsonObject(
      reviewCase.proposal,
      `Bootstrap proposal for review case ${reviewCase.id}`,
    );
    const candidates = parseBootstrapCandidateIds(
      reviewCase.candidate_ids,
      `Bootstrap review case candidates ${reviewCase.id}`,
    );
    if (
      reviewCase.outcome === 'AUTO_MATCH' ||
      reviewCase.outcome === 'PENDING_MANUAL_REVIEW' ||
      reviewCase.outcome === null
    ) {
      for (const candidate of candidates) {
        const syntheticOutcome: BootstrapProposalOutcomeRow = {
          ...reviewCase,
          outcome: reviewCase.outcome ?? 'PENDING_MANUAL_REVIEW',
        };
        const pairing = pairingForOutcome(
          syntheticOutcome,
          candidate,
          input.sourceSystemId,
          input.targetSystemId,
        );
        const candidateNode = reviewCase.system_id === input.sourceSystemId
          ? `${input.targetSystemId}:${candidate}`
          : `${input.sourceSystemId}:${candidate}`;
        union(ownNode, candidateNode);
        const existing = pairingsByNode.get(ownNode) ?? [];
        pairingsByNode.set(ownNode, [
          ...existing.filter((entry) =>
            entry.sourceSystemRecordId !== pairing.sourceSystemRecordId ||
            entry.targetSystemRecordId !== pairing.targetSystemRecordId
          ),
          pairing,
        ]);
      }
    } else if (candidates.length !== 0) {
      return corrupt(
        `Bootstrap review case ${reviewCase.id} cannot have candidates`,
      );
    }
  }

  const groupedOutcomes = new Map<string, BootstrapProposalOutcomeRow[]>();
  for (const outcome of input.outcomes) {
    const root = find(`${outcome.system_id}:${outcome.external_id}`);
    groupedOutcomes.set(root, [...(groupedOutcomes.get(root) ?? []), outcome]);
  }
  const acceptedGroups: AcceptedBootstrapProposalGroup[] = [];
  let userDecidedSkipCount = 0;
  let ambiguousSkipCount = 0;
  for (const [root, outcomes] of groupedOutcomes) {
    const cases = input.reviewCases.filter((reviewCase) =>
      find(`${reviewCase.system_id}:${reviewCase.external_id}`) === root
    );
    const outcomeKinds = new Set(outcomes.map(({ outcome }) => outcome));
    if (outcomeKinds.size !== 1) {
      return corrupt('Linked Bootstrap outcomes contain mixed proposal kinds');
    }
    const outcomeKind = outcomes[0]?.outcome;
    if (outcomeKind === undefined) continue;
    if (
      cases.some((reviewCase) => hasCurrentOperatorDecision(
        reviewCase,
        input.sourcePollingRunId,
        input.targetPollingRunId,
      ))
    ) {
      userDecidedSkipCount += 1;
      continue;
    }
    const pairings = new Map<string, SyncBootstrapPairing>();
    for (const outcome of outcomes) {
      for (const pairing of
        pairingsByNode.get(`${outcome.system_id}:${outcome.external_id}`) ?? []) {
        pairings.set(
          `${pairing.sourceSystemRecordId}\0${pairing.targetSystemRecordId}`,
          pairing,
        );
      }
    }
    if (
      (outcomeKind === 'AUTO_MATCH' ||
        outcomeKind === 'PENDING_MANUAL_REVIEW') &&
      pairings.size !== 1
    ) {
      if (pairings.size > 1) {
        ambiguousSkipCount += 1;
        continue;
      }
      return corrupt('Bootstrap mapping proposal has no candidate pairing');
    }
    acceptedGroups.push({
      kind: outcomeKind === 'PENDING_MANUAL_REVIEW'
        ? 'ONE_CANDIDATE_MAPPING'
        : outcomeKind,
      outcomeRows: outcomes,
      reviewCases: cases,
      pairing: [...pairings.values()][0],
    });
  }
  const acceptedCounts: SyncBootstrapProposalAcceptanceCounts = {
    autoMatches: 0,
    plannedCreates: 0,
    oneCandidateMappings: 0,
    unmanaged: 0,
  };
  for (const group of acceptedGroups) {
    if (group.kind === 'AUTO_MATCH') acceptedCounts.autoMatches += 1;
    else if (group.kind === 'PLANNED_CREATE') {
      acceptedCounts.plannedCreates += 1;
    } else if (group.kind === 'ONE_CANDIDATE_MAPPING') {
      acceptedCounts.oneCandidateMappings += 1;
    } else acceptedCounts.unmanaged += 1;
  }
  return {
    acceptedGroups,
    acceptedCounts,
    userDecidedSkipCount,
    ambiguousSkipCount,
  };
}

export function acceptedBootstrapProposalValues(input: {
  group: AcceptedBootstrapProposalGroup;
  row: BootstrapProposalOutcomeRow | BootstrapProposalReviewCaseRow;
  reviewer: string;
  reason: string;
  acceptedAt: string;
  sourcePollingRunId: string;
  targetPollingRunId: string;
}): BootstrapAcceptedProposalValues {
  const proposal = parseBootstrapJsonObject(
    input.row.proposal,
    `Bootstrap proposal ${input.row.system_id}:${input.row.external_id}`,
  );
  proposal.reviewer = input.reviewer;
  proposal.reason = input.reason;
  proposal.reviewedAt = input.acceptedAt;
  if (
    'decision' in input.row &&
    input.row.decision !== null &&
    !isApprovalValid(input.row.approval_valid)
  ) {
    const history = Array.isArray(proposal.decisionHistory)
      ? proposal.decisionHistory
      : [];
    proposal.decisionHistory = [...history, {
      decision: input.row.decision,
      reason: input.row.decision_reason,
      reviewer: input.row.reviewer,
      decidedAt: input.row.decided_at === null
        ? null
        : input.row.decided_at instanceof Date
          ? input.row.decided_at.toISOString()
          : input.row.decided_at,
      sourcePollingRunId: input.row.approved_source_polling_run_id,
      targetPollingRunId: input.row.approved_target_polling_run_id,
    }];
  }
  if (input.group.kind === 'AUTO_MATCH' ||
    input.group.kind === 'ONE_CANDIDATE_MAPPING') {
    const pairing = input.group.pairing;
    if (pairing === undefined) {
      return corrupt('Accepted mapping proposal is missing its pairing');
    }
    proposal.approvedSourceSystemRecordId = pairing.sourceSystemRecordId;
    proposal.approvedTargetSystemRecordId = pairing.targetSystemRecordId;
    proposal.pairingDecisions = [{
      ...pairing,
      decision: 'APPROVE_MAPPING',
      reviewer: input.reviewer,
      reason: input.reason,
      sourcePollingRunId: input.sourcePollingRunId,
      targetPollingRunId: input.targetPollingRunId,
      reviewedAt: input.acceptedAt,
    }];
  } else if (input.group.kind === 'UNMANAGED') {
    proposal.approvedClassification = 'UNMANAGED';
  } else {
    proposal.acceptedProposal = true;
  }
  return {
    proposal,
    decision: input.group.kind === 'UNMANAGED'
      ? 'CLASSIFY_TARGET_ONLY'
      : input.group.kind === 'PLANNED_CREATE'
        ? 'ACCEPT_PROPOSAL'
        : 'APPROVE_MAPPING',
    approvalValid: true,
    requiredForActivation:
      input.group.kind === 'AUTO_MATCH' ||
      input.group.kind === 'PLANNED_CREATE'
        ? 0
        : 1,
  };
}

export function acceptedBootstrapOutcomeProposal(
  group: AcceptedBootstrapProposalGroup,
  row: BootstrapProposalOutcomeRow,
): Record<string, unknown> {
  const proposal = parseBootstrapJsonObject(
    row.proposal,
    `Bootstrap outcome proposal ${row.system_id}:${row.external_id}`,
  );
  if (group.kind === 'AUTO_MATCH' ||
    group.kind === 'ONE_CANDIDATE_MAPPING') {
    if (group.pairing === undefined) {
      return corrupt('Accepted mapping proposal is missing its pairing');
    }
    proposal.approvedMapping = {
      ...group.pairing,
      mappingKey: 'System Record ID',
    };
  } else if (group.kind === 'UNMANAGED') {
    proposal.approvedClassification = 'UNMANAGED';
  } else {
    proposal.accepted = true;
  }
  return proposal;
}

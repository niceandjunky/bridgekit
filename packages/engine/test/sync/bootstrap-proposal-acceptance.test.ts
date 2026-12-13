// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {
  decodeBootstrapProposalAcceptanceEvidence,
  type BootstrapProposalOutcomeRow,
  type BootstrapProposalReviewCaseRow,
} from '../../src/persistence/bootstrap-proposal-acceptance-storage.js';
import {
  bootstrapProposalRecordKey,
  planBootstrapProposalAcceptance,
  type BootstrapProposalRecord,
  type BootstrapProposalReviewEvidence,
} from '../../src/domain/sync-transitions.js';

const sourceSystemId = 'orders';
const targetSystemId = 'fulfillment';
const sourcePollingRunId = 'poll-source';
const targetPollingRunId = 'poll-target';

const persistenceRoot = new URL(
  '../../src/persistence/',
  import.meta.url,
);

function sourceFiles(directory: URL): URL[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const child = new URL(
      `${entry.name}${entry.isDirectory() ? '/' : ''}`,
      directory,
    );
    if (entry.isDirectory()) return sourceFiles(child);
    return entry.name.endsWith('.ts') ? [child] : [];
  });
}

function proposal(
  systemId: string,
  externalId: string,
  outcome: BootstrapProposalRecord['outcome'],
  candidateRecordIds: string[] = [],
): BootstrapProposalRecord {
  return {
    identity: { systemId, externalId },
    outcome,
    reason: `${outcome} reason`,
    candidateRecordIds,
    evidence: { matchedBy: 'test' },
    proposal: {
      kind: outcome === 'PLANNED_CREATE'
        ? 'CREATE'
        : outcome === 'UNMANAGED'
          ? 'CLASSIFY_TARGET'
          : 'REVIEW_MAPPING',
    },
  };
}

function reviewCase(
  record: BootstrapProposalRecord,
  overrides: Partial<BootstrapProposalReviewEvidence> = {},
): BootstrapProposalReviewEvidence {
  return {
    identity: record.identity,
    outcome: record.outcome,
    reason: record.reason,
    candidateRecordIds: record.candidateRecordIds,
    evidence: record.evidence,
    proposal: record.proposal,
    state: 'OPEN',
    operatorDecision: undefined,
    ...overrides,
  };
}

function plan(input: {
  proposals: BootstrapProposalRecord[];
  reviewCases?: BootstrapProposalReviewEvidence[];
}) {
  return planBootstrapProposalAcceptance({
    proposals: input.proposals,
    reviewCases: input.reviewCases ?? [],
    sourceSystemId,
    targetSystemId,
    sourcePollingRunId,
    targetPollingRunId,
    reviewer: 'operator@example.test',
    reason: 'accept definite proposals',
    acceptedAt: '2026-12-11T08:00:00.000Z',
  });
}

describe('Bootstrap proposal acceptance planner', () => {
  it('preserves the persisted proposal record key encoding', () => {
    expect(bootstrapProposalRecordKey({
      systemId: 'source:"orders"',
      externalId: 'record\\42',
    })).toBe('["source:\\"orders\\"","record\\\\42"]');
  });

  it('emits a stable domain plan independent of storage row order', () => {
    const autoSource = proposal(
      sourceSystemId,
      'auto-source',
      'AUTO_MATCH',
      ['auto-target'],
    );
    const autoTarget = proposal(
      targetSystemId,
      'auto-target',
      'AUTO_MATCH',
      ['auto-source'],
    );
    const create = proposal(
      sourceSystemId,
      'create-source',
      'PLANNED_CREATE',
    );

    const forward = plan({
      proposals: [autoTarget, create, autoSource],
    });
    const reversed = plan({
      proposals: [autoSource, create, autoTarget],
    });

    const summarize = (result: ReturnType<typeof plan>) => ({
      acceptedKinds: result.acceptedGroups.map(({ kind }) => kind),
      effectIdentities: result.acceptedGroups.map((group) =>
        group.effects.map(({ record }) => record.identity)
      ),
      acceptedCounts: result.acceptedCounts,
    });
    expect(summarize(reversed)).toEqual(summarize(forward));
    expect(summarize(forward)).toEqual({
      acceptedKinds: ['AUTO_MATCH', 'PLANNED_CREATE'],
      effectIdentities: [
        [
          { systemId: sourceSystemId, externalId: 'auto-source' },
          { systemId: targetSystemId, externalId: 'auto-target' },
        ],
        [{ systemId: sourceSystemId, externalId: 'create-source' }],
      ],
      acceptedCounts: {
        autoMatches: 1,
        plannedCreates: 1,
        oneCandidateMappings: 0,
        unmanaged: 0,
      },
    });
    expect(
      forward.acceptedGroups[0]?.effects.map(
        ({ reviewCaseAction }) => reviewCaseAction,
      ),
    ).toEqual(['CREATE', 'CREATE']);
    expect(
      forward.acceptedGroups.map((group) =>
        group.effects.map(({ requiredForActivation }) =>
          requiredForActivation
        )
      ),
    ).toEqual([[false, false], [false]]);
  });

  it('skips a whole linked group for ambiguity or a current decision', () => {
    const ambiguousSource = proposal(
      sourceSystemId,
      'ambiguous-source',
      'PENDING_MANUAL_REVIEW',
      ['ambiguous-target-1', 'ambiguous-target-2'],
    );
    const ambiguousTargetOne = proposal(
      targetSystemId,
      'ambiguous-target-1',
      'PENDING_MANUAL_REVIEW',
      ['ambiguous-source'],
    );
    const ambiguousTargetTwo = proposal(
      targetSystemId,
      'ambiguous-target-2',
      'PENDING_MANUAL_REVIEW',
      ['ambiguous-source'],
    );
    const decidedSource = proposal(
      sourceSystemId,
      'decided-source',
      'PENDING_MANUAL_REVIEW',
      ['decided-target'],
    );
    const decidedTarget = proposal(
      targetSystemId,
      'decided-target',
      'PENDING_MANUAL_REVIEW',
      ['decided-source'],
    );
    const currentDecisionOnTarget = reviewCase(decidedTarget, {
      state: 'OPEN',
      proposal: {
        kind: 'REVIEW_MAPPING',
        pairingDecisions: [{
          decision: 'APPROVE_MAPPING',
          sourcePollingRunId,
          targetPollingRunId,
        }],
      },
      operatorDecision: {
        decision: 'APPROVE_MAPPING',
        reason: 'already reviewed',
        reviewer: 'first-operator@example.test',
        decidedAt: '2026-12-10T09:00:00.000Z',
        sourcePollingRunId,
        targetPollingRunId,
        approvalValid: false,
      },
    });

    const result = plan({
      proposals: [
        decidedTarget,
        ambiguousTargetTwo,
        decidedSource,
        ambiguousSource,
        ambiguousTargetOne,
      ],
      reviewCases: [
        reviewCase(ambiguousSource),
        currentDecisionOnTarget,
      ],
    });

    expect(result).toMatchObject({
      acceptedGroups: [],
      userDecidedSkipCount: 1,
      ambiguousSkipCount: 1,
    });
  });

  it('plans refreshed acceptance with historical provenance immutably', () => {
    const mappingSource = proposal(
      sourceSystemId,
      'mapping-source',
      'PENDING_MANUAL_REVIEW',
      ['mapping-target'],
    );
    const mappingTarget = proposal(
      targetSystemId,
      'mapping-target',
      'PENDING_MANUAL_REVIEW',
      ['mapping-source'],
    );
    const staleDecision = reviewCase(mappingSource, {
      proposal: {
        kind: 'REVIEW_MAPPING',
        existingEvidence: { version: 1 },
        pairingDecisions: [{
          decision: 'REJECT_PAIRING',
          sourcePollingRunId: 'poll-source-old',
          targetPollingRunId,
        }],
      },
      operatorDecision: {
        decision: 'REJECT_PAIRING',
        reason: 'invalidated by refresh',
        reviewer: 'historical-operator@example.test',
        decidedAt: '2026-12-10T10:00:00.000Z',
        sourcePollingRunId: 'poll-source-old',
        targetPollingRunId,
        approvalValid: false,
      },
    });

    const result = plan({
      proposals: [mappingTarget, mappingSource],
      reviewCases: [staleDecision],
    });

    const group = result.acceptedGroups[0];
    expect(group).toMatchObject({
      kind: 'ONE_CANDIDATE_MAPPING',
      pairing: {
        sourceSystemRecordId: 'mapping-source',
        targetSystemRecordId: 'mapping-target',
      },
    });
    expect(group?.effects.map(({ reviewCaseAction }) => reviewCaseAction))
      .toEqual(['UPDATE', 'CREATE']);
    expect(group?.effects[0]?.reviewCaseProposal).toMatchObject({
      existingEvidence: { version: 1 },
      reviewer: 'operator@example.test',
      reason: 'accept definite proposals',
      reviewedAt: '2026-12-11T08:00:00.000Z',
      decisionHistory: [{
        decision: 'REJECT_PAIRING',
        reason: 'invalidated by refresh',
        reviewer: 'historical-operator@example.test',
        decidedAt: '2026-12-10T10:00:00.000Z',
        sourcePollingRunId: 'poll-source-old',
        targetPollingRunId,
      }],
    });
    expect(staleDecision.proposal).toEqual({
      kind: 'REVIEW_MAPPING',
      existingEvidence: { version: 1 },
      pairingDecisions: [{
        decision: 'REJECT_PAIRING',
        sourcePollingRunId: 'poll-source-old',
        targetPollingRunId,
      }],
    });
  });

  it.each([
    {
      name: 'duplicate proposal identities',
      proposals: [
        proposal(sourceSystemId, 'duplicate', 'PLANNED_CREATE'),
        proposal(sourceSystemId, 'duplicate', 'PLANNED_CREATE'),
      ],
    },
    {
      name: 'mixed linked proposal kinds',
      proposals: [
        proposal(
          sourceSystemId,
          'mixed-source',
          'AUTO_MATCH',
          ['mixed-target'],
        ),
        proposal(
          targetSystemId,
          'mixed-target',
          'PENDING_MANUAL_REVIEW',
          ['mixed-source'],
        ),
      ],
    },
    {
      name: 'an unknown proposal system',
      proposals: [
        proposal(
          'unknown-system',
          'unknown-record',
          'AUTO_MATCH',
          ['candidate'],
        ),
      ],
    },
  ])('rejects $name before producing effects', ({ proposals }) => {
    expect(() => plan({ proposals })).toThrow(
      expect.objectContaining({ code: 'CORRUPT_STATE' }),
    );
  });

  it('keeps persistence independent of the Sync acceptance module', () => {
    for (const sourceFile of sourceFiles(persistenceRoot)) {
      const source = readFileSync(sourceFile, 'utf8');
      expect(
        source,
        path.basename(sourceFile.pathname),
      ).not.toContain('../sync/bootstrap-proposal-acceptance.js');
    }
  });
});

describe('Bootstrap proposal acceptance storage decoding', () => {
  it('normalizes dialect encodings before domain planning', () => {
    const outcomes: BootstrapProposalOutcomeRow[] = [{
      system_id: sourceSystemId,
      external_id: 'source',
      outcome: 'PENDING_MANUAL_REVIEW',
      reason: 'PARTIAL_MATCH',
      candidate_ids: '["target"]',
      evidence: '{"version":2}',
      proposal: '{"kind":"REVIEW_MAPPING"}',
    }];
    const reviewCases: BootstrapProposalReviewCaseRow[] = [{
      id: 'case-source',
      system_id: sourceSystemId,
      external_id: 'source',
      outcome: 'PENDING_MANUAL_REVIEW',
      reason: 'PARTIAL_MATCH',
      candidate_ids: ['target'],
      evidence: { version: 2 },
      proposal: { kind: 'REVIEW_MAPPING' },
      state: 'OPEN',
      decision: 'APPROVE_MAPPING',
      decision_reason: 'approved',
      reviewer: 'operator@example.test',
      decided_at: new Date('2026-12-10T12:00:00.000Z'),
      approved_source_polling_run_id: sourcePollingRunId,
      approved_target_polling_run_id: targetPollingRunId,
      approval_valid: 1,
    }];

    const decoded = decodeBootstrapProposalAcceptanceEvidence({
      outcomes,
      reviewCases,
    });

    expect(decoded).toEqual({
      proposals: [{
        identity: { systemId: sourceSystemId, externalId: 'source' },
        outcome: 'PENDING_MANUAL_REVIEW',
        reason: 'PARTIAL_MATCH',
        candidateRecordIds: ['target'],
        evidence: { version: 2 },
        proposal: { kind: 'REVIEW_MAPPING' },
      }],
      reviewCases: [{
        identity: { systemId: sourceSystemId, externalId: 'source' },
        outcome: 'PENDING_MANUAL_REVIEW',
        reason: 'PARTIAL_MATCH',
        candidateRecordIds: ['target'],
        evidence: { version: 2 },
        proposal: { kind: 'REVIEW_MAPPING' },
        state: 'OPEN',
        operatorDecision: {
          decision: 'APPROVE_MAPPING',
          reason: 'approved',
          reviewer: 'operator@example.test',
          decidedAt: '2026-12-10T12:00:00.000Z',
          sourcePollingRunId,
          targetPollingRunId,
          approvalValid: true,
        },
      }],
    });
  });

  it('tags malformed storage encodings as corrupt state', () => {
    const outcomes: BootstrapProposalOutcomeRow[] = [{
      system_id: sourceSystemId,
      external_id: 'source',
      outcome: 'PLANNED_CREATE',
      reason: 'NO_MATCH',
      candidate_ids: '[]',
      evidence: '{}',
      proposal: '{',
    }];

    expect(() => decodeBootstrapProposalAcceptanceEvidence({
      outcomes,
      reviewCases: [],
    })).toThrow(expect.objectContaining({ code: 'CORRUPT_STATE' }));
  });
});

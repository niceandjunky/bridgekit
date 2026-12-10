// SPDX-License-Identifier: Apache-2.0

const reviewFields = [
  'approvedSourceSystemRecordId',
  'approvedTargetSystemRecordId',
  'rejectedSourceSystemRecordId',
  'rejectedTargetSystemRecordId',
  'approvedClassification',
  'approvedMapping',
  'reviewer',
  'reason',
  'reviewedAt',
  'pairingDecisions',
  'decisionHistory',
] as const;

export function bootstrapReviewEvidenceMatches(
  previousEvidence: Record<string, unknown>,
  evidence: Record<string, unknown>,
  previousProposal: Record<string, unknown>,
  proposal: Record<string, unknown>,
): boolean {
  return stableJson(previousEvidence) === stableJson(evidence) &&
    stableJson(withoutReviewFields(previousProposal)) ===
      stableJson(withoutReviewFields(proposal));
}

function withoutReviewFields(
  proposal: Record<string, unknown>,
): Record<string, unknown> {
  const base = { ...proposal };
  for (const field of reviewFields) {
    delete base[field];
  }
  return base;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  if (typeof value !== 'object' || value === null) {
    return JSON.stringify(value) ?? 'undefined';
  }
  return `{${
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) =>
        `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(',')
  }}`;
}

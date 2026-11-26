// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type { ReconciliationState } from '../../../db/database.js';

export interface MatchingRules {
  fullMatch: string[];
  partialMatch: string[];
}

const matchingRulesSchema = z
  .object({
    fullMatch: z.array(z.string().min(1)).min(1),
    partialMatch: z.array(z.string().min(1)),
  })
  .superRefine((rules, context) => {
    for (const fieldList of ['fullMatch', 'partialMatch'] as const) {
      const fields = rules[fieldList];
      const seen = new Set<string>();

      for (const [index, field] of fields.entries()) {
        if (seen.has(field)) {
          context.addIssue({
            code: 'custom',
            message: `Duplicate field "${field}"`,
            path: [fieldList, index],
          });
        }

        seen.add(field);
      }
    }
  });

export function loadMatchingRules(input: unknown): MatchingRules {
  return matchingRulesSchema.parse(input);
}

export const EmployeeMatchingRules: MatchingRules = {
  fullMatch: ['firstName', 'lastName', 'email'],
  partialMatch: ['email'],
};

type MatchablePrimitive = string | number | boolean | bigint;

function isMatchablePrimitive(value: unknown): value is MatchablePrimitive {
  return (
    value !== null &&
    (typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint')
  );
}

function fieldsMatch(
  recordA: Record<string, unknown>,
  recordB: Record<string, unknown>,
  field: string,
): boolean {
  if (
    !Object.prototype.hasOwnProperty.call(recordA, field) ||
    !Object.prototype.hasOwnProperty.call(recordB, field)
  ) {
    return false;
  }

  const valueA = recordA[field];
  const valueB = recordB[field];

  return (
    isMatchablePrimitive(valueA) &&
    isMatchablePrimitive(valueB) &&
    valueA === valueB
  );
}

export function matchRecords(
  recordA: Record<string, unknown>,
  recordB: Record<string, unknown>,
  rules: MatchingRules,
): ReconciliationState {
  const isFullMatch = rules.fullMatch.every((field) =>
    fieldsMatch(recordA, recordB, field),
  );

  if (isFullMatch) {
    return 'MAPPED';
  }

  const isPartialMatch = rules.partialMatch.some((field) =>
    fieldsMatch(recordA, recordB, field),
  );

  if (isPartialMatch) {
    return 'PENDING_MANUAL_REVIEW';
  }

  return 'UNMAPPED';
}

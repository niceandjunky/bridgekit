// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type { ReconciliationState } from '../../../db/database.js';
import {
  employeeEntityDefinition,
  personEntityDefinition,
} from '../../contracts/person-employee.registry.js';
import {
  normalisationPolicies,
  type CanonicalFieldDefinition,
  type NormalisationPolicy,
} from '../../contracts/types.js';

export interface MatchingRules {
  fullMatch: string[];
  partialMatch: string[];
  normalisation?: Partial<Record<string, NormalisationPolicy>>;
}

const matchingRulesSchema = z
  .object({
    fullMatch: z.array(z.string().min(1)).min(1),
    partialMatch: z.array(z.string().min(1)),
    normalisation: z.record(
      z.string().min(1),
      z.enum(normalisationPolicies),
    ).optional(),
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

export function deriveMatchingRules(
  fields: readonly CanonicalFieldDefinition[],
): MatchingRules {
  const matchingFields = fields.filter(
    (field) => field.matchingRole !== 'none' &&
      field.normalisation !== undefined,
  );

  return {
    fullMatch: matchingFields
      .filter((field) => field.matchingRole === 'full')
      .map((field) => field.name),
    partialMatch: matchingFields
      .filter((field) =>
        field.matchingRole === 'partial' || field.partialMatch === true,
      )
      .map((field) => field.name),
    normalisation: Object.fromEntries(
      matchingFields.map((field) => [
        field.name,
        field.normalisation as NormalisationPolicy,
      ]),
    ),
  };
}

export const EmployeeMatchingRules = deriveMatchingRules([
  ...personEntityDefinition.fields,
  ...employeeEntityDefinition.fields,
]);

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
  normalisation?: NormalisationPolicy,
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
    normaliseValue(valueA, normalisation) ===
      normaliseValue(valueB, normalisation)
  );
}

function normaliseValue(
  value: MatchablePrimitive,
  policy: NormalisationPolicy = 'none',
): MatchablePrimitive {
  if (typeof value !== 'string' || policy === 'none') {
    return value;
  }

  let normalised = value;
  if (policy.startsWith('trim')) {
    normalised = normalised.trim();
  }
  if (policy.endsWith('lowercase') || policy === 'lowercase') {
    normalised = normalised.toLowerCase();
  }
  if (policy.endsWith('uppercase') || policy === 'uppercase') {
    normalised = normalised.toUpperCase();
  }
  return normalised;
}

export function matchRecords(
  recordA: Record<string, unknown>,
  recordB: Record<string, unknown>,
  rules: MatchingRules,
): ReconciliationState {
  const isFullMatch = rules.fullMatch.every((field) =>
    fieldsMatch(recordA, recordB, field, rules.normalisation?.[field]),
  );

  if (isFullMatch) {
    return 'MAPPED';
  }

  const isPartialMatch = rules.partialMatch.some((field) =>
    fieldsMatch(recordA, recordB, field, rules.normalisation?.[field]),
  );

  if (isPartialMatch) {
    return 'PENDING_MANUAL_REVIEW';
  }

  return 'UNMAPPED';
}

// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type {
  ReconciliationState,
} from '../../../engine/contracts/reconciliation-persistence.js';
import {
  defineCanonicalEntity,
} from '../../contracts/registry.js';
import {
  personEntityDefinition,
} from './person.js';
import {
  normalisationPolicies,
  type CanonicalFieldDefinition,
  type ContractRegistry,
  type NormalisationPolicy,
} from '../../contracts/types.js';

export interface MatchingRules {
  fullMatch: string[];
  partialMatch: string[];
  normalisation?: Partial<Record<string, NormalisationPolicy>>;
  authoritativeSystems?: Partial<Record<string, string[]>>;
}

export const employeeEntityDefinition = defineCanonicalEntity({
  name: 'Employee',
  version: '0.1.0',
  label: 'Employee',
  labelPlural: 'Employees',
  identityStrategy: 'app-uuid',
  parentEntity: 'Person',
  tableName: 'employees',
  fields: [
    {
      name: 'employeeId',
      type: 'string',
      persistence: 'persistent',
      columnName: 'employee_id',
      matchingRole: 'partial',
      normalisation: 'trim-lowercase',
      authoritativeSystems: ['hr'],
    },
    {
      name: 'department',
      type: 'string',
      persistence: 'transient',
    },
    {
      name: 'startDate',
      type: 'date',
      persistence: 'transient',
    },
  ],
  relationships: [
    {
      name: 'person',
      targetEntity: 'Person',
      cardinality: 'many-to-one',
      resolution: 'identity',
      persistence: 'persistent',
      columnName: 'person_id',
    },
    {
      name: 'manager',
      targetEntity: 'Employee',
      cardinality: 'many-to-one',
      resolution: 'identity',
      persistence: 'persistent',
      columnName: 'manager_employee_id',
    },
  ],
});

const matchingRulesSchema = z
  .object({
    fullMatch: z.array(z.string().min(1)).min(1),
    partialMatch: z.array(z.string().min(1)),
    normalisation: z.record(
      z.string().min(1),
      z.enum(normalisationPolicies),
    ).optional(),
    authoritativeSystems: z.record(
      z.string().min(1),
      z.array(z.string().min(1)),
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
    (field) => field.matchingRole === 'full' ||
      field.matchingRole === 'partial' ||
      field.partialMatch === true,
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
        field.normalisation ?? 'none',
      ]),
    ),
    authoritativeSystems: Object.fromEntries(
      matchingFields.map((field) => [
        field.name,
        [...field.authoritativeSystems],
      ]),
    ),
  };
}

export function deriveEmployeeMatchingRules(
  contractRegistry?: ContractRegistry,
): MatchingRules {
  return deriveMatchingRules(
    contractRegistry === undefined
      ? [
          ...personEntityDefinition.fields,
          ...employeeEntityDefinition.fields,
        ]
      : [
          ...contractRegistry.getCanonicalEntity('Person').fields,
          ...contractRegistry.getCanonicalEntity('Employee').fields,
        ],
  );
}

export const EmployeeMatchingRules = deriveEmployeeMatchingRules();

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

  const normalisedA = normaliseIdentityValue(valueA, normalisation);
  const normalisedB = normaliseIdentityValue(valueB, normalisation);
  return normalisedA !== undefined &&
    normalisedB !== undefined &&
    normalisedA === normalisedB;
}

export function normaliseIdentityValue(
  value: unknown,
  policy: NormalisationPolicy = 'none',
): MatchablePrimitive | undefined {
  if (!isMatchablePrimitive(value)) {
    return undefined;
  }
  if (typeof value !== 'string') {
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
  return normalised.length > 0 ? normalised : undefined;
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

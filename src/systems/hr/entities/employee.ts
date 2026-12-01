// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  defineSystem,
  defineSystemEntityContract,
} from '../../../engine/contracts/contract-factories.js';

export const hrSystemDefinition = defineSystem({
  name: 'hr',
  label: 'Human Resources',
  role: 'source',
});

export const hrEmployeeContract = defineSystemEntityContract({
  name: 'hr-employee',
  version: '0.1.0',
  system: 'hr',
  entity: 'Employee',
  physicalName: 'employees',
  fields: [
    {
      name: 'systemRecordId',
      localPath: 'data.id',
      direction: 'inbound',
      required: true,
      correspondence: 'ignored',
      ignoreReason: 'System Record IDs are retained in System Mappings',
    },
    {
      name: 'employeeId',
      localPath: 'data.employeeId',
      canonicalPath: 'Employee.employeeId',
      direction: 'inbound',
      required: false,
      correspondence: 'direct',
    },
    {
      name: 'legacyManagerEmployeeId',
      localPath: 'data.managerEmployeeId',
      direction: 'inbound',
      required: false,
      correspondence: 'ignored',
      ignoreReason: 'Compatibility lookup for legacy System Mappings only',
    },
    {
      name: 'firstName',
      localPath: 'data.firstName',
      canonicalPath: 'Person.firstName',
      direction: 'inbound',
      required: false,
      correspondence: 'direct',
    },
    {
      name: 'lastName',
      localPath: 'data.lastName',
      canonicalPath: 'Person.lastName',
      direction: 'inbound',
      required: false,
      correspondence: 'direct',
    },
    {
      name: 'email',
      localPath: 'data.email',
      canonicalPath: 'Person.email',
      direction: 'inbound',
      required: false,
      correspondence: 'direct',
    },
    {
      name: 'displayName',
      localPath: 'data.displayName',
      canonicalPaths: ['Person.firstName', 'Person.lastName'],
      direction: 'inbound',
      required: false,
      correspondence: 'transform',
      transform: 'person-display-name-to-names',
    },
    {
      name: 'department',
      localPath: 'data.department',
      canonicalPath: 'Employee.department',
      direction: 'inbound',
      required: false,
      correspondence: 'direct',
    },
    {
      name: 'startDate',
      localPath: 'data.startDate',
      canonicalPath: 'Employee.startDate',
      direction: 'inbound',
      required: false,
      correspondence: 'direct',
    },
  ],
  relationships: [
    {
      name: 'manager',
      localPath: 'data.managerId',
      canonicalRelationship: 'Employee.manager',
      direction: 'inbound',
      required: false,
    },
  ],
});

function hrEmployeeField(name: string, required: boolean) {
  const field = hrEmployeeContract.fields.find(
    (candidate) => candidate.name === name,
  );
  if (field === undefined) {
    throw new Error(`HR Employee contract is missing field ${name}`);
  }
  if (field.required !== required) {
    throw new Error(
      `HR Employee contract field ${name} must be ${
        required ? 'required' : 'optional'
      }`,
    );
  }
  return field;
}

export const hrEmployeeIdInputSchema = z.union([
  z.string(),
  z.number(),
]);

export const hrEmployeeIdSchema = hrEmployeeIdInputSchema
  .transform(normaliseHrEmployeeId)
  .pipe(z.string().min(1));

export function normaliseHrEmployeeId(value: string | number): string {
  return String(value).trim().toLowerCase();
}

export const hrManagerSystemRecordIdSchema = z.preprocess(
  (value) =>
    value === null || (
      typeof value === 'string' && value.trim() === ''
    )
      ? undefined
      : value,
  z.number().int().positive().optional(),
);

export const hrEmployeeRecordSchema = z.object({
  id: hrEmployeeField('systemRecordId', true).correspondence === 'ignored'
    ? z.number().int().positive()
    : z.never(),
  employeeId: hrEmployeeField('employeeId', false).correspondence === 'direct'
    ? hrEmployeeIdSchema.optional()
    : z.never(),
  legacyEmployeeId: hrEmployeeIdInputSchema.transform(String).optional(),
  email: hrEmployeeField('email', false).correspondence === 'direct'
    ? z.string().trim().email().optional()
    : z.never(),
  firstName: hrEmployeeField('firstName', false).correspondence === 'direct'
    ? z.string().trim().optional()
    : z.never(),
  lastName: hrEmployeeField('lastName', false).correspondence === 'direct'
    ? z.string().trim().optional()
    : z.never(),
  department: hrEmployeeField('department', false).correspondence === 'direct'
    ? z.string().trim().min(1).optional()
    : z.never(),
  startDate: hrEmployeeField('startDate', false).correspondence === 'direct'
    ? z.string().trim().min(1).optional()
    : z.never(),
  managerId: hrManagerSystemRecordIdSchema,
  version: z.union([z.string(), z.number()]).optional(),
  updatedAt: z.string().datetime().optional(),
});

export type HrEmployeeRecord = z.infer<typeof hrEmployeeRecordSchema>;

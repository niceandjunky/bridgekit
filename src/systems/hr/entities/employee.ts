// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  defineSystem,
  defineSystemEntityContract,
} from '../../contracts/registry.js';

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
      name: 'externalId',
      localPath: 'data.employeeId',
      direction: 'inbound',
      required: true,
      correspondence: 'ignored',
      ignoreReason: 'External identifiers are retained in System Mappings',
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

export const hrEmployeeRecordSchema = z.object({
  id: hrEmployeeField('externalId', true).correspondence === 'ignored'
    ? z.string().trim().min(1)
    : z.never(),
  email: hrEmployeeField('email', false).correspondence === 'direct'
    ? z.string().trim().email().optional()
    : z.never(),
  firstName: hrEmployeeField('firstName', false).correspondence === 'direct'
    ? z.string().trim().optional()
    : z.never(),
  lastName: hrEmployeeField('lastName', false).correspondence === 'direct'
    ? z.string().trim().optional()
    : z.never(),
});

export type HrEmployeeRecord = z.infer<typeof hrEmployeeRecordSchema>;

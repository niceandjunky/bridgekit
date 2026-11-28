// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type {
  ContractRegistry,
} from '../../contracts/types.js';
import {
  personDisplayNameToNamesTransform,
} from '../../app/entities/person.js';
import {
  hrEmployeeContract,
} from '../entities/employee.js';

export interface CanonicalEmployee {
  externalId: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  department?: string;
  startDate?: string;
  managerExternalId?: string;
}

export const hrNewEmployeeJoinsEvent = {
  sourceSystem: 'hr',
  event: 'new-employee-joins',
} as const;

export const hrEmployeeUpdatedEvent = {
  sourceSystem: 'hr',
  event: 'employee-updated',
} as const;

const externalIdentifierSchema = z.union([
  z.string(),
  z.number(),
]).transform(String);

const hrEmployeeEventSchema = z.object({
  data: z.object({
    employeeId: externalIdentifierSchema,
    firstName: z.string().trim().min(1).optional(),
    lastName: z.string().trim().min(1).optional(),
    email: z.email().optional(),
    displayName: z.string().trim().min(1).optional(),
    department: z.string().trim().min(1).optional(),
    startDate: z.string().trim().min(1).optional(),
    managerId: externalIdentifierSchema.optional(),
  }),
});

export function parseHrEmployeeInbound(
  payload: unknown,
  operation: 'create' | 'update',
  contractRegistry?: ContractRegistry,
): CanonicalEmployee {
  const { data } = hrEmployeeEventSchema.parse(payload);
  let firstName = data.firstName;
  let lastName = data.lastName;
  const displayName = hrEmployeeContract.fields.find(
    (field) => field.name === 'displayName',
  );
  if (
    data.displayName !== undefined &&
    displayName?.correspondence === 'transform'
  ) {
    const transform = contractRegistry === undefined
      ? personDisplayNameToNamesTransform
      : contractRegistry.getTransform(displayName.transform);
    if (transform.cardinality !== 'one-to-many') {
      throw new Error('HR display-name transform must be one-to-many');
    }
    const result = transform.apply(data.displayName);
    if (!Array.isArray(result) || result.length !== 2) {
      throw new Error('person-display-name-to-names must return two names');
    }
    firstName ??= String(result[0]);
    lastName ??= String(result[1]);
  }

  const canonical = {
    externalId: data.employeeId,
    firstName,
    lastName,
    email: data.email,
    department: data.department,
    startDate: data.startDate,
    managerExternalId: data.managerId,
  };
  if (operation === 'update') {
    const { externalId: _externalId, managerExternalId, ...changes } =
      canonical;
    if (
      managerExternalId === undefined &&
      Object.values(changes).every((value) => value === undefined)
    ) {
      throw new z.ZodError([{
        code: 'custom',
        path: ['data'],
        message: 'Employee update must include at least one changed field',
      }]);
    }
  }
  return canonical;
}

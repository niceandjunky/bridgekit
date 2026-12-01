// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type {
  ContractRegistry,
} from '../../../engine/contracts/contract-types.js';
import {
  personDisplayNameToNamesTransform,
} from '../../app/entities/person.js';
import {
  hrEmployeeContract,
  hrEmployeeIdInputSchema,
  normaliseHrEmployeeId,
} from '../entities/employee.js';
import {
  sourceVersionFromObservation,
  type SourceVersion,
} from '../../../engine/contracts/desire-generation.js';

export interface CanonicalEmployee {
  systemRecordId: number;
  employeeId?: string;
  legacyEmployeeId?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  department?: string;
  startDate?: string;
  managerSystemRecordId?: number;
  legacyManagerEmployeeId?: string;
  sourceVersion?: SourceVersion;
}

export const hrNewEmployeeJoinsEvent = {
  sourceSystem: 'hr',
  event: 'new-employee-joins',
} as const;

export const hrEmployeeUpdatedEvent = {
  sourceSystem: 'hr',
  event: 'employee-updated',
} as const;

const systemRecordIdSchema = z.number().int().positive();

const hrEmployeeEventSchema = z.object({
  data: z.object({
    id: systemRecordIdSchema,
    employeeId: hrEmployeeIdInputSchema.optional(),
    firstName: z.string().trim().min(1).optional(),
    lastName: z.string().trim().min(1).optional(),
    email: z.email().optional(),
    displayName: z.string().trim().min(1).optional(),
    department: z.string().trim().min(1).optional(),
    startDate: z.string().trim().min(1).optional(),
    managerId: systemRecordIdSchema.optional(),
    managerEmployeeId: hrEmployeeIdInputSchema.optional(),
    version: hrEmployeeIdInputSchema.optional(),
    updatedAt: z.string().optional(),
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
    systemRecordId: data.id,
    employeeId: data.employeeId === undefined
      ? undefined
      : normaliseHrEmployeeId(data.employeeId),
    legacyEmployeeId: data.employeeId === undefined
      ? undefined
      : String(data.employeeId),
    firstName,
    lastName,
    email: data.email,
    department: data.department,
    startDate: data.startDate,
    managerSystemRecordId: data.managerId,
    legacyManagerEmployeeId: data.managerEmployeeId === undefined
      ? undefined
      : String(data.managerEmployeeId),
    sourceVersion: sourceVersionFromObservation(data),
  };
  if (operation === 'update') {
    const {
      systemRecordId: _systemRecordId,
      managerSystemRecordId,
      sourceVersion: _sourceVersion,
      ...changes
    } =
      canonical;
    if (
      managerSystemRecordId === undefined &&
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

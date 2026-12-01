// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  ActionOperationRegistry,
} from '../../../engine/contracts/action-operation.js';
import type {
  HostContributionInput,
} from '../../../engine/contracts/host-contribution.js';
import {
  defineSystem,
  defineSystemEntityContract,
} from '../../../engine/contracts/contract-factories.js';
import type {
  CanonicalEmployee,
} from '../../hr/events/employee.js';

export const learningSystemDefinition = defineSystem({
  name: 'learning',
  label: 'Learning',
  role: 'destination',
});

export const learningEmployeeContract = defineSystemEntityContract({
  name: 'learning-employee',
  version: '0.1.0',
  system: 'learning',
  entity: 'Employee',
  physicalName: 'employees',
  fields: [
    {
      name: 'employeeId',
      localPath: 'employeeId',
      canonicalPath: 'Employee.employeeId',
      direction: 'outbound',
      required: false,
      correspondence: 'direct',
    },
    {
      name: 'firstName',
      localPath: 'firstName',
      canonicalPath: 'Person.firstName',
      direction: 'outbound',
      required: true,
      correspondence: 'direct',
    },
    {
      name: 'lastName',
      localPath: 'lastName',
      canonicalPath: 'Person.lastName',
      direction: 'outbound',
      required: true,
      correspondence: 'direct',
    },
    {
      name: 'email',
      localPath: 'email',
      canonicalPath: 'Person.email',
      direction: 'outbound',
      required: true,
      correspondence: 'direct',
    },
    {
      name: 'department',
      localPath: 'department',
      canonicalPath: 'Employee.department',
      direction: 'outbound',
      required: false,
      correspondence: 'direct',
    },
    {
      name: 'startDate',
      localPath: 'startDate',
      canonicalPath: 'Employee.startDate',
      direction: 'outbound',
      required: false,
      correspondence: 'direct',
    },
    {
      name: 'active',
      localPath: 'active',
      direction: 'outbound',
      required: false,
      correspondence: 'ignored',
      ignoreReason: 'Managed by lifecycle operations, not ordinary field transfer',
    },
  ],
  relationships: [
    {
      name: 'manager',
      localPath: 'managerId',
      canonicalRelationship: 'Employee.manager',
      direction: 'outbound',
      required: false,
    },
  ],
});

const learningEmployeeCreateSchema = z.object({
  employeeId: z.string().min(1).optional(),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  email: z.email(),
  department: z.string().min(1).optional(),
  startDate: z.string().min(1).optional(),
  managerId: z.string().min(1).optional(),
});

const learningEmployeeUpdateSchema = learningEmployeeCreateSchema
  .partial()
  .extend({
    managerId: z.string().min(1).nullable().optional(),
    active: z.boolean().optional(),
  })
  .refine(
    (changes) => Object.values(changes).some((value) => value !== undefined),
    { message: 'Employee update must include at least one changed field' },
  );

const learningEmployeeDeactivateSchema = z.object({}).passthrough();

const create = z.object({
  operation: z.literal('learning.createEmployee'),
  payload: learningEmployeeCreateSchema,
  targetId: z.never().optional(),
}).passthrough();

const update = z.object({
  operation: z.literal('learning.updateEmployee'),
  targetId: z.string().min(1),
  payload: learningEmployeeUpdateSchema,
}).passthrough();

const deactivate = z.object({
  operation: z.literal('learning.deactivateEmployee'),
  targetId: z.string().min(1),
  payload: learningEmployeeDeactivateSchema,
}).passthrough();

const deliveryBase = z.object({
  targetSystem: z.string().min(1),
  idempotencyKey: z.string().min(1),
});

export const learningEmployeeActionOperations = [
  {
    operation: 'learning.createEmployee',
    processOutputSchema: z.toJSONSchema(create),
    driverInputSchema: z.toJSONSchema(deliveryBase.extend({
      operation: z.literal('learning.createEmployee'),
      payload: learningEmployeeCreateSchema,
      targetId: z.never().optional(),
    }).passthrough()),
  },
  {
    operation: 'learning.updateEmployee',
    processOutputSchema: requireNonEmptyPayload(z.toJSONSchema(update)),
    driverInputSchema: requireNonEmptyPayload(
      z.toJSONSchema(deliveryBase.extend({
        operation: z.literal('learning.updateEmployee'),
        targetId: z.string().min(1),
        payload: learningEmployeeUpdateSchema,
      }).passthrough()),
    ),
  },
  {
    operation: 'learning.deactivateEmployee',
    processOutputSchema: z.toJSONSchema(deactivate),
    driverInputSchema: z.toJSONSchema(deliveryBase.extend({
      operation: z.literal('learning.deactivateEmployee'),
      targetId: z.string().min(1),
      payload: learningEmployeeDeactivateSchema,
    }).passthrough()),
  },
] satisfies NonNullable<HostContributionInput['operations']>;

export function createPersonEmployeeActionOperationRegistry(
): ActionOperationRegistry {
  const registry = new ActionOperationRegistry();
  for (const operation of learningEmployeeActionOperations) {
    registry.register(operation);
  }
  return registry;
}

export function toLearningEmployeeCreatePayload(
  employee: CanonicalEmployee,
  managerId?: string,
) {
  return learningEmployeeCreateSchema.parse(compactDefined({
    employeeId: employee.employeeId,
    firstName: employee.firstName,
    lastName: employee.lastName,
    email: employee.email,
    department: employee.department,
    startDate: employee.startDate,
    managerId,
  }));
}

export function toLearningEmployeeUpdatePayload(
  employee: CanonicalEmployee,
  managerId?: string | null,
  active?: boolean,
) {
  return learningEmployeeUpdateSchema.parse(compactDefined({
    employeeId: employee.employeeId,
    firstName: employee.firstName,
    lastName: employee.lastName,
    email: employee.email,
    department: employee.department,
    startDate: employee.startDate,
    managerId,
    active,
  }));
}

function compactDefined(
  values: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  );
}

function requireNonEmptyPayload(
  jsonSchema: unknown,
): Record<string, unknown> {
  const objectSchema = z.record(z.string(), z.unknown());
  const operation = objectSchema.parse(jsonSchema);
  const properties = objectSchema.parse(operation.properties);
  const payload = objectSchema.parse(properties.payload);
  return {
    ...operation,
    properties: {
      ...properties,
      payload: {
        ...payload,
        minProperties: 1,
      },
    },
  };
}

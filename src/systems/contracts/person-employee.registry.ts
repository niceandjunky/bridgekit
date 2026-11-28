// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  createContractRegistry,
  defineCanonicalEntity,
  defineMappingTransform,
  defineSystem,
  defineSystemEntityContract,
} from './registry.js';
import type {
  CanonicalEntityDefinition,
  ContractRegistry,
  MappingTransformDefinition,
  RegistryConfiguration,
  SystemDefinition,
  SystemEntityContract,
} from './types.js';
import { ActionOperationRegistry } from '../../engine/contracts/action-operation.js';

export interface CanonicalEmployee {
  externalId: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  department?: string;
  startDate?: string;
  managerExternalId?: string;
}

export const personEntityDefinition = defineCanonicalEntity({
  name: 'Person',
  version: '0.1.0',
  label: 'Person',
  labelPlural: 'People',
  identityStrategy: 'app-uuid',
  tableName: 'people',
  fields: [
    {
      name: 'firstName',
      type: 'string',
      persistence: 'persistent',
      columnName: 'first_name',
      matchingRole: 'full',
      normalisation: 'trim-lowercase',
      authoritativeSystems: ['hr'],
    },
    {
      name: 'lastName',
      type: 'string',
      persistence: 'persistent',
      columnName: 'last_name',
      matchingRole: 'full',
      normalisation: 'trim-lowercase',
      authoritativeSystems: ['hr'],
    },
    {
      name: 'email',
      type: 'string',
      persistence: 'persistent',
      columnName: 'email',
      matchingRole: 'full',
      partialMatch: true,
      normalisation: 'trim-lowercase',
      authoritativeSystems: ['hr'],
    },
    {
      name: 'displayName',
      type: 'string',
      persistence: 'transient',
    },
  ],
  relationships: [],
});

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

export const hrSystemDefinition = defineSystem({
  name: 'hr',
  label: 'Human Resources',
  role: 'source',
});

export const learningSystemDefinition = defineSystem({
  name: 'learning',
  label: 'Learning',
  role: 'destination',
});

export const personNamesToDisplayNameTransform = defineMappingTransform({
  name: 'person-names-to-display-name',
  cardinality: 'many-to-one',
  inputPaths: ['Person.firstName', 'Person.lastName'],
  outputPaths: ['Person.displayName'],
  lossless: false,
  inverseName: 'person-display-name-to-names',
  apply: (inputs: readonly unknown[]) => inputs.map(String).join(' ').trim(),
});

export const personDisplayNameToNamesTransform = defineMappingTransform({
  name: 'person-display-name-to-names',
  cardinality: 'one-to-many',
  inputPaths: ['Person.displayName'],
  outputPaths: ['Person.firstName', 'Person.lastName'],
  lossless: false,
  inverseOf: 'person-names-to-display-name',
  apply: (input: unknown) => {
    const [firstName, ...lastNameParts] = String(input).trim().split(/\s+/);
    return [firstName ?? '', lastNameParts.join(' ')];
  },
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

export const learningEmployeeContract = defineSystemEntityContract({
  name: 'learning-employee',
  version: '0.1.0',
  system: 'learning',
  entity: 'Employee',
  physicalName: 'employees',
  fields: [
    {
      name: 'externalId',
      localPath: 'employeeId',
      direction: 'outbound',
      required: true,
      correspondence: 'ignored',
      ignoreReason: 'External identifiers are supplied by System Mappings',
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

const canonicalEntities: readonly CanonicalEntityDefinition[] = [
  personEntityDefinition,
  employeeEntityDefinition,
];
const systems: readonly SystemDefinition[] = [
  hrSystemDefinition,
  learningSystemDefinition,
];
const contracts: readonly SystemEntityContract[] = [
  hrEmployeeContract,
  learningEmployeeContract,
];
const transforms: readonly MappingTransformDefinition[] = [
  personNamesToDisplayNameTransform,
  personDisplayNameToNamesTransform,
];

export const personEmployeeRegistryConfiguration: RegistryConfiguration = {
  canonicalEntities,
  systems,
  contracts,
  transforms,
};

export default personEmployeeRegistryConfiguration;

let personEmployeeRegistry: ContractRegistry | undefined;

export function getPersonEmployeeRegistry(): ContractRegistry {
  personEmployeeRegistry ??= createContractRegistry(
    personEmployeeRegistryConfiguration,
  );
  return personEmployeeRegistry;
}

function hrEmployeeField(name: string, required: boolean) {
  const field = hrEmployeeContract.fields.find((candidate) => candidate.name === name);
  if (field === undefined) {
    throw new Error(`HR Employee contract is missing field ${name}`);
  }
  if (field.required !== required) {
    throw new Error(
      `HR Employee contract field ${name} must be ${required ? 'required' : 'optional'}`,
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

const externalIdentifierSchema = z.union([z.string(), z.number()]).transform(String);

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

const learningEmployeeCreateSchema = z.object({
  employeeId: z.string().min(1),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  email: z.email(),
  department: z.string().min(1).optional(),
  startDate: z.string().min(1).optional(),
  managerId: z.string().min(1).optional(),
});

const learningEmployeeUpdateSchema = learningEmployeeCreateSchema
  .omit({ employeeId: true })
  .partial()
  .refine(
    (changes) => Object.values(changes).some((value) => value !== undefined),
    { message: 'Employee update must include at least one changed field' },
  );

export function createPersonEmployeeActionOperationRegistry(
): ActionOperationRegistry {
  const create = z.object({
    operation: z.literal('createEmployee'),
    payload: learningEmployeeCreateSchema,
    targetId: z.never().optional(),
  }).passthrough();
  const update = z.object({
    operation: z.literal('updateEmployee'),
    targetId: z.string().min(1),
    payload: learningEmployeeUpdateSchema,
  }).passthrough();
  const deliveryBase = z.object({
    targetSystem: z.string().min(1),
    idempotencyKey: z.string().min(1),
  });

  return new ActionOperationRegistry()
    .registerCompatibility({
      operation: 'createEmployee',
      processOutputSchema: z.toJSONSchema(create),
      driverInputSchema: z.toJSONSchema(deliveryBase.extend({
        operation: z.literal('createEmployee'),
        payload: learningEmployeeCreateSchema,
        targetId: z.never().optional(),
      }).passthrough()),
    })
    .registerCompatibility({
      operation: 'updateEmployee',
      processOutputSchema: requireNonEmptyPayload(z.toJSONSchema(update)),
      driverInputSchema: requireNonEmptyPayload(
        z.toJSONSchema(deliveryBase.extend({
          operation: z.literal('updateEmployee'),
          targetId: z.string().min(1),
          payload: learningEmployeeUpdateSchema,
        }).passthrough()),
      ),
    });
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

export function parseHrEmployeeInbound(
  payload: unknown,
  operation: 'create' | 'update',
  contractRegistry: ContractRegistry = getPersonEmployeeRegistry(),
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
    const transform = contractRegistry.getTransform(displayName.transform);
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
    const { externalId: _externalId, managerExternalId, ...changes } = canonical;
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

export function toLearningEmployeeCreatePayload(
  employee: CanonicalEmployee,
  managerId?: string,
) {
  return learningEmployeeCreateSchema.parse({
    employeeId: employee.externalId,
    firstName: employee.firstName,
    lastName: employee.lastName,
    email: employee.email,
    department: employee.department,
    startDate: employee.startDate,
    managerId,
  });
}

export function toLearningEmployeeUpdatePayload(
  employee: CanonicalEmployee,
  managerId?: string,
) {
  return learningEmployeeUpdateSchema.parse({
    firstName: employee.firstName,
    lastName: employee.lastName,
    email: employee.email,
    department: employee.department,
    startDate: employee.startDate,
    managerId,
  });
}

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
  MappingTransformDefinition,
  RegistryConfiguration,
  SystemDefinition,
  SystemEntityContract,
} from './types.js';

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

export const personEmployeeRegistry = createContractRegistry(
  personEmployeeRegistryConfiguration,
);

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

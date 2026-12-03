// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { ActionOperationRegistry } from '../../src/contracts/action-operation.js';
import {
  createContractRegistry,
  defineCanonicalEntity,
  defineMappingTransform,
  defineSystem,
  defineSystemEntityContract,
  type ContractRegistry,
} from '../../src/contracts/contract-registry.js';
import {
  ProcessReactionRegistry,
  registerProcessReactionContributions,
} from '../../src/contracts/process-reaction.js';

export const fixturePersonEntity = defineCanonicalEntity({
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
      matchingGroup: 'name',
      normalisation: 'trim-lowercase',
      authoritativeSystems: ['hr'],
    },
    {
      name: 'lastName',
      type: 'string',
      persistence: 'persistent',
      columnName: 'last_name',
      matchingRole: 'full',
      matchingGroup: 'name',
      normalisation: 'trim-lowercase',
      authoritativeSystems: ['hr'],
    },
    {
      name: 'email',
      type: 'string',
      persistence: 'persistent',
      matchingRole: 'full',
      matchingGroup: 'email',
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

export const fixtureEmployeeEntity = defineCanonicalEntity({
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
      matchingRole: 'full',
      matchingGroup: 'employeeId',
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

const namesToDisplayName = defineMappingTransform({
  name: 'person-names-to-display-name',
  cardinality: 'many-to-one',
  inputPaths: ['Person.firstName', 'Person.lastName'],
  outputPaths: ['Person.displayName'],
  lossless: false,
  inverseName: 'person-display-name-to-names',
  apply: (inputs: readonly unknown[]) =>
    inputs.map(String).join(' ').trim(),
});

const displayNameToNames = defineMappingTransform({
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

const fixtureSourceSystem = defineSystem({
  name: 'hr',
  label: 'Fixture source',
  role: 'source',
});

const fixtureTargetSystem = defineSystem({
  name: 'learning',
  label: 'Fixture target',
  role: 'destination',
});

const fixtureSourceContract = defineSystemEntityContract({
  name: 'fixture-source-employee',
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
      ignoreReason: 'The System Record ID is retained in mappings',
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
  ],
  relationships: [],
});

const fixtureTargetContract = defineSystemEntityContract({
  name: 'fixture-target-employee',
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
  ],
  relationships: [],
});

export const fixtureRegistryConfiguration = {
  systems: [fixtureSourceSystem, fixtureTargetSystem],
  canonicalEntities: [fixturePersonEntity, fixtureEmployeeEntity],
  contracts: [fixtureSourceContract, fixtureTargetContract],
  transforms: [namesToDisplayName, displayNameToNames],
} as const;

let fixtureRegistry: ContractRegistry | undefined;

export function getFixtureRegistry(): ContractRegistry {
  fixtureRegistry ??= createContractRegistry(fixtureRegistryConfiguration);
  return fixtureRegistry;
}

const createSchema = z.object({
  operation: z.literal('learning.createEmployee'),
  payload: z.object({
    employeeId: z.string().min(1).optional(),
    firstName: z.string().min(1),
    lastName: z.string().min(1),
    email: z.email(),
    department: z.string().min(1).optional(),
    startDate: z.string().min(1).optional(),
    managerId: z.string().min(1).optional(),
  }),
  targetId: z.never().optional(),
}).passthrough();

const updateSchema = z.object({
  operation: z.literal('learning.updateEmployee'),
  targetId: z.string().min(1),
  payload: z.object({
    employeeId: z.string().min(1).optional(),
    firstName: z.string().min(1).optional(),
    lastName: z.string().min(1).optional(),
    email: z.email().optional(),
    department: z.string().min(1).optional(),
    startDate: z.string().min(1).optional(),
    managerId: z.string().min(1).nullable().optional(),
    active: z.boolean().optional(),
  }).refine(
    (changes) => Object.values(changes).some((value) => value !== undefined),
  ),
}).passthrough();

const deactivateSchema = z.object({
  operation: z.literal('learning.deactivateEmployee'),
  targetId: z.string().min(1),
  payload: z.object({}).passthrough(),
}).passthrough();

const deliveryBase = z.object({
  targetSystem: z.string().min(1),
  idempotencyKey: z.string().min(1),
});

export const fixtureActionOperations = [
  {
    operation: 'learning.createEmployee',
    processOutputSchema: z.toJSONSchema(createSchema),
    driverInputSchema: z.toJSONSchema(deliveryBase.extend({
      operation: z.literal('learning.createEmployee'),
      payload: createSchema.shape.payload,
      targetId: z.never().optional(),
    }).passthrough()),
  },
  {
    operation: 'learning.updateEmployee',
    processOutputSchema: requireNonEmptyPayload(z.toJSONSchema(updateSchema)),
    driverInputSchema: requireNonEmptyPayload(z.toJSONSchema(
      deliveryBase.extend({
        operation: z.literal('learning.updateEmployee'),
        targetId: z.string().min(1),
        payload: updateSchema.shape.payload,
      }).passthrough(),
    )),
  },
  {
    operation: 'learning.deactivateEmployee',
    processOutputSchema: z.toJSONSchema(deactivateSchema),
    driverInputSchema: z.toJSONSchema(deliveryBase.extend({
      operation: z.literal('learning.deactivateEmployee'),
      targetId: z.string().min(1),
      payload: deactivateSchema.shape.payload,
    }).passthrough()),
  },
];

export function createFixtureActionOperationRegistry(
): ActionOperationRegistry {
  const registry = new ActionOperationRegistry();
  for (const operation of fixtureActionOperations) {
    registry.register(operation);
  }
  return registry;
}

export function createFixtureProcessReactionRegistry(
  registry = new ProcessReactionRegistry(),
): ProcessReactionRegistry {
  registerProcessReactionContributions(registry, [{
    name: 'fixture-source-created',
    sourceSystem: 'hr',
    event: 'new-employee-joins',
    targetSystem: 'learning',
    process: {
      prepare: async (trigger, context) => {
        const payload = parseFixtureEvent(trigger.payload);
        const existing = await context.appClient.resolveCanonicalIdentity(
          'entity-employee',
          'hr',
          String(payload.id),
        );
        return { payload, existing };
      },
      transform: (_trigger, prepared) => {
        const { payload, existing } = prepared as {
          payload: FixtureEvent;
          existing: string | null;
        };
        const mappingIntent = {
          entityId: 'entity-employee',
          targetSystem: 'learning',
          sourceSystem: 'hr',
          sourceExternalId: String(payload.id),
        };
        const operation = {
          operation: 'learning.createEmployee' as const,
          payload: {
            ...(payload.employeeId === undefined
              ? {}
              : { employeeId: payload.employeeId }),
            firstName: payload.firstName,
            lastName: payload.lastName,
            email: payload.email,
          },
          desireIntent: {
            entityId: 'entity-employee',
            ...(existing === null ? {} : { internalId: existing }),
            sourceSystem: 'hr',
            sourceExternalId: String(payload.id),
          },
        };
        return existing === null
          ? {
              ...operation,
              mappingIntent,
              materializationIntent: {
                entityId: 'entity-employee',
                sourceSystem: 'hr',
                sourceExternalId: String(payload.id),
                employeeId: payload.employeeId,
                person: {
                  firstName: payload.firstName,
                  lastName: payload.lastName,
                  email: payload.email,
                },
              },
            }
          : {
              ...operation,
              mappingIntent: { ...mappingIntent, internalId: existing },
            };
      },
    },
  }]);
  return registry;
}

interface FixtureEvent {
  id: number;
  employeeId?: string;
  firstName: string;
  lastName: string;
  email: string;
}

function parseFixtureEvent(input: unknown): FixtureEvent {
  const parsed = z.object({
    data: z.object({
      id: z.number(),
      employeeId: z.string().optional(),
      firstName: z.string(),
      lastName: z.string(),
      email: z.email(),
    }),
  }).parse(input);
  return parsed.data;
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

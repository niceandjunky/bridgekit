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

export const fixtureIdentityEntity = defineCanonicalEntity({
  name: 'Identity',
  version: '0.1.0',
  label: 'Identity',
  labelPlural: 'People',
  identityStrategy: 'app-uuid',
  tableName: 'identities',
  fields: [
    {
      name: 'firstName',
      type: 'string',
      persistence: 'persistent',
      columnName: 'first_name',
      matchingRole: 'full',
      matchingGroup: 'name',
      normalisation: 'trim-lowercase',
      authoritativeSystems: ['origin'],
    },
    {
      name: 'lastName',
      type: 'string',
      persistence: 'persistent',
      columnName: 'last_name',
      matchingRole: 'full',
      matchingGroup: 'name',
      normalisation: 'trim-lowercase',
      authoritativeSystems: ['origin'],
    },
    {
      name: 'email',
      type: 'string',
      persistence: 'persistent',
      matchingRole: 'full',
      matchingGroup: 'email',
      normalisation: 'trim-lowercase',
      authoritativeSystems: ['origin'],
    },
    {
      name: 'displayName',
      type: 'string',
      persistence: 'transient',
    },
  ],
  relationships: [],
});

export const fixtureProfileEntity = defineCanonicalEntity({
  name: 'Profile',
  version: '0.1.0',
  label: 'Profile',
  labelPlural: 'Profiles',
  identityStrategy: 'app-uuid',
  parentEntity: 'Identity',
  tableName: 'profiles',
  fields: [
    {
      name: 'recordKey',
      type: 'string',
      persistence: 'persistent',
      columnName: 'profile_id',
      matchingRole: 'full',
      matchingGroup: 'recordKey',
      normalisation: 'trim-lowercase',
      authoritativeSystems: ['origin'],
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
      name: 'identity',
      targetEntity: 'Identity',
      cardinality: 'many-to-one',
      resolution: 'identity',
      persistence: 'persistent',
      columnName: 'identity_id',
    },
    {
      name: 'manager',
      targetEntity: 'Profile',
      cardinality: 'many-to-one',
      resolution: 'identity',
      persistence: 'persistent',
      columnName: 'manager_profile_id',
    },
  ],
});

const namesToDisplayName = defineMappingTransform({
  name: 'identity-names-to-display-name',
  cardinality: 'many-to-one',
  inputPaths: ['Identity.firstName', 'Identity.lastName'],
  outputPaths: ['Identity.displayName'],
  lossless: false,
  inverseName: 'identity-display-name-to-names',
  apply: (inputs: readonly unknown[]) =>
    inputs.map(String).join(' ').trim(),
});

const displayNameToNames = defineMappingTransform({
  name: 'identity-display-name-to-names',
  cardinality: 'one-to-many',
  inputPaths: ['Identity.displayName'],
  outputPaths: ['Identity.firstName', 'Identity.lastName'],
  lossless: false,
  inverseOf: 'identity-names-to-display-name',
  apply: (input: unknown) => {
    const [firstName, ...lastNameParts] = String(input).trim().split(/\s+/);
    return [firstName ?? '', lastNameParts.join(' ')];
  },
});

const fixtureSourceSystem = defineSystem({
  name: 'origin',
  label: 'Fixture source',
  role: 'source',
});

const fixtureTargetSystem = defineSystem({
  name: 'destination',
  label: 'Fixture target',
  role: 'destination',
});

const fixtureSourceContract = defineSystemEntityContract({
  name: 'fixture-source-profile',
  version: '0.1.0',
  system: 'origin',
  entity: 'Profile',
  physicalName: 'profiles',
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
      name: 'recordKey',
      localPath: 'data.recordKey',
      canonicalPath: 'Profile.recordKey',
      direction: 'inbound',
      required: false,
      correspondence: 'direct',
    },
    {
      name: 'firstName',
      localPath: 'data.firstName',
      canonicalPath: 'Identity.firstName',
      direction: 'inbound',
      required: false,
      correspondence: 'direct',
    },
    {
      name: 'lastName',
      localPath: 'data.lastName',
      canonicalPath: 'Identity.lastName',
      direction: 'inbound',
      required: false,
      correspondence: 'direct',
    },
    {
      name: 'email',
      localPath: 'data.email',
      canonicalPath: 'Identity.email',
      direction: 'inbound',
      required: false,
      correspondence: 'direct',
    },
  ],
  relationships: [],
});

const fixtureTargetContract = defineSystemEntityContract({
  name: 'fixture-target-profile',
  version: '0.1.0',
  system: 'destination',
  entity: 'Profile',
  physicalName: 'profiles',
  fields: [
    {
      name: 'recordKey',
      localPath: 'recordKey',
      canonicalPath: 'Profile.recordKey',
      direction: 'outbound',
      required: false,
      correspondence: 'direct',
    },
    {
      name: 'firstName',
      localPath: 'firstName',
      canonicalPath: 'Identity.firstName',
      direction: 'outbound',
      required: true,
      correspondence: 'direct',
    },
    {
      name: 'lastName',
      localPath: 'lastName',
      canonicalPath: 'Identity.lastName',
      direction: 'outbound',
      required: true,
      correspondence: 'direct',
    },
    {
      name: 'email',
      localPath: 'email',
      canonicalPath: 'Identity.email',
      direction: 'outbound',
      required: true,
      correspondence: 'direct',
    },
  ],
  relationships: [],
});

export const fixtureRegistryConfiguration = {
  systems: [fixtureSourceSystem, fixtureTargetSystem],
  canonicalEntities: [fixtureIdentityEntity, fixtureProfileEntity],
  contracts: [fixtureSourceContract, fixtureTargetContract],
  transforms: [namesToDisplayName, displayNameToNames],
} as const;

let fixtureRegistry: ContractRegistry | undefined;

export function getFixtureRegistry(): ContractRegistry {
  fixtureRegistry ??= createContractRegistry(fixtureRegistryConfiguration);
  return fixtureRegistry;
}

const createSchema = z.object({
  operation: z.literal('destination.createProfile'),
  payload: z.object({
    recordKey: z.string().min(1).optional(),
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
  operation: z.literal('destination.updateProfile'),
  targetId: z.string().min(1),
  payload: z.object({
    recordKey: z.string().min(1).optional(),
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
  operation: z.literal('destination.deactivateProfile'),
  targetId: z.string().min(1),
  payload: z.object({}).passthrough(),
}).passthrough();

const deliveryBase = z.object({
  targetSystem: z.string().min(1),
  idempotencyKey: z.string().min(1),
});

export const fixtureActionOperations = [
  {
    operation: 'destination.createProfile',
    processOutputSchema: z.toJSONSchema(createSchema),
    driverInputSchema: z.toJSONSchema(deliveryBase.extend({
      operation: z.literal('destination.createProfile'),
      payload: createSchema.shape.payload,
      targetId: z.never().optional(),
    }).passthrough()),
  },
  {
    operation: 'destination.updateProfile',
    processOutputSchema: requireNonEmptyPayload(z.toJSONSchema(updateSchema)),
    driverInputSchema: requireNonEmptyPayload(z.toJSONSchema(
      deliveryBase.extend({
        operation: z.literal('destination.updateProfile'),
        targetId: z.string().min(1),
        payload: updateSchema.shape.payload,
      }).passthrough(),
    )),
  },
  {
    operation: 'destination.deactivateProfile',
    processOutputSchema: z.toJSONSchema(deactivateSchema),
    driverInputSchema: z.toJSONSchema(deliveryBase.extend({
      operation: z.literal('destination.deactivateProfile'),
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
    sourceSystem: 'origin',
    event: 'record-created',
    targetSystem: 'destination',
    process: {
      prepare: async (trigger, context) => {
        const payload = parseFixtureEvent(trigger.payload);
        const existing = await context.appClient.resolveCanonicalIdentity(
          'entity-profile',
          'origin',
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
          entityId: 'entity-profile',
          targetSystem: 'destination',
          sourceSystem: 'origin',
          sourceExternalId: String(payload.id),
        };
        const operation = {
          operation: 'destination.createProfile' as const,
          payload: {
            ...(payload.recordKey === undefined
              ? {}
              : { recordKey: payload.recordKey }),
            firstName: payload.firstName,
            lastName: payload.lastName,
            email: payload.email,
          },
          desireIntent: {
            entityId: 'entity-profile',
            ...(existing === null ? {} : { internalId: existing }),
            sourceSystem: 'origin',
            sourceExternalId: String(payload.id),
          },
        };
        return existing === null
          ? {
              ...operation,
              mappingIntent,
              materializationIntent: {
                entityId: 'entity-profile',
                sourceSystem: 'origin',
                sourceExternalId: String(payload.id),
                recordKey: payload.recordKey,
                identity: {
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
  recordKey?: string;
  firstName: string;
  lastName: string;
  email: string;
}

function parseFixtureEvent(input: unknown): FixtureEvent {
  const parsed = z.object({
    data: z.object({
      id: z.number(),
      recordKey: z.string().optional(),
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

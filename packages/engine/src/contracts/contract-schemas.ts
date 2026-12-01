// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  canonicalScalarTypes,
  normalisationPolicies,
  type ManyToManyMappingTransform,
  type ManyToOneMappingTransform,
  type MappingTransformDefinition,
  type OneToManyMappingTransform,
  type OneToOneMappingTransform,
} from './contract-types.js';
import { functionSchema } from './schema-helpers.js';

const nameSchema = z.string().trim().min(1).regex(/^[A-Za-z][A-Za-z0-9_-]*$/);
const physicalNameSchema = z.string().trim().min(1);
const pathSchema = z.string().trim().min(1);
const versionSchema = z.string().regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/);

export const canonicalFieldSchema = z
  .object({
    name: nameSchema,
    type: z.enum(canonicalScalarTypes),
    persistence: z.enum(['persistent', 'transient']),
    columnName: physicalNameSchema.optional(),
    matchingRole: z.enum(['full', 'partial', 'none']).default('none'),
    matchingGroup: nameSchema.optional(),
    partialMatch: z.boolean().default(false),
    normalisation: z.enum(normalisationPolicies).optional(),
    authoritativeSystems: z.array(nameSchema).readonly().default([]),
  })
  .strict()
  .superRefine((field, context) => {
    if (field.persistence === 'transient' && field.columnName !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['columnName'],
        message: 'transient fields cannot declare APP column names',
      });
    }
    if (
      (field.matchingRole !== 'none' || field.partialMatch) &&
      (field.normalisation === undefined || field.normalisation === 'none')
    ) {
      context.addIssue({
        code: 'custom',
        path: ['normalisation'],
        message: 'matching fields require a normalisation policy',
      });
    }
    if (field.matchingGroup !== undefined && field.matchingRole !== 'full') {
      context.addIssue({
        code: 'custom',
        path: ['matchingGroup'],
        message: 'only full-match fields can declare a matching group',
      });
    }
  });

const canonicalRelationshipSchema = z
  .object({
    name: nameSchema,
    targetEntity: nameSchema,
    cardinality: z.enum(['one-to-one', 'one-to-many', 'many-to-one', 'many-to-many']),
    resolution: z.literal('identity').default('identity'),
    persistence: z.enum(['persistent', 'transient']).default('persistent'),
    columnName: physicalNameSchema.optional(),
  })
  .strict();

export const canonicalEntityDefinitionSchema = z
  .object({
    name: nameSchema,
    version: versionSchema.default('0.1.0'),
    label: z.string().trim().min(1).optional(),
    labelPlural: z.string().trim().min(1).optional(),
    identityStrategy: z.literal('app-uuid').default('app-uuid'),
    parentEntity: nameSchema.optional(),
    tableName: physicalNameSchema,
    fields: z.array(canonicalFieldSchema).readonly(),
    relationships: z.array(canonicalRelationshipSchema).readonly(),
  })
  .strict()
  .transform((entity) => ({
    ...entity,
    label: entity.label ?? entity.name,
  }));

export const systemDefinitionSchema = z
  .object({
    name: nameSchema,
    label: z.string().trim().min(1),
    role: z.enum(['source', 'destination', 'bidirectional']),
    enabled: z.boolean().default(true),
  })
  .strict();

const contractFieldBase = {
  name: nameSchema,
  localPath: pathSchema,
  direction: z.enum(['inbound', 'outbound', 'bidirectional']),
  required: z.boolean().default(false),
};

const systemContractFieldSchema = z.discriminatedUnion('correspondence', [
  z
    .object({
      ...contractFieldBase,
      canonicalPath: pathSchema,
      correspondence: z.literal('direct'),
    })
    .strict(),
  z
    .object({
      ...contractFieldBase,
      canonicalPaths: z.array(pathSchema).min(1).readonly(),
      correspondence: z.literal('transform'),
      transform: nameSchema,
    })
    .strict(),
  z
    .object({
      ...contractFieldBase,
      correspondence: z.literal('ignored'),
      ignoreReason: z.string().trim().min(1),
    })
    .strict(),
]);

const systemContractRelationshipSchema = z
  .object({
    name: nameSchema,
    localPath: pathSchema,
    canonicalRelationship: pathSchema,
    direction: z.enum(['inbound', 'outbound', 'bidirectional']),
    required: z.boolean().default(false),
  })
  .strict();

export const systemEntityContractSchema = z
  .object({
    name: nameSchema,
    version: versionSchema,
    system: nameSchema,
    entity: nameSchema,
    physicalName: physicalNameSchema.optional(),
    fields: z.array(systemContractFieldSchema).readonly(),
    relationships: z.array(systemContractRelationshipSchema).readonly(),
  })
  .strict();

const transformBase = {
  name: nameSchema,
  lossless: z.boolean(),
  inverseName: nameSchema.optional(),
  inverseOf: nameSchema.optional(),
};
export const mappingTransformDefinitionSchema = z
  .discriminatedUnion('cardinality', [
    z
      .object({
        ...transformBase,
        cardinality: z.literal('one-to-one'),
        inputPaths: z.tuple([pathSchema]).readonly(),
        outputPaths: z.tuple([pathSchema]).readonly(),
        apply: functionSchema<OneToOneMappingTransform['apply']>(
          'apply must be a function',
        ),
      })
      .strict(),
    z
      .object({
        ...transformBase,
        cardinality: z.literal('many-to-one'),
        inputPaths: z.array(pathSchema).min(2).readonly(),
        outputPaths: z.tuple([pathSchema]).readonly(),
        apply: functionSchema<ManyToOneMappingTransform['apply']>(
          'apply must be a function',
        ),
      })
      .strict(),
    z
      .object({
        ...transformBase,
        cardinality: z.literal('one-to-many'),
        inputPaths: z.tuple([pathSchema]).readonly(),
        outputPaths: z.array(pathSchema).min(2).readonly(),
        apply: functionSchema<OneToManyMappingTransform['apply']>(
          'apply must be a function',
        ),
      })
      .strict(),
    z
      .object({
        ...transformBase,
        cardinality: z.literal('many-to-many'),
        inputPaths: z.array(pathSchema).min(2).readonly(),
        outputPaths: z.array(pathSchema).min(2).readonly(),
        apply: functionSchema<ManyToManyMappingTransform['apply']>(
          'apply must be a function',
        ),
      })
      .strict(),
  ])
  .superRefine((transform: MappingTransformDefinition, context) => {
    if (!transform.lossless && transform.inverseName === undefined && transform.inverseOf === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['inverseName'],
        message: 'non-lossless transforms require separately declared inverse behavior',
      });
    }
    if (transform.inverseName !== undefined && transform.inverseOf !== undefined) {
      context.addIssue({
        code: 'custom',
        message: 'a transform may name an inverse or identify itself as an inverse, not both',
      });
    }
  });

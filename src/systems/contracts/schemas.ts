import { z } from 'zod';
import { canonicalScalarTypes } from './types.js';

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
    normalisation: z.string().trim().min(1).optional(),
    authoritativeSystems: z.array(nameSchema).default([]),
  })
  .strict()
  .superRefine((field, context) => {
    if (field.matchingRole !== 'none' && field.normalisation === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['normalisation'],
        message: 'matching fields require a normalisation policy',
      });
    }
  });

const canonicalRelationshipSchema = z
  .object({
    name: nameSchema,
    targetEntity: nameSchema,
    cardinality: z.enum(['one-to-one', 'one-to-many', 'many-to-one', 'many-to-many']),
    persistence: z.enum(['persistent', 'transient']).optional(),
    columnName: physicalNameSchema.optional(),
  })
  .strict();

export const canonicalEntityDefinitionSchema = z
  .object({
    name: nameSchema,
    parentEntity: nameSchema.optional(),
    tableName: physicalNameSchema,
    fields: z.array(canonicalFieldSchema),
    relationships: z.array(canonicalRelationshipSchema),
  })
  .strict();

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
      canonicalPath: pathSchema,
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
    fields: z.array(systemContractFieldSchema),
    relationships: z.array(systemContractRelationshipSchema),
  })
  .strict();

export const mappingTransformDefinitionSchema = z
  .object({
    name: nameSchema,
    cardinality: z.enum(['one-to-one', 'many-to-one', 'one-to-many', 'many-to-many']),
    inputPaths: z.array(pathSchema),
    outputPaths: z.array(pathSchema),
    lossless: z.boolean(),
    inverseName: nameSchema.optional(),
    inverseOf: nameSchema.optional(),
  })
  .strict()
  .superRefine((transform, context) => {
    const oneInput = transform.cardinality === 'one-to-one' || transform.cardinality === 'one-to-many';
    const oneOutput =
      transform.cardinality === 'one-to-one' || transform.cardinality === 'many-to-one';
    const validInputCount =
      transform.inputPaths.length >= 1 &&
      (oneInput ? transform.inputPaths.length === 1 : transform.inputPaths.length > 1);
    const validOutputCount =
      transform.outputPaths.length >= 1 &&
      (oneOutput ? transform.outputPaths.length === 1 : transform.outputPaths.length > 1);

    if (!validInputCount || !validOutputCount) {
      context.addIssue({
        code: 'custom',
        message: `invalid ${transform.cardinality} transform shape`,
      });
    }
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

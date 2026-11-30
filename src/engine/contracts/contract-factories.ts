// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  canonicalEntityDefinitionSchema,
  mappingTransformDefinitionSchema,
  systemDefinitionSchema,
  systemEntityContractSchema,
} from './contract-schemas.js';
import type {
  CanonicalEntityDefinition,
  MappingTransformDefinition,
  SystemDefinition,
  SystemEntityContract,
} from './contract-types.js';

export function defineCanonicalEntity(
  input: z.input<typeof canonicalEntityDefinitionSchema>,
): CanonicalEntityDefinition {
  return canonicalEntityDefinitionSchema.parse(input);
}

export function defineSystem(input: z.input<typeof systemDefinitionSchema>): SystemDefinition {
  return systemDefinitionSchema.parse(input);
}

export function defineSystemEntityContract(
  input: z.input<typeof systemEntityContractSchema>,
): SystemEntityContract {
  return systemEntityContractSchema.parse(input);
}

export function defineMappingTransform(
  input: z.input<typeof mappingTransformDefinitionSchema>,
): MappingTransformDefinition {
  return mappingTransformDefinitionSchema.parse(input);
}

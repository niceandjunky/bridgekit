// SPDX-License-Identifier: Apache-2.0
import {
  defineCanonicalEntity,
  defineMappingTransform,
} from '../../../engine/contracts/contract-factories.js';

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
      columnName: 'email',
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

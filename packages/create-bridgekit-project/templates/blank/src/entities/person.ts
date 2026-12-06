// SPDX-License-Identifier: Apache-2.0
import { defineCanonicalEntity } from '@niceandjunky/bridgekit-engine';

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
    },
    {
      name: 'lastName',
      type: 'string',
      persistence: 'persistent',
      columnName: 'last_name',
    },
    {
      name: 'email',
      type: 'string',
      persistence: 'persistent',
      columnName: 'email',
    },
  ],
  relationships: [
    {
      name: 'organisation',
      targetEntity: 'Organisation',
      cardinality: 'many-to-one',
      resolution: 'identity',
      persistence: 'persistent',
      columnName: 'organisation_id',
    },
  ],
});

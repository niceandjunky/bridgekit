// SPDX-License-Identifier: Apache-2.0
import { defineCanonicalEntity } from '@niceandjunky/bridgekit-engine';

export const organisationEntityDefinition = defineCanonicalEntity({
  name: 'Organisation',
  version: '0.1.0',
  label: 'Organisation',
  labelPlural: 'Organisations',
  identityStrategy: 'app-uuid',
  tableName: 'organisations',
  fields: [
    {
      name: 'name',
      type: 'string',
      persistence: 'persistent',
      columnName: 'name',
    },
  ],
  relationships: [],
});

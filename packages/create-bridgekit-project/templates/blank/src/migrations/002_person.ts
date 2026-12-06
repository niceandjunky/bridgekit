// SPDX-License-Identifier: Apache-2.0
import type {
  EntityMigration,
} from '@niceandjunky/bridgekit-engine';
import {
  expectColumns,
  tableColumns,
} from './001_organisation.js';

export const personMigration: EntityMigration = {
  version: 2,
  name: 'canonical-person-organisation',
  dependsOn: ['canonical-organisation'],
  apply(database) {
    database.exec(`
      CREATE TABLE people (
        id TEXT PRIMARY KEY,
        first_name TEXT,
        last_name TEXT,
        email TEXT,
        organisation_id TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        deleted_at TIMESTAMP,
        FOREIGN KEY (organisation_id) REFERENCES organisations(id)
      );

      CREATE INDEX idx_people_organisation
      ON people(organisation_id)
      WHERE deleted_at IS NULL;

      INSERT INTO entities (id, name, zod_schema)
      VALUES ('entity-person', 'Person', '{}');
    `);
  },
  validate(database) {
    expectColumns(tableColumns(database, 'people'), [
      'id',
      'first_name',
      'last_name',
      'email',
      'organisation_id',
      'created_at',
      'updated_at',
      'deleted_at',
    ]);
    const foreignKeys = database.prepare(
      'PRAGMA foreign_key_list(people)',
    ).all() as Array<{ from: string; table: string; to: string }>;
    if (!foreignKeys.some((foreignKey) =>
      foreignKey.from === 'organisation_id'
      && foreignKey.table === 'organisations'
      && foreignKey.to === 'id',
    )) {
      throw new Error(
        'APP schema drift: people.organisation_id must reference organisations.id',
      );
    }
  },
};

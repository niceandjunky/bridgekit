// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
  EntityPersistenceDatabase,
} from '@niceandjunky/bridgekit-engine';
import {
  expectColumns,
  tableColumns,
} from './001_organisation.js';

export const personMigration = {
  version: 2,
  name: 'canonical-person-organisation',
  dependsOn: ['canonical-organisation'],
  apply(
    database: EntityPersistenceDatabase | AsyncEntityPersistenceDatabase,
  ): void | Promise<void> {
    if ('execute' in database) {
      return (async () => {
        await database.execute(`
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
          )
        `);
        await database.execute(`
          CREATE INDEX idx_people_organisation
          ON people(organisation_id)
          WHERE deleted_at IS NULL
        `);
        await database.execute(`
          INSERT INTO entities (id, name, zod_schema)
          VALUES ('entity-person', 'Person', '{}')
        `);
      })();
    }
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
  validate(
    database: EntityPersistenceDatabase | AsyncEntityPersistenceDatabase,
  ): void | Promise<void> {
    if ('execute' in database) {
      return (async () => {
        const columns = await database.execute<{ name: string }>(
          'PRAGMA table_info(people)',
        );
        expectColumns(columns.rows.map(({ name }) => name), [
          'id',
          'first_name',
          'last_name',
          'email',
          'organisation_id',
          'created_at',
          'updated_at',
          'deleted_at',
        ]);
        const foreignKeys = await database.execute<{
          from: string;
          table: string;
          to: string;
        }>('PRAGMA foreign_key_list(people)');
        assertPersonForeignKey(foreignKeys.rows);
      })();
    }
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
    assertPersonForeignKey(foreignKeys);
  },
} as const;

function assertPersonForeignKey(
  foreignKeys: readonly {
    from: string;
    table: string;
    to: string;
  }[],
): void {
  if (!foreignKeys.some((foreignKey) =>
      foreignKey.from === 'organisation_id'
      && foreignKey.table === 'organisations'
      && foreignKey.to === 'id',
    )) {
      throw new Error(
        'APP schema drift: people.organisation_id must reference organisations.id',
      );
  }
}

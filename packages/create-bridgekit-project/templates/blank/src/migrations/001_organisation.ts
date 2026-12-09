// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
  EntityPersistenceDatabase,
} from '@niceandjunky/bridgekit-engine';

export const organisationMigration = {
  version: 1,
  name: 'canonical-organisation',
  dependsOn: [],
  apply(
    database: EntityPersistenceDatabase | AsyncEntityPersistenceDatabase,
  ): void | Promise<void> {
    if ('execute' in database) {
      return database.execute(`
        CREATE TABLE organisations (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          deleted_at TIMESTAMP
        )
      `).then(async () => {
        await database.execute(`
          INSERT INTO entities (id, name, zod_schema)
          VALUES ('entity-organisation', 'Organisation', '{}')
        `);
      });
    }
    database.exec(`
      CREATE TABLE organisations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        deleted_at TIMESTAMP
      );

      INSERT INTO entities (id, name, zod_schema)
      VALUES ('entity-organisation', 'Organisation', '{}');
    `);
  },
  validate(
    database: EntityPersistenceDatabase | AsyncEntityPersistenceDatabase,
  ): void | Promise<void> {
    if ('execute' in database) {
      return database.execute<{ name: string }>(
        'PRAGMA table_info(organisations)',
      ).then(({ rows }) => {
        expectColumns(rows.map(({ name }) => name), [
          'id',
          'name',
          'created_at',
          'updated_at',
          'deleted_at',
        ]);
      });
    }
    const columns = tableColumns(database, 'organisations');
    expectColumns(columns, [
      'id',
      'name',
      'created_at',
      'updated_at',
      'deleted_at',
    ]);
  },
} as const;

export function tableColumns(
  database: EntityPersistenceDatabase,
  table: string,
): readonly string[] {
  return (
    database.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name: string;
    }>
  ).map(({ name }) => name);
}

export function expectColumns(
  actual: readonly string[],
  expected: readonly string[],
): void {
  if (
    actual.length !== expected.length ||
    actual.some((column, index) => column !== expected[index])
  ) {
    throw new Error(
      `APP schema drift: expected ${expected.join(', ')}`,
    );
  }
}

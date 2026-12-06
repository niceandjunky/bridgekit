// SPDX-License-Identifier: Apache-2.0
import type {
  EntityMigration,
  EntityPersistenceDatabase,
} from '@niceandjunky/bridgekit-engine';

export const organisationMigration: EntityMigration = {
  version: 1,
  name: 'canonical-organisation',
  dependsOn: [],
  apply(database) {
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
  validate(database) {
    const columns = tableColumns(database, 'organisations');
    expectColumns(columns, [
      'id',
      'name',
      'created_at',
      'updated_at',
      'deleted_at',
    ]);
  },
};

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

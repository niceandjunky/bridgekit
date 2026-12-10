// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
} from '@niceandjunky/bridgekit-engine';

export const organisationMigration = {
  version: 1,
  name: 'canonical-organisation',
  dependsOn: [],
  async apply(
    database: AsyncEntityPersistenceDatabase,
  ): Promise<void> {
    await database.execute(`
      CREATE TABLE organisations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        deleted_at TIMESTAMP
      )
    `);
    await database.execute(`
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('entity-organisation', 'Organisation', '{}');
    `);
  },
  async validate(
    database: AsyncEntityPersistenceDatabase,
  ): Promise<void> {
    const columns = await tableColumns(database, 'organisations');
    expectColumns(columns, [
      'id',
      'name',
      'created_at',
      'updated_at',
      'deleted_at',
    ]);
  },
} as const;

export async function tableColumns(
  database: AsyncEntityPersistenceDatabase,
  table: string,
): Promise<readonly string[]> {
  const { rows } = await database.execute<{ name: string }>(
    `PRAGMA table_info(${table})`,
  );
  return rows.map(({ name }) => name);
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

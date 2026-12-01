// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';

export class SqliteLearningEmployeeSnapshotSource {
  public constructor(private readonly connectionString: string) {}

  public listEmployees(): readonly Record<string, unknown>[] {
    const database = new Database(this.connectionString, { readonly: true });
    try {
      return database.prepare(
        'SELECT * FROM employees',
      ).all() as Array<Record<string, unknown>>;
    } finally {
      database.close();
    }
  }
}

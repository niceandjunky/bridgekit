// SPDX-License-Identifier: Apache-2.0
import type {
  DatabaseAdapterSession,
} from '@niceandjunky/bridgekit-engine';

interface LegacySqliteDatabase {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
  };
}

type HrEmployeeDatabase = LegacySqliteDatabase | DatabaseAdapterSession;

export class DatabaseHrEmployeeSource {
  public constructor(private readonly database: HrEmployeeDatabase) {}

  public listEmployees():
    | readonly Record<string, unknown>[]
    | Promise<readonly Record<string, unknown>[]> {
    if ('execute' in this.database) {
      return this.database.execute('SELECT * FROM employees')
        .then(({ rows }) => rows);
    }
    return this.database.prepare(
      'SELECT * FROM employees',
    ).all() as Array<Record<string, unknown>>;
  }
}

export {
  DatabaseHrEmployeeSource as SqliteHrEmployeeSource,
};

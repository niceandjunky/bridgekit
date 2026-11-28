// SPDX-License-Identifier: Apache-2.0
import type {
  HrEmployeeSource,
} from '../../systems/hr/sync/employee-polling.js';

interface SqliteDatabase {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
  };
}

export class SqliteHrEmployeeSource implements HrEmployeeSource {
  public constructor(private readonly database: SqliteDatabase) {}

  public listEmployees(): readonly Record<string, unknown>[] {
    return this.database.prepare(
      'SELECT * FROM employees',
    ).all() as Array<Record<string, unknown>>;
  }
}

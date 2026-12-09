// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import type { SqliteSystemConnection } from '@niceandjunky/bridgekit-engine';
import {
  DatabaseAdapterError,
  normalizeDatabaseParameter,
  normalizeDatabaseValue,
  type DatabaseHealth,
  type DatabaseResult,
  type DatabaseRow,
  type DatabaseSession,
  type DatabaseTransaction,
} from './database-session.js';

export class SqliteDatabaseAdapter implements DatabaseSession {
  public readonly dialect = 'sqlite' as const;
  #closed = false;
  #tail: Promise<void> = Promise.resolve();

  public constructor(
    connection: SqliteSystemConnection,
  ) {
    try {
      this.database = new Database(connection.connectionString);
    } catch {
      throw new DatabaseAdapterError({
        kind: 'open',
        retryable: false,
        ambiguous: false,
        detail: 'Could not open SQLite database',
      });
    }
  }

  private readonly database: Database.Database;

  public execute<Row extends DatabaseRow = DatabaseRow>(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<DatabaseResult<Row>> {
    return this.enqueue(() => this.executeNow<Row>(sql, parameters));
  }

  public transaction<Result>(
    operation: (transaction: DatabaseTransaction) => Promise<Result>,
  ): Promise<Result> {
    return this.enqueue(async () => {
      try {
        this.database.exec('BEGIN');
      } catch (error) {
        throw classifySqliteError(error);
      }
      let result: Result;
      try {
        result = await operation({
          execute: (sql, parameters = []) =>
            this.executeNow(sql, parameters),
        });
      } catch (error) {
        try {
          this.database.exec('ROLLBACK');
        } catch (rollbackError) {
          throw classifySqliteError(rollbackError);
        }
        throw error;
      }
      try {
        this.database.exec('COMMIT');
        return result;
      } catch (error) {
        throw classifySqliteError(error);
      }
    });
  }

  public async health(): Promise<DatabaseHealth> {
    await this.execute('SELECT 1');
    return {
      dialect: this.dialect,
      healthy: true,
    };
  }

  public async close(): Promise<void> {
    if (this.#closed) {
      await this.#tail;
      return;
    }
    this.#closed = true;
    await this.#tail;
    try {
      this.database.close();
    } catch (error) {
      throw classifySqliteError(error);
    }
  }

  private async executeNow<Row extends DatabaseRow>(
    sql: string,
    parameters: readonly unknown[],
  ): Promise<DatabaseResult<Row>> {
    try {
      const statement = this.database.prepare(sql);
      const normalizedParameters = parameters.map(normalizeDatabaseParameter);
      if (statement.reader) {
        const columns = statement.columns();
        const rows = statement.all(...normalizedParameters).map((row) =>
          normalizeSqliteRow(row as DatabaseRow, columns));
        return {
          rows: rows as Row[],
          affectedRows: 0,
        };
      }
      const result = statement.run(...normalizedParameters);
      return {
        rows: [],
        affectedRows: result.changes,
      };
    } catch (error) {
      throw classifySqliteError(error);
    }
  }

  private enqueue<Result>(operation: () => Result | Promise<Result>):
  Promise<Result> {
    if (this.#closed) {
      return Promise.reject(closedError());
    }
    const result = this.#tail.then(operation);
    this.#tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

function normalizeSqliteRow(
  row: DatabaseRow,
  columns: readonly Database.ColumnDefinition[],
): DatabaseRow {
  const columnTypes = new Map(columns.map((column) => [
    column.name,
    column.type?.toUpperCase() ?? '',
  ]));
  return Object.fromEntries(
    Object.entries(row).map(([name, value]) => [
      name,
      normalizeSqliteColumn(value, columnTypes.get(name) ?? ''),
    ]),
  );
}

function normalizeSqliteColumn(value: unknown, type: string): unknown {
  if (value === null) {
    return null;
  }
  if (/^(?:BOOL|BOOLEAN)$/u.test(type)) {
    return value === 1 || value === true || value === '1';
  }
  if (type.includes('JSON') && typeof value === 'string') {
    return normalizeDatabaseValue(JSON.parse(value));
  }
  if (
    type.includes('DATE')
    || type.includes('TIME')
    || type.includes('TIMESTAMP')
  ) {
    return new Date(String(value)).toISOString();
  }
  return normalizeDatabaseValue(value);
}

function classifySqliteError(error: unknown): DatabaseAdapterError {
  const code = error instanceof Database.SqliteError ? error.code : undefined;
  if (code?.startsWith('SQLITE_CONSTRAINT')) {
    return new DatabaseAdapterError({
      kind: 'constraint',
      retryable: false,
      ambiguous: false,
      detail: 'SQLite constraint failed',
      code,
    });
  }
  if (
    code?.startsWith('SQLITE_BUSY')
    || code?.startsWith('SQLITE_LOCKED')
  ) {
    return new DatabaseAdapterError({
      kind: 'timeout',
      retryable: true,
      ambiguous: false,
      detail: 'SQLite database operation timed out',
      code,
    });
  }
  if (
    code === 'SQLITE_ERROR'
    || code === 'SQLITE_SCHEMA'
  ) {
    return new DatabaseAdapterError({
      kind: 'schema',
      retryable: false,
      ambiguous: false,
      detail: 'SQLite schema or statement is invalid',
      code,
    });
  }
  return new DatabaseAdapterError({
    kind: 'operation',
    retryable: false,
    ambiguous: true,
    detail: 'SQLite database operation failed',
    ...(code ? { code } : {}),
  });
}

function closedError(): DatabaseAdapterError {
  return new DatabaseAdapterError({
    kind: 'operation',
    retryable: false,
    ambiguous: false,
    detail: 'Database session is closed',
  });
}

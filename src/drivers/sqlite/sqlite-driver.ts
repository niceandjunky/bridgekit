// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';

export interface SqliteDriverOptions {
  connectionString: string;
  busyTimeoutMs?: number;
}

export interface SqliteSuccess<T> {
  ok: true;
  value: T;
}

export interface SqliteFailure {
  ok: false;
  kind:
    | 'open'
    | 'busy'
    | 'locked'
    | 'schema'
    | 'constraint'
    | 'unknown';
  retryable: boolean;
  ambiguous: boolean;
  message: string;
}

export type SqliteOutcome<T> = SqliteSuccess<T> | SqliteFailure;

export class SqliteDriver {
  public constructor(private readonly options: SqliteDriverOptions) {}

  public execute<T>(
    operation: (database: Database.Database) => T,
  ): SqliteOutcome<T> {
    let database: Database.Database;
    try {
      database = new Database(this.options.connectionString, {
        fileMustExist: true,
        ...(this.options.busyTimeoutMs !== undefined
          ? { timeout: this.options.busyTimeoutMs }
          : {}),
      });
    } catch (error) {
      return {
        ok: false,
        kind: 'open',
        retryable: true,
        ambiguous: false,
        message: `Could not open SQLite database: ${errorMessage(error)}`,
      };
    }

    try {
      const transaction = database.transaction(operation);
      return { ok: true, value: transaction(database) };
    } catch (error) {
      return classifySqliteFailure(error);
    } finally {
      database.close();
    }
  }
}

export function classifySqliteFailure(error: unknown): SqliteFailure {
  const code = error instanceof Database.SqliteError ? error.code : undefined;
  if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED') {
    const locked = code === 'SQLITE_LOCKED';
    return {
      ok: false,
      kind: locked ? 'locked' : 'busy',
      retryable: true,
      ambiguous: false,
      message: `SQLite database is ${locked ? 'locked' : 'busy'}: ${errorMessage(error)}`,
    };
  }
  if (
    code === 'SQLITE_CONSTRAINT'
    || code?.startsWith('SQLITE_CONSTRAINT_')
  ) {
    return {
      ok: false,
      kind: 'constraint',
      retryable: false,
      ambiguous: false,
      message: `SQLite rejected the operation: ${errorMessage(error)}`,
    };
  }
  if (code === 'SQLITE_ERROR' && isMissingSchemaError(error)) {
    return {
      ok: false,
      kind: 'schema',
      retryable: false,
      ambiguous: false,
      message: `SQLite schema is invalid: ${errorMessage(error)}`,
    };
  }
  return {
    ok: false,
    kind: 'unknown',
    retryable: true,
    ambiguous: true,
    message: `SQLite operation failed ambiguously: ${errorMessage(error)}`,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMissingSchemaError(error: unknown): boolean {
  const message = errorMessage(error).toLowerCase();
  return message.includes('no such table')
    || message.includes('no such column')
    || message.includes('has no column named');
}

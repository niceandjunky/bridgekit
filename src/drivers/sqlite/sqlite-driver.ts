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
    | 'operation';
  code?: string;
  retryable: boolean;
  ambiguous: boolean;
  detail: string;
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
      const detail = errorMessage(error);
      return {
        ok: false,
        kind: 'open',
        retryable: true,
        ambiguous: false,
        detail,
        message: `Could not open SQLite database: ${detail}`,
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
  const detail = errorMessage(error);
  if (code?.startsWith('SQLITE_BUSY') || code?.startsWith('SQLITE_LOCKED')) {
    const locked = code.startsWith('SQLITE_LOCKED');
    return {
      ok: false,
      kind: locked ? 'locked' : 'busy',
      retryable: true,
      ambiguous: false,
      detail,
      message: `SQLite database is ${locked ? 'locked' : 'busy'}: ${detail}`,
    };
  }
  return {
    ok: false,
    kind: 'operation',
    ...(code ? { code } : {}),
    retryable: true,
    ambiguous: true,
    detail,
    message: `SQLite operation failed ambiguously: ${detail}`,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

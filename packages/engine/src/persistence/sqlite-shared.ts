// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';
import type {
  PersistenceStatement,
} from './app-persistence-contract.js';

export type SqliteDatabase = Database.Database;
export type SqliteStatement<
  BindParameters extends unknown[] | object = unknown[],
  Row = unknown,
> = Database.Statement<BindParameters, Row>;

export type SqliteRow = Record<string, unknown>;
export type SqliteNormalizer<Row extends SqliteRow, Value> = (
  row: Row,
) => Value;

export interface SqlitePersistenceStorage {
  prepare(sql: string): PersistenceStatement;
  exec(sql: string): unknown;
}

export type SqliteOperation<Result> = () => Result;
export type SqliteMaybePromise<Value> = Value | Promise<Value>;
export type SqliteAsyncOperation<Result> = SqliteOperation<
  SqliteMaybePromise<Result>
>;

export function hasSqlitePersistenceOperations(value: object): boolean {
  return (
    'prepare' in value &&
    typeof value.prepare === 'function' &&
    'exec' in value &&
    typeof value.exec === 'function'
  );
}

export function sqliteSyncStorageResult<Result>(
  value: SqliteMaybePromise<Result>,
): Result {
  if (value instanceof Promise) {
    throw new Error('Synchronous schedule storage returned a Promise');
  }
  return value;
}

// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export type SqliteDatabase = Database.Database;
export type SqliteStatement<
  BindParameters extends unknown[] | object = unknown[],
  Row = unknown,
> = Database.Statement<BindParameters, Row>;

export type SqliteRow = Record<string, unknown>;
export type SqliteNormalizer<Row extends SqliteRow, Value> = (
  row: Row,
) => Value;

export type SqliteOperation<Result> = () => Result;
export type SqliteMaybePromise<Value> = Value | Promise<Value>;
export type SqliteAsyncOperation<Result> = SqliteOperation<
  SqliteMaybePromise<Result>
>;

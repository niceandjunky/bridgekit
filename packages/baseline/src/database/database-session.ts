// SPDX-License-Identifier: Apache-2.0
import type { DatabaseConnectionType } from '@niceandjunky/bridgekit-engine';

export type DatabaseRow = Record<string, unknown>;

export interface DatabaseResult<Row extends DatabaseRow = DatabaseRow> {
  rows: Row[];
  affectedRows: number;
}

export interface DatabaseTransaction {
  execute<Row extends DatabaseRow = DatabaseRow>(
    sql: string,
    parameters?: readonly unknown[],
  ): Promise<DatabaseResult<Row>>;
}

export interface DatabaseHealth {
  dialect: DatabaseConnectionType;
  healthy: true;
}

export interface DatabaseSession extends DatabaseTransaction {
  readonly dialect: DatabaseConnectionType;
  transaction<Result>(
    operation: (transaction: DatabaseTransaction) => Promise<Result>,
  ): Promise<Result>;
  readonlyTransaction?<Result>(
    operation: (transaction: DatabaseTransaction) => Promise<Result>,
  ): Promise<Result>;
  health(): Promise<DatabaseHealth>;
  close(): Promise<void>;
}

export type DatabaseFailureKind =
  | 'open'
  | 'authentication'
  | 'tls'
  | 'timeout'
  | 'connection_lost'
  | 'deadlock'
  | 'constraint'
  | 'schema'
  | 'operation';

export interface DatabaseFailureOptions {
  kind: DatabaseFailureKind;
  retryable: boolean;
  ambiguous: boolean;
  detail: string;
  code?: string;
}

export class DatabaseAdapterError extends Error {
  public readonly kind: DatabaseFailureKind;
  public readonly retryable: boolean;
  public readonly ambiguous: boolean;
  public readonly detail: string;
  public readonly code?: string;

  public constructor(options: DatabaseFailureOptions) {
    super(options.detail);
    this.name = 'DatabaseAdapterError';
    this.kind = options.kind;
    this.retryable = options.retryable;
    this.ambiguous = options.ambiguous;
    this.detail = options.detail;
    if (options.code !== undefined) {
      this.code = options.code;
    }
  }
}

export function databaseErrorCode(error: unknown): string | undefined {
  if (
    error !== null
    && typeof error === 'object'
    && 'code' in error
    && typeof error.code === 'string'
  ) {
    return error.code;
  }
  return undefined;
}

export function databaseFailure(
  kind: DatabaseFailureKind,
  retryable: boolean,
  ambiguous: boolean,
  detail: string,
  code: string | undefined,
): DatabaseAdapterError {
  return new DatabaseAdapterError({
    kind,
    retryable,
    ambiguous,
    detail,
    ...(code ? { code } : {}),
  });
}

export function closedDatabaseError(): DatabaseAdapterError {
  return databaseFailure(
    'operation',
    false,
    false,
    'Database session is closed',
    undefined,
  );
}

export function isDatabaseMutation(sql: string): boolean {
  const words = topLevelSqlWords(sql);
  const first = words[0];
  if (first === undefined) {
    return false;
  }
  if (databaseMutationWords.has(first)) {
    return true;
  }
  if (first === 'WITH') {
    return sqlWords(sql, true).slice(1).some((word) =>
      databaseDataMutationWords.has(word));
  }
  if (first !== 'EXPLAIN') {
    return false;
  }
  const allWords = sqlWords(sql, true);
  return allWords.slice(1).some((word) =>
    databaseMutationWords.has(word))
    && allWords.some((word, index) =>
      word === 'ANALYZE'
      && !explainFalseValues.has(allWords[index + 1] ?? ''));
}

const databaseMutationWords = new Set([
  'ALTER',
  'CALL',
  'COMMIT',
  'CREATE',
  'DELETE',
  'DROP',
  'INSERT',
  'MERGE',
  'REPLACE',
  'TRUNCATE',
  'UPDATE',
]);

const databaseDataMutationWords = new Set([
  'DELETE',
  'INSERT',
  'MERGE',
  'REPLACE',
  'UPDATE',
]);

const explainFalseValues = new Set([
  '0',
  'FALSE',
  'NO',
  'OFF',
]);

function topLevelSqlWords(sql: string): string[] {
  return sqlWords(sql, false);
}

function sqlWords(sql: string, includeNested: boolean): string[] {
  const words: string[] = [];
  let depth = 0;
  let index = 0;
  while (index < sql.length) {
    const character = sql[index];
    const next = sql[index + 1];
    if (character === '-' && next === '-') {
      index = skipLine(sql, index + 2);
    } else if (character === '#') {
      index = skipLine(sql, index + 1);
    } else if (character === '/' && next === '*') {
      index = skipBlockComment(sql, index + 2);
    } else if (
      character === "'"
      || character === '"'
      || character === '`'
    ) {
      index = skipQuoted(sql, index + 1, character);
    } else if (character === '(') {
      depth += 1;
      index += 1;
    } else if (character === ')') {
      depth = Math.max(0, depth - 1);
      index += 1;
    } else if ((includeNested || depth === 0) && isWordStart(character)) {
      const start = index;
      index += 1;
      while (index < sql.length && isWordPart(sql[index])) {
        index += 1;
      }
      words.push(sql.slice(start, index).toUpperCase());
    } else {
      index += 1;
    }
  }
  return words;
}

function skipLine(sql: string, index: number): number {
  const end = sql.indexOf('\n', index);
  return end === -1 ? sql.length : end + 1;
}

function skipBlockComment(sql: string, index: number): number {
  const end = sql.indexOf('*/', index);
  return end === -1 ? sql.length : end + 2;
}

function skipQuoted(sql: string, index: number, quote: string): number {
  while (index < sql.length) {
    if (sql[index] === quote) {
      if (sql[index + 1] === quote) {
        index += 2;
        continue;
      }
      return index + 1;
    }
    if (sql[index] === '\\') {
      index += 2;
    } else {
      index += 1;
    }
  }
  return sql.length;
}

function isWordStart(character: string | undefined): boolean {
  return character !== undefined && /[0-9A-Z_a-z]/u.test(character);
}

function isWordPart(character: string | undefined): boolean {
  return character !== undefined && /[0-9A-Z_a-z$]/u.test(character);
}

export function normalizeDatabaseValue(value: unknown): unknown {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value).toString('utf8');
  }
  if (typeof value === 'bigint') {
    const asNumber = Number(value);
    return Number.isSafeInteger(asNumber) ? asNumber : value.toString();
  }
  if (Array.isArray(value)) {
    return value.map(normalizeDatabaseValue);
  }
  if (isPlainRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [
        key,
        normalizeDatabaseValue(nested),
      ]),
    );
  }
  return value;
}

export function normalizeDatabaseParameter(
  value: unknown,
  booleanRepresentation: 'number' | 'native' = 'number',
): unknown {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'boolean') {
    return booleanRepresentation === 'native' ? value : (value ? 1 : 0);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value === undefined) {
    return null;
  }
  if (Array.isArray(value) || isPlainRecord(value)) {
    return JSON.stringify(value);
  }
  return value;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null
    && typeof value === 'object'
    && Object.getPrototypeOf(value) === Object.prototype;
}

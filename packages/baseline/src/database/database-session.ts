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
  const statement = sql
    .replace(/\/\*[\s\S]*?\*\//gu, ' ')
    .replace(/--[^\r\n]*(?:\r?\n|$)/gu, ' ')
    .replace(/#[^\r\n]*(?:\r?\n|$)/gu, ' ')
    .trim();
  if (
    /^(?:INSERT|UPDATE|DELETE|REPLACE|MERGE|CALL|CREATE|ALTER|DROP|TRUNCATE|COMMIT)\b/iu
      .test(statement)
  ) {
    return true;
  }
  return /^(?:WITH|EXPLAIN)\b/iu.test(statement)
    && /\b(?:INSERT|UPDATE|DELETE|REPLACE|MERGE)\b/iu.test(statement);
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

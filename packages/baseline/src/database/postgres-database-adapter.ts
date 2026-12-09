// SPDX-License-Identifier: Apache-2.0
import {
  Pool,
  type PoolClient,
  type QueryResultRow,
} from 'pg';
import type { PostgresSystemConnection } from '@niceandjunky/bridgekit-engine';
import {
  loadDatabaseTls,
  parseRemoteConnection,
} from './database-connection.js';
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

export class PostgresDatabaseAdapter implements DatabaseSession {
  public readonly dialect = 'postgres' as const;
  #closed = false;
  #closePromise: Promise<void> | undefined;

  public static async create(
    connection: PostgresSystemConnection,
  ): Promise<PostgresDatabaseAdapter> {
    const remote = parseRemoteConnection(connection);
    const tls = await loadDatabaseTls(connection.tls);
    return new PostgresDatabaseAdapter(new Pool({
      host: remote.host,
      ...(remote.port !== undefined ? { port: remote.port } : {}),
      user: remote.user,
      password: remote.password,
      database: remote.database,
      max: connection.pool.maxConnections,
      connectionTimeoutMillis: connection.pool.acquisitionTimeoutMs,
      idleTimeoutMillis: connection.pool.idleTimeoutMs,
      allowExitOnIdle: true,
      ...(tls ? { ssl: tls } : {}),
    }));
  }

  private constructor(private readonly pool: Pool) {}

  public async execute<Row extends DatabaseRow = DatabaseRow>(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<DatabaseResult<Row>> {
    this.assertOpen();
    return executePostgres<Row>(
      this.pool,
      sql,
      parameters,
    );
  }

  public async transaction<Result>(
    operation: (transaction: DatabaseTransaction) => Promise<Result>,
  ): Promise<Result> {
    this.assertOpen();
    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch (error) {
      throw classifyPostgresError(error, '');
    }
    try {
      await executePostgres(client, 'BEGIN', []);
      let result: Result;
      try {
        result = await operation({
          execute: (sql, parameters = []) =>
            executePostgres(client, sql, parameters),
        });
      } catch (error) {
        await executePostgres(client, 'ROLLBACK', []);
        throw error;
      }
      await executePostgres(client, 'COMMIT', []);
      return result;
    } finally {
      client.release();
    }
  }

  public async health(): Promise<DatabaseHealth> {
    await this.execute('SELECT 1 AS healthy');
    return {
      dialect: this.dialect,
      healthy: true,
    };
  }

  public close(): Promise<void> {
    if (this.#closePromise) {
      return this.#closePromise;
    }
    this.#closed = true;
    this.#closePromise = this.pool.end().catch((error: unknown) => {
      throw classifyPostgresError(error, '');
    });
    return this.#closePromise;
  }

  private assertOpen(): void {
    if (this.#closed) {
      throw closedError();
    }
  }
}

type PostgresQueryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

async function executePostgres<Row extends DatabaseRow>(
  queryable: PostgresQueryable,
  sql: string,
  parameters: readonly unknown[],
): Promise<DatabaseResult<Row>> {
  try {
    const result = await queryable.query(
      sql,
      parameters.map((value) =>
        normalizeDatabaseParameter(value, 'native')),
    );
    return {
      rows: result.rows.map((row) =>
        normalizePostgresRow(row as QueryResultRow)) as Row[],
      affectedRows: isMutation(sql) ? result.rowCount ?? 0 : 0,
    };
  } catch (error) {
    throw classifyPostgresError(error, sql);
  }
}

function normalizePostgresRow(row: QueryResultRow): DatabaseRow {
  return Object.fromEntries(
    Object.entries(row).map(([name, value]) => [
      name,
      normalizeDatabaseValue(value),
    ]),
  );
}

function classifyPostgresError(
  error: unknown,
  sql: string,
): DatabaseAdapterError {
  const code = errorCode(error);
  if (code === '28P01' || code === '28000') {
    return databaseError('authentication', false, false,
      'Database authentication failed', code);
  }
  if (
    code?.startsWith('CERT_')
    || code === 'ERR_TLS_CERT_ALTNAME_INVALID'
    || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
    || code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'
    || code === 'SELF_SIGNED_CERT_IN_CHAIN'
    || code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
  ) {
    return databaseError('tls', false, false,
      'Database TLS negotiation failed', code);
  }
  if (code === '40P01') {
    return databaseError(
      'deadlock',
      true,
      false,
      'Database transaction deadlocked',
      code,
    );
  }
  if (code?.startsWith('23')) {
    return databaseError('constraint', false, false,
      'Database constraint failed', code);
  }
  if (code?.startsWith('42')) {
    return databaseError('schema', false, false,
      'Database schema or statement is invalid', code);
  }
  if (
    code === '57014'
    || code === 'ETIMEDOUT'
    || code === 'ESOCKETTIMEDOUT'
  ) {
    return databaseError(
      'timeout',
      true,
      isMutation(sql),
      'Database operation timed out',
      code,
    );
  }
  if (
    code?.startsWith('08')
    || code === '57P01'
    || code === 'ECONNRESET'
    || code === 'EPIPE'
  ) {
    return databaseError(
      'connection_lost',
      true,
      isMutation(sql),
      'Database connection was lost',
      code,
    );
  }
  if (
    code === 'ECONNREFUSED'
    || code === 'ENOTFOUND'
    || code === 'EAI_AGAIN'
  ) {
    return databaseError('open', true, false,
      'Could not open database connection', code);
  }
  return databaseError(
    'operation',
    false,
    isMutation(sql),
    'Database operation failed',
    code,
  );
}

function errorCode(error: unknown): string | undefined {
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

function databaseError(
  kind: DatabaseAdapterError['kind'],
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

function isMutation(sql: string): boolean {
  return /^(?:INSERT|UPDATE|DELETE|REPLACE|MERGE|CALL|CREATE|ALTER|DROP|TRUNCATE|COMMIT)\b/iu
    .test(sql.trim());
}

function closedError(): DatabaseAdapterError {
  return new DatabaseAdapterError({
    kind: 'operation',
    retryable: false,
    ambiguous: false,
    detail: 'Database session is closed',
  });
}

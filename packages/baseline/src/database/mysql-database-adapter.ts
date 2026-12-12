// SPDX-License-Identifier: Apache-2.0
import {
  createPool,
  type FieldPacket,
  type Pool,
  type PoolConnection,
  type ResultSetHeader,
  type RowDataPacket,
} from 'mysql2/promise';
import type {
  MariaDbSystemConnection,
  MysqlSystemConnection,
} from '@niceandjunky/bridgekit-engine';
import {
  loadDatabaseTls,
  parseRemoteConnection,
} from './database-connection.js';
import {
  closedDatabaseError,
  databaseErrorCode,
  databaseFailure,
  DatabaseAdapterError,
  isDatabaseMutation,
  normalizeDatabaseParameter,
  normalizeDatabaseValue,
  type DatabaseHealth,
  type DatabaseResult,
  type DatabaseRow,
  type DatabaseSession,
  type DatabaseTransaction,
} from './database-session.js';

type MysqlConnection = MysqlSystemConnection | MariaDbSystemConnection;

export class MysqlDatabaseAdapter implements DatabaseSession {
  public readonly dialect: 'mysql' | 'mariadb';
  #closed = false;
  #closePromise: Promise<void> | undefined;
  #utcConnections = new WeakSet<object>();

  public static async create(
    connection: MysqlConnection,
  ): Promise<MysqlDatabaseAdapter> {
    const remote = parseRemoteConnection(connection);
    const tls = await loadDatabaseTls(connection.tls);
    const pool = createPool({
      host: remote.host,
      ...(remote.port !== undefined ? { port: remote.port } : {}),
      user: remote.user,
      password: remote.password,
      database: remote.database,
      connectionLimit: connection.pool.maxConnections,
      maxIdle: connection.pool.maxConnections,
      idleTimeout: connection.pool.idleTimeoutMs,
      connectTimeout: connection.pool.acquisitionTimeoutMs,
      waitForConnections: true,
      timezone: 'Z',
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      allowPublicKeyRetrieval: true,
      ...(tls ? { ssl: tls } : {}),
    });
    return new MysqlDatabaseAdapter(connection, pool);
  }

  private constructor(
    connection: MysqlConnection,
    private readonly pool: Pool,
  ) {
    this.dialect = connection.type;
    this.acquisitionTimeoutMs = connection.pool.acquisitionTimeoutMs;
  }

  private readonly acquisitionTimeoutMs: number;

  public async execute<Row extends DatabaseRow = DatabaseRow>(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<DatabaseResult<Row>> {
    return this.withConnection((connection) =>
      executeMysql<Row>(connection, sql, parameters));
  }

  public async transaction<Result>(
    operation: (transaction: DatabaseTransaction) => Promise<Result>,
  ): Promise<Result> {
    return this.runTransaction(operation, false);
  }

  public async readonlyTransaction<Result>(
    operation: (transaction: DatabaseTransaction) => Promise<Result>,
  ): Promise<Result> {
    return this.runTransaction(operation, true);
  }

  private async runTransaction<Result>(
    operation: (transaction: DatabaseTransaction) => Promise<Result>,
    readonly: boolean,
  ): Promise<Result> {
    return this.withConnection(async (connection) => {
      try {
        if (readonly) {
          await connection.execute('SET TRANSACTION READ ONLY');
        }
        await connection.beginTransaction();
      } catch (error) {
        throw classifyMysqlError(error, 'BEGIN');
      }
      let result: Result;
      try {
        result = await operation({
          execute: (sql, parameters = []) =>
            executeMysql(connection, sql, parameters),
        });
      } catch (error) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          throw classifyMysqlError(rollbackError, 'ROLLBACK');
        }
        throw error;
      }
      try {
        await connection.commit();
        return result;
      } catch (error) {
        throw classifyMysqlError(error, 'COMMIT');
      }
    });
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
      throw classifyMysqlError(error, '');
    });
    return this.#closePromise;
  }

  private async withConnection<Result>(
    operation: (connection: PoolConnection) => Promise<Result>,
  ): Promise<Result> {
    if (this.#closed) {
      throw closedDatabaseError();
    }
    const connection = await this.acquireConnection();
    try {
      await this.ensureUtcConnection(connection);
      return await operation(connection);
    } finally {
      connection.release();
    }
  }

  private async ensureUtcConnection(
    connection: PoolConnection,
  ): Promise<void> {
    if (this.#utcConnections.has(connection)) return;
    try {
      await connection.execute("SET SESSION time_zone = '+00:00'");
    } catch (error) {
      throw classifyMysqlError(error, 'SET SESSION time_zone');
    }
    this.#utcConnections.add(connection);
  }

  private async acquireConnection(): Promise<PoolConnection> {
    const connection = this.pool.getConnection();
    let timeout: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        connection,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            reject(new DatabaseAdapterError({
              kind: 'timeout',
              retryable: true,
              ambiguous: false,
              detail: 'Timed out acquiring database connection',
            }));
          }, this.acquisitionTimeoutMs);
        }),
      ]);
    } catch (error) {
      void connection.then((late) => late.release(), () => undefined);
      throw error instanceof DatabaseAdapterError
        ? error
        : classifyMysqlError(error, '');
    } finally {
      if (timeout !== undefined) {
        clearTimeout(timeout);
      }
    }
  }
}

async function executeMysql<Row extends DatabaseRow>(
  connection: PoolConnection,
  sql: string,
  parameters: readonly unknown[],
): Promise<DatabaseResult<Row>> {
  let result: unknown;
  let fields: readonly FieldPacket[] = [];
  try {
    [result, fields] = await connection.execute(
      sql, parameters.map(normalizeMysqlParameter),
    );
  } catch (error) {
    if (
      parameters.length !== 0
      || databaseErrorCode(error) !== 'ER_UNSUPPORTED_PS'
    ) {
      throw classifyMysqlError(error, sql);
    }
    try {
      [result, fields] = await connection.query(sql);
    } catch (queryError) {
      throw classifyMysqlError(queryError, sql);
    }
  }
  if (Array.isArray(result)) {
    return {
      rows: (result as RowDataPacket[]).map((row) =>
        normalizeMysqlRow(row as DatabaseRow, fields)) as Row[],
      affectedRows: 0,
    };
  }
  return {
    rows: [],
    affectedRows: (result as ResultSetHeader).affectedRows,
  };
}

function normalizeMysqlParameter(value: unknown): unknown {
  if (value instanceof Date) {
    return value.toISOString().replace('T', ' ').replace('Z', '');
  }
  return normalizeDatabaseParameter(value);
}

function normalizeMysqlRow(
  row: DatabaseRow,
  fields: readonly FieldPacket[],
): DatabaseRow {
  const fieldByName = new Map(fields.map((field) => [field.name, field]));
  return Object.fromEntries(
    Object.entries(row).map(([name, value]) => [
      name,
      normalizeMysqlColumn(value, fieldByName.get(name)),
    ]),
  );
}

function normalizeMysqlColumn(
  value: unknown,
  field: FieldPacket | undefined,
): unknown {
  if (value === null) {
    return null;
  }
  const type = (
    field?.typeName
    ?? field?.extendedFormat
    ?? ''
  ).toUpperCase();
  if (
    ((type === 'TINY' || field?.type === 1 || field?.columnType === 1)
      && field?.columnLength === 1)
    || type === 'BIT'
    || field?.type === 16
    || field?.columnType === 16
    || type === 'BOOL'
    || type === 'BOOLEAN'
  ) {
    return value === 1
      || value === true
      || value === '1'
      || (value instanceof Uint8Array && value[0] === 1);
  }
  if (
    (type === 'JSON' || field?.type === 245 || field?.columnType === 245)
    && typeof value === 'string'
  ) {
    return normalizeDatabaseValue(JSON.parse(value));
  }
  if (
    type === 'DATETIME'
    || type === 'TIMESTAMP'
    || field?.type === 12
    || field?.columnType === 12
    || field?.type === 7
    || field?.columnType === 7
  ) {
    const text = String(value);
    return new Date(
      /(?:Z|[+-]\d{2}:\d{2})$/u.test(text)
        ? text
        : `${text.replace(' ', 'T')}Z`,
    ).toISOString();
  }
  return normalizeDatabaseValue(value);
}

function classifyMysqlError(
  error: unknown,
  sql: string,
): DatabaseAdapterError {
  const code = databaseErrorCode(error);
  if (
    code === 'ER_ACCESS_DENIED_ERROR'
    || code === 'ER_ACCESS_DENIED_NO_PASSWORD_ERROR'
  ) {
    return databaseFailure('authentication', false, false,
      'Database authentication failed', code);
  }
  if (
    code?.startsWith('ERR_TLS_')
    || code?.startsWith('CERT_')
    || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
    || code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'
    || code === 'SELF_SIGNED_CERT_IN_CHAIN'
    || code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
  ) {
    return databaseFailure('tls', false, false,
      'Database TLS negotiation failed', code);
  }
  if (
    code === 'ER_LOCK_DEADLOCK'
  ) {
    return databaseFailure(
      'deadlock',
      true,
      false,
      'Database transaction conflicted with another operation',
      code,
    );
  }
  if (
    code?.startsWith('ER_DUP_ENTRY')
    || code?.startsWith('ER_ROW_IS_REFERENCED')
    || code?.startsWith('ER_NO_REFERENCED_ROW')
    || code === 'ER_BAD_NULL_ERROR'
    || code === 'ER_DATA_TOO_LONG'
    || code === 'ER_NO_DEFAULT_FOR_FIELD'
    || code === 'ER_WARN_DATA_OUT_OF_RANGE'
    || code === 'ER_CHECK_CONSTRAINT_VIOLATED'
    || code === 'ER_CONSTRAINT_FAILED'
  ) {
    return databaseFailure('constraint', false, false,
      'Database constraint failed', code);
  }
  if (
    code === 'ER_NO_SUCH_TABLE'
    || code === 'ER_BAD_FIELD_ERROR'
    || code === 'ER_PARSE_ERROR'
  ) {
    return databaseFailure('schema', false, false,
      'Database schema or statement is invalid', code);
  }
  if (
    code === 'ETIMEDOUT'
    || code === 'ESOCKETTIMEDOUT'
    || code === 'PROTOCOL_SEQUENCE_TIMEOUT'
    || code === 'ER_LOCK_WAIT_TIMEOUT'
  ) {
    return databaseFailure(
      'timeout',
      true,
      isDatabaseMutation(sql),
      'Database operation timed out',
      code,
    );
  }
  if (
    code === 'PROTOCOL_CONNECTION_LOST'
    || code === 'ECONNRESET'
    || code === 'EPIPE'
  ) {
    return databaseFailure(
      'connection_lost',
      true,
      isDatabaseMutation(sql),
      'Database connection was lost',
      code,
    );
  }
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return databaseFailure('open', true, false,
      'Could not open database connection', code);
  }
  return databaseFailure(
    'operation',
    false,
    isDatabaseMutation(sql),
    'Database operation failed',
    code,
  );
}

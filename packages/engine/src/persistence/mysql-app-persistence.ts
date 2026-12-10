// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceContribution,
  AsyncEntityPersistenceDatabase,
} from '../contracts/entity-persistence.js';
import {
  emptyAsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import type {
  AsyncAppPersistenceSession,
  SyncPersistenceContributionsProvider,
} from './database.js';
import {
  PostgresAppPersistence,
  type RemoteAppPersistenceDialect,
  type RemoteAppPersistenceOptions,
} from './postgres-app-persistence.js';
import {
  migrateMysqlAppSchemaInTransaction,
} from './migrations/mysql-schema.js';
import {
  selectRemoteAppPersistenceExecution,
} from './remote-app-persistence-execution.js';

const MYSQL_MIGRATION_LOCK = 'bridgekit:app-schema:70102:24024';

export async function openMysqlAppPersistence(
  session: AsyncAppPersistenceSession,
  entityPersistence: AsyncEntityPersistenceContribution =
    emptyAsyncEntityPersistenceContribution,
  registry?: unknown,
  syncContributions: SyncPersistenceContributionsProvider = {},
): Promise<PostgresAppPersistence> {
  if (session.dialect !== 'mysql' && session.dialect !== 'mariadb') {
    throw new Error(
      `APP Database session dialect ${session.dialect} does not match ` +
        'a MySQL-family persistence driver',
    );
  }
  const persistence = new PostgresAppPersistence(
    session,
    entityPersistence,
    syncContributions,
    mysqlPersistenceOptions(session.dialect),
  );
  try {
    await persistence.initialize(entityPersistence, registry);
    return persistence;
  } catch (error) {
    await persistence.close();
    throw error;
  }
}

export function openReadOnlyMysqlAppPersistence(
  session: AsyncAppPersistenceSession,
  entityPersistence: AsyncEntityPersistenceContribution =
    emptyAsyncEntityPersistenceContribution,
  syncContributions: SyncPersistenceContributionsProvider = {},
): PostgresAppPersistence {
  if (session.dialect !== 'mysql' && session.dialect !== 'mariadb') {
    throw new Error(
      `APP Database session dialect ${session.dialect} does not match ` +
        'a MySQL-family persistence driver',
    );
  }
  return new PostgresAppPersistence(
    new ReadOnlyMysqlSession(session),
    entityPersistence,
    syncContributions,
    mysqlPersistenceOptions(session.dialect),
  );
}

function mysqlPersistenceOptions(
  dialect: Exclude<RemoteAppPersistenceDialect, 'postgres'>,
): RemoteAppPersistenceOptions {
  return {
    dialect,
    execution: selectRemoteAppPersistenceExecution(dialect),
    translateSql: mysqlSql,
    migrateEngine: migrateMysqlAppSchemaInTransaction,
    normalizeParameters: normalizeMysqlParameters,
    acquireMigrationLock: async (database) => {
      const acquired = (await database.execute<{ acquired: number | string }>(
        'SELECT GET_LOCK(SHA2(CONCAT(DATABASE(), ?), 256), 30) AS acquired',
        [MYSQL_MIGRATION_LOCK],
      )).rows[0]?.acquired;
      if (Number(acquired) !== 1) {
        throw new Error(
          'Unable to acquire the MySQL APP Database migration lock',
        );
      }
    },
    releaseMigrationLock: async (database) => {
      await database.execute(
        'SELECT RELEASE_LOCK(SHA2(CONCAT(DATABASE(), ?), 256))',
        [MYSQL_MIGRATION_LOCK],
      );
    },
  };
}

export function mysqlSql(sql: string): string {
  const tableInfo = sql.trim().match(
    /^PRAGMA table_info\((['"]?)([A-Za-z_][A-Za-z0-9_]*)\1\)$/iu,
  );
  if (tableInfo?.[2] !== undefined) {
    return `
      SELECT
        column_name AS name,
        data_type AS type,
        CASE WHEN is_nullable = 'NO' THEN 1 ELSE 0 END AS notnull,
        CASE WHEN column_key = 'PRI' THEN 1 ELSE 0 END AS pk,
        column_default AS dflt_value
      FROM information_schema.columns
      WHERE table_schema = DATABASE()
        AND table_name = '${tableInfo[2]}'
      ORDER BY ordinal_position
    `;
  }
  const foreignKeys = sql.trim().match(
    /^PRAGMA foreign_key_list\((['"]?)([A-Za-z_][A-Za-z0-9_]*)\1\)$/iu,
  );
  if (foreignKeys?.[2] !== undefined) {
    return `
      SELECT
        column_name AS \`from\`,
        referenced_table_name AS \`table\`,
        referenced_column_name AS \`to\`
      FROM information_schema.key_column_usage
      WHERE table_schema = DATABASE()
        AND table_name = '${foreignKeys[2]}'
        AND referenced_table_name IS NOT NULL
    `;
  }

  const noopMappingIndex =
    /\bCREATE\s+UNIQUE\s+INDEX\s+(?:IF NOT EXISTS\s+)?/iu.test(sql) &&
    /\bidx_mappings_one_mapped_(?:external_record|per_canonical)\b/iu
      .test(sql);
  if (noopMappingIndex) {
    return 'SELECT 1 AS sqlite_partial_index_compatibility';
  }

  let translated = sql
    .replace(
      /^(\s*)CREATE TABLE IF NOT EXISTS mappings \(/imu,
      '$1CREATE TABLE IF NOT EXISTS mappings (',
    )
    .replace(
      /ON CONFLICT\s*\(([^)]+)\)\s*DO NOTHING/giu,
      (_match, conflict: string) => {
        const column = conflict.split(',')[0]?.trim() ?? 'id';
        return `ON DUPLICATE KEY UPDATE ${column} = ${column}`;
      },
    )
    .replace(
      /ON CONFLICT\s*\([^)]+\)\s*DO UPDATE SET/giu,
      'ON DUPLICATE KEY UPDATE',
    )
    .replace(/\bexcluded\.([A-Za-z_][A-Za-z0-9_]*)/giu, 'VALUES($1)')
    .replace(/\s+RETURNING\s+id\b/giu, '')
    .replace(
      /CURRENT_TIMESTAMP\s*-\s*\(\s*\?::double precision\s*\*\s*interval '1 day'\s*\)/giu,
      'DATE_SUB(CURRENT_TIMESTAMP, INTERVAL ? DAY)',
    )
    .replace(
      /FROM jsonb_array_elements_text\(\s*COALESCE\(\s*actions\.dependency_action_indexes,\s*'\[\]'\s*\)::jsonb\s*\)\s*AS dependency\(value\)/giu,
      `FROM JSON_TABLE(
        COALESCE(actions.dependency_action_indexes, '[]'),
        '$[*]' COLUMNS (value INTEGER PATH '$')
      ) AS dependency`,
    )
    .replace(/\b([A-Za-z_][A-Za-z0-9_.]*)::text\b/giu, 'CAST($1 AS CHAR)')
    .replace(
      /\?::(?:timestamptz|timestamp|double precision|integer|bigint)\b/giu,
      '?',
    )
    .replace(/::integer\b/giu, '')
    .replace(/\bINSERT OR IGNORE INTO\b/giu, 'INSERT IGNORE INTO')
    .replace(
      /\bCREATE\s+(UNIQUE\s+)?INDEX\s+IF NOT EXISTS\b/giu,
      'CREATE $1INDEX',
    )
    .replace(
      /(\bCREATE\s+(?:UNIQUE\s+)?INDEX\b[\s\S]*?\([^)]*\))\s+WHERE\s+deleted_at IS NULL\b/giu,
      '$1',
    )
    .replace(/'system-'\s*\|\|\s*\?/giu, "CONCAT('system-', ?)")
    .replaceAll("table_schema = 'public'", 'table_schema = DATABASE()')
    .replace(
      /INTEGER PRIMARY KEY AUTOINCREMENT/giu,
      'BIGINT AUTO_INCREMENT PRIMARY KEY',
    )
    .replace(
      /TEXT PRIMARY KEY/giu,
      'VARCHAR(128) BINARY PRIMARY KEY',
    )
    .replace(
      /\b([A-Za-z_][A-Za-z0-9_]*_id)\s+TEXT\b/giu,
      '$1 VARCHAR(128) BINARY',
    )
    .replace(
      /\bTEXT\b/giu,
      'VARCHAR(191) BINARY',
    )
    .replace(
      /\bTIMESTAMP\b/giu,
      'DATETIME(6)',
    )
    .replace(
      /\bDEFAULT CURRENT_TIMESTAMP(?!\s*\()/giu,
      'DEFAULT CURRENT_TIMESTAMP(6)',
    );

  if (
    /^\s*CREATE TABLE (?:IF NOT EXISTS )?mappings\s*\(/iu.test(translated) &&
    !translated.includes('mapping_history_key')
  ) {
    translated = translated.replace(
      /(\n\s*)(CHECK\s*\(\s*state\s+IN\s*\()/iu,
      `${mappingGeneratedColumns()}$1$2`,
    );
  }
  return translated;
}

function mappingGeneratedColumns(): string {
  return `
      mapping_history_key CHAR(64) AS (
        SHA2(
          CONCAT(
            entity_id, CHAR(31), system_id, CHAR(31),
            internal_id, CHAR(31), external_id
          ),
          256
        )
      ) STORED,
      active_external_key CHAR(64) AS (
        CASE WHEN state = 'MAPPED' THEN SHA2(
          CONCAT(
            entity_id, CHAR(31), system_id, CHAR(31), external_id
          ),
          256
        ) ELSE NULL END
      ) STORED,
      active_internal_key CHAR(64) AS (
        CASE WHEN state = 'MAPPED' THEN SHA2(
          CONCAT(
            entity_id, CHAR(31), system_id, CHAR(31), internal_id
          ),
          256
        ) ELSE NULL END
      ) STORED,
      UNIQUE KEY uq_mappings_history (mapping_history_key),
      UNIQUE KEY idx_mappings_one_mapped_external_record (
        active_external_key
      ),
      UNIQUE KEY idx_mappings_one_mapped_per_canonical (
        active_internal_key
      ),
`;
}

function normalizeMysqlParameters(
  parameters: readonly unknown[],
): readonly unknown[] {
  return parameters.map((value) => {
    if (
      typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u.test(value)
    ) {
      return `${value.slice(0, 19).replace('T', ' ')}.${
        value.slice(20, -1).padEnd(6, '0')
      }`.replace(' .', ' .000000');
    }
    if (typeof value === 'boolean') return value ? 1 : 0;
    return Array.isArray(value) || (
      value !== null &&
      typeof value === 'object' &&
      Object.getPrototypeOf(value) === Object.prototype
    )
      ? JSON.stringify(value)
      : value;
  });
}

class ReadOnlyMysqlSession implements AsyncAppPersistenceSession {
  public readonly dialect: 'mysql' | 'mariadb';

  public constructor(
    private readonly session: AsyncAppPersistenceSession,
  ) {
    if (session.dialect !== 'mysql' && session.dialect !== 'mariadb') {
      throw new Error('Read-only MySQL session requires a MySQL-family dialect');
    }
    this.dialect = session.dialect;
  }

  public execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    assertReadOnlyMysqlSql(sql);
    return this.session.execute<Row>(sql, parameters);
  }

  public transaction<Result>(
    operation: (
      transaction: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result> {
    const begin = this.session.readonlyTransaction?.bind(this.session)
      ?? this.session.transaction.bind(this.session);
    return begin((transaction) =>
      operation(new ReadOnlyMysqlTransaction(transaction)),
    );
  }

  public health(): ReturnType<AsyncAppPersistenceSession['health']> {
    return this.session.health();
  }

  public close(): Promise<void> {
    return this.session.close();
  }
}

class ReadOnlyMysqlTransaction implements AsyncEntityPersistenceDatabase {
  public constructor(
    private readonly database: AsyncEntityPersistenceDatabase,
  ) {}

  public execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    assertReadOnlyMysqlSql(sql);
    return this.database.execute<Row>(sql, parameters);
  }
}

function assertReadOnlyMysqlSql(sql: string): void {
  const normalized = sql.replace(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`/gu,
    '',
  ).trimStart().toUpperCase();
  if (
    !normalized.startsWith('SELECT ') &&
    !normalized.startsWith('SELECT\n') &&
    !normalized.startsWith('WITH ') &&
    !normalized.startsWith('WITH\n') &&
    !normalized.startsWith('SHOW ') &&
    !normalized.startsWith('VALUES ')
  ) {
    throw new Error('Read-only APP Database inspection cannot mutate state');
  }
  if (/\b(?:INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE|CALL)\b/u
    .test(normalized)) {
    throw new Error('Read-only APP Database inspection cannot mutate state');
  }
}

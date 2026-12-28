// SPDX-License-Identifier: Apache-2.0
import type {
  DatabaseAdapterSession,
  PollingDriver,
  PollingPage,
} from '@niceandjunky/bridgekit-engine';

interface LegacySqliteDatabase {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
  };
}

type HrEmployeeDatabase = LegacySqliteDatabase | DatabaseAdapterSession;

interface SqlitePollingCheckpoint {
  readonly afterId: number;
}

export class SqliteHrEmployeePollingDriver
  implements PollingDriver<Record<string, unknown>>
{
  public constructor(private readonly database: HrEmployeeDatabase) {}

  public async pollPage(
    checkpoint?: unknown,
  ): Promise<PollingPage<Record<string, unknown>>> {
    let afterId;
    try {
      afterId = readAfterId(checkpoint);
    } catch {
      return {
        records: [],
        diagnostics: {
          classification: 'terminal',
          reason: 'SQLite HR polling checkpoint is invalid',
        },
      };
    }
    let rows;
    try {
      rows = await this.readPage(afterId);
    } catch (error) {
      if (isUnexpectedSqliteReadError(error)) {
        throw error;
      }
      return {
        records: [],
        diagnostics: {
          classification: 'retryable',
          reason: 'SQLite HR polling read failed',
        },
      };
    }
    if (rows.length === 0) {
      return { records: [] };
    }
    let lastId;
    try {
      lastId = getLastId(rows, afterId);
    } catch {
      return {
        records: [],
        diagnostics: {
          classification: 'terminal',
          reason: 'SQLite HR polling page integrity is invalid',
        },
      };
    }
    return {
      records: rows,
      nextCheckpoint: { afterId: lastId } satisfies
        SqlitePollingCheckpoint,
    };
  }

  private async readPage(
    afterId: number,
  ): Promise<readonly Record<string, unknown>[]> {
    if ('execute' in this.database) {
      const result = await this.database.execute(
        afterId === 0
          ? 'SELECT * FROM employees ORDER BY id ASC LIMIT 100'
          : 'SELECT * FROM employees WHERE id > ? ORDER BY id ASC LIMIT 100',
        afterId === 0 ? [] : [afterId],
      );
      return result.rows;
    }
    return (afterId === 0
      ? this.database.prepare(
          'SELECT * FROM employees ORDER BY id ASC LIMIT 100',
        ).all()
      : this.database.prepare(
          'SELECT * FROM employees WHERE id > ? ORDER BY id ASC LIMIT 100',
        ).all(afterId)) as Array<Record<string, unknown>>;
  }
}

function readAfterId(checkpoint: unknown): number {
  if (checkpoint === undefined || checkpoint === null) {
    return 0;
  }
  if (
    typeof checkpoint === 'object'
    && checkpoint !== null
    && 'afterId' in checkpoint
    && typeof checkpoint.afterId === 'number'
    && Number.isInteger(checkpoint.afterId)
    && checkpoint.afterId > 0
  ) {
    return checkpoint.afterId;
  }
  throw new Error('SQLite HR polling checkpoint is invalid');
}

function getLastId(
  rows: readonly Record<string, unknown>[],
  afterId: number,
): number {
  let previousId = afterId;
  for (const row of rows) {
    if (
      typeof row.id !== 'number'
      || !Number.isInteger(row.id)
      || row.id <= previousId
    ) {
      throw new Error('SQLite HR polling row ID is invalid');
    }
    previousId = row.id;
  }
  return previousId;
}

function isUnexpectedSqliteReadError(error: unknown): boolean {
  if (error instanceof TypeError) {
    return error.message !== 'The database connection is not open';
  }
  if (
    error instanceof RangeError
    || error instanceof ReferenceError
    || error instanceof SyntaxError
  ) {
    return true;
  }
  const code = (
    error as { readonly code?: unknown } | null
  )?.code;
  return code === 'SQLITE_ERROR' || code === 'SQLITE_SCHEMA';
}

export function createSqliteHrEmployeePollingDriverContribution(
  database?: HrEmployeeDatabase,
) {
  return {
    system: 'hr',
    connectionType: 'sqlite',
    driverId: 'sqlite',
    create: () => {
      if (database === undefined) {
        throw new Error(
          'SQLite HR polling requires an HR database session',
        );
      }
      return new SqliteHrEmployeePollingDriver(database);
    },
  } as const;
}

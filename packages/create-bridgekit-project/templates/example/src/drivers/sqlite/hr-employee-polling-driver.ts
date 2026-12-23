// SPDX-License-Identifier: Apache-2.0
import type {
  DatabaseAdapterSession,
} from '@niceandjunky/bridgekit-engine';

interface PollingDriverFactoryContext {
  readonly databaseSession?: DatabaseAdapterSession;
}
interface HrPollingDriverPage {
  readonly records: readonly Record<string, unknown>[];
  readonly nextCheckpoint?: unknown;
  readonly diagnostics?: {
    readonly classification: 'retryable' | 'terminal';
    readonly httpStatus?: number;
    readonly reason?: string;
    readonly retryHintMs?: number;
    readonly delaySource?: 'server' | 'vendor' | 'fallback';
    readonly nextAttemptAt?: string;
  };
}

interface HrPollingDriver {
  pollPage(checkpoint?: unknown):
    | HrPollingDriverPage
    | Promise<HrPollingDriverPage>;
}

interface HrPollingDriverContribution {
  readonly system: 'hr';
  readonly connectionType: 'sqlite';
  readonly driverId: 'sqlite';
  readonly create: (
    context?: PollingDriverFactoryContext,
  ) => HrPollingDriver;
}

interface LegacySqliteDatabase {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
  };
}

type HrEmployeeDatabase = LegacySqliteDatabase | DatabaseAdapterSession;

interface SqlitePollingCheckpoint {
  readonly afterId: number;
}

export class SqliteHrEmployeePollingDriver implements HrPollingDriver {
  public constructor(private readonly database: HrEmployeeDatabase) {}

  public async pollPage(
    checkpoint?: unknown,
  ): Promise<HrPollingDriverPage> {
    const afterId = readAfterId(checkpoint);
    const rows = await this.readPage(afterId);
    if (rows.length === 0) {
      return { records: [] };
    }
    return {
      records: rows,
      nextCheckpoint: { afterId: getLastId(rows)} satisfies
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
): number {
  const last = rows.at(-1)?.id;
  if (typeof last !== 'number' || !Number.isInteger(last) || last <= 0) {
    throw new Error('SQLite HR polling row ID is invalid');
  }
  return last;
}

export {
  SqliteHrEmployeePollingDriver as HrEmployeePollingDriver,
};

export function createSqliteHrEmployeePollingDriverContribution(
  database?: HrEmployeeDatabase,
): HrPollingDriverContribution {
  return {
    system: 'hr',
    connectionType: 'sqlite',
    driverId: 'sqlite',
    create: (context?: PollingDriverFactoryContext) => {
      const selectedDatabase = database ?? context?.databaseSession;
      if (selectedDatabase === undefined) {
        throw new Error(
          'SQLite HR polling requires an HR database session',
        );
      }
      return new SqliteHrEmployeePollingDriver(selectedDatabase);
    },
  };
}

export const sqliteHrEmployeePollingDriverContribution =
  createSqliteHrEmployeePollingDriverContribution;
export const sqlitePollingDriverContribution =
  createSqliteHrEmployeePollingDriverContribution;

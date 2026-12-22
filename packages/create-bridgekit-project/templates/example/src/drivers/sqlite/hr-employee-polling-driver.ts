// SPDX-License-Identifier: Apache-2.0
import type {
  DatabaseAdapterSession,
} from '@niceandjunky/bridgekit-engine';
interface HrPollingDriverPage {
  readonly records: readonly Record<string, unknown>[];
  readonly nextCheckpoint?: unknown;
  readonly diagnostics?: Readonly<Record<string, unknown>>;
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
  readonly create: () => HrPollingDriver;
}

interface LegacySqliteDatabase {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
  };
}

type HrEmployeeDatabase = LegacySqliteDatabase | DatabaseAdapterSession;

interface SqlitePollingCheckpoint {
  readonly offset: number;
}

export class SqliteHrEmployeePollingDriver implements HrPollingDriver {
  public constructor(private readonly database: HrEmployeeDatabase) {}

  public async pollPage(
    checkpoint?: unknown,
  ): Promise<HrPollingDriverPage> {
    const offset = readOffset(checkpoint);
    const rows = await this.readPage(offset);
    if (rows.length === 0) {
      return { records: [] };
    }
    return {
      records: rows,
      nextCheckpoint: { offset: offset + rows.length } satisfies
        SqlitePollingCheckpoint,
    };
  }

  private async readPage(
    offset: number,
  ): Promise<readonly Record<string, unknown>[]> {
    if ('execute' in this.database) {
      const result = await this.database.execute(
        'SELECT * FROM employees ORDER BY id ASC LIMIT 100 OFFSET ?',
        [offset],
      );
      return result.rows;
    }
    return this.database.prepare(
      'SELECT * FROM employees ORDER BY id ASC LIMIT 100 OFFSET ?',
    ).all(offset) as Array<Record<string, unknown>>;
  }
}

function readOffset(checkpoint: unknown): number {
  if (checkpoint === undefined || checkpoint === null) {
    return 0;
  }
  if (
    typeof checkpoint === 'object'
    && checkpoint !== null
    && 'offset' in checkpoint
    && typeof checkpoint.offset === 'number'
    && Number.isInteger(checkpoint.offset)
    && checkpoint.offset >= 0
  ) {
    return checkpoint.offset;
  }
  throw new Error('SQLite HR polling checkpoint is invalid');
}

export {
  SqliteHrEmployeePollingDriver as HrEmployeePollingDriver,
};

export function createSqliteHrEmployeePollingDriverContribution(
  database: HrEmployeeDatabase,
): HrPollingDriverContribution {
  return {
    system: 'hr',
    connectionType: 'sqlite',
    driverId: 'sqlite',
    create: () => new SqliteHrEmployeePollingDriver(database),
  };
}

export const sqliteHrEmployeePollingDriverContribution =
  createSqliteHrEmployeePollingDriverContribution;
export const sqlitePollingDriverContribution =
  createSqliteHrEmployeePollingDriverContribution;

// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createSqliteHrEmployeePollingDriverContribution,
  SqliteHrEmployeePollingDriver,
} from './hr-employee-polling-driver.js';

describe('SQLite HR Employee Polling Driver', () => {
  const databases: Database.Database[] = [];

  afterEach(() => {
    for (const database of databases.splice(0)) {
      if (database.open) database.close();
    }
  });

  it('returns complete snapshot pages followed by a terminal empty page', async () => {
    const hrDb = new Database(':memory:');
    databases.push(hrDb);
    hrDb.exec(`
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY,
        employee_id TEXT,
        email TEXT,
        first_name TEXT,
        last_name TEXT
      )
    `);
    const insert = hrDb.prepare(`
      INSERT INTO employees (
        id, employee_id, email, first_name, last_name
      ) VALUES (?, ?, ?, ?, ?)
    `);
    for (let id = 1; id <= 101; id += 1) {
      insert.run(
        id,
        `EMP-${id}`,
        `employee-${id}@example.test`,
        'Employee',
        String(id),
      );
    }

    const driver = new SqliteHrEmployeePollingDriver(hrDb);
    const first = await driver.pollPage();
    const second = await driver.pollPage(first.nextCheckpoint);
    const terminal = await driver.pollPage(second.nextCheckpoint);

    expect(first.records).toHaveLength(100);
    expect(second.records).toHaveLength(1);
    expect(terminal.records).toEqual([]);
  });

  it('returns a terminal diagnostic for a malformed checkpoint', async () => {
    const hrDb = new Database(':memory:');
    databases.push(hrDb);
    const driver = new SqliteHrEmployeePollingDriver(hrDb);

    await expect(driver.pollPage({ afterId: 0 })).resolves.toEqual({
      records: [],
      diagnostics: {
        classification: 'terminal',
        reason: 'SQLite HR polling checkpoint is invalid',
      },
    });
  });

  it('returns a retryable diagnostic for an ordinary read failure', async () => {
    const hrDb = new Database(':memory:');
    databases.push(hrDb);
    hrDb.close();
    const driver = new SqliteHrEmployeePollingDriver(hrDb);

    await expect(driver.pollPage()).resolves.toEqual({
      records: [],
      diagnostics: {
        classification: 'retryable',
        reason: 'SQLite HR polling read failed',
      },
    });
  });

  it('does not hide unexpected programming errors from the read seam', async () => {
    const driver = new SqliteHrEmployeePollingDriver({
      prepare: () => ({
        all: () => {
          throw new TypeError('unexpected programming defect');
        },
      }),
    });

    await expect(driver.pollPage()).rejects.toThrow(
      'unexpected programming defect',
    );
  });

  it('throws when the SQLite contribution is missing its database', () => {
    const contribution =
      createSqliteHrEmployeePollingDriverContribution();

    expect(() => contribution.create()).toThrow(
      'SQLite HR polling requires an HR database session',
    );
  });

  it('returns a terminal diagnostic for an invalid page row', async () => {
    const hrDb = new Database(':memory:');
    databases.push(hrDb);
    hrDb.exec('CREATE TABLE employees (id TEXT PRIMARY KEY, email TEXT)');
    hrDb.prepare('INSERT INTO employees (id, email) VALUES (?, ?)')
      .run('invalid', 'invalid@example.test');
    const driver = new SqliteHrEmployeePollingDriver(hrDb);

    await expect(driver.pollPage()).resolves.toEqual({
      records: [],
      diagnostics: {
        classification: 'terminal',
        reason: 'SQLite HR polling page integrity is invalid',
      },
    });
  });
});

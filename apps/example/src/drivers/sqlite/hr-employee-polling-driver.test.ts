// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteHrEmployeePollingDriver } from './hr-employee-polling-driver.js';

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
});

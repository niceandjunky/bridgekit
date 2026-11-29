// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  initializeDatabase as initializeDatabaseWithContribution,
  type DatabaseConnection,
} from '../../../engine/persistence/database.js';
import {
  SqliteHrEmployeeSource,
} from '../../../drivers/sqlite/hr-employee-source.js';
import {
  EmployeeSchema,
  pollHrEmployees,
  registerPollingProcess,
  hrEmployeePollingProcess,
  createHrEmployeePollingProcess,
  type PollingProcessRegistry,
} from './employee-polling.js';
import {
  personEmployeeEntityPersistence,
} from '../../app/entity-persistence.js';
import {
  getPersonEmployeeRegistry,
} from '../../contracts/person-employee.registry.js';

function initializeDatabase(dbPath?: string): DatabaseConnection {
  return initializeDatabaseWithContribution(
    dbPath,
    getPersonEmployeeRegistry(),
    personEmployeeEntityPersistence,
  );
}

describe('polling processes', () => {
  let appDb: DatabaseConnection;

  beforeEach(() => {
    appDb = initializeDatabase(':memory:');
  });

  afterEach(() => {
    appDb.close();
  });

  it('registers a polling process with a configurable interval', () => {
    const registry: PollingProcessRegistry = new Map();

    registerPollingProcess(
      registry,
      hrEmployeePollingProcess,
      1234,
    );

    expect(registry.get('hr-employees')?.intervalMs).toBe(1234);
  });

  it('creates an executable HR polling worker with interval and dependencies', async () => {
    const hrDatabase = {
      prepare: (_sql: string) => ({
        all: () => [{
          id: 1,
          email: 'jane@example.com',
          first_name: 'Jane',
          last_name: 'Doe',
        }],
      }),
    };
    const process = createHrEmployeePollingProcess({
      appDatabase: appDb,
      hrEmployeeSource: {
        listEmployees: hrDatabase.prepare('SELECT * FROM employees').all,
      },
    }, 5000);

    await process.run();

    expect(process.intervalMs).toBe(5000);
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM sync_logs',
    ).get()).toEqual({ count: 1 });
  });

  it('validates employee identifier fields', () => {
    expect(EmployeeSchema.parse({
      id: 1,
      employeeId: 101,
      email: 'jane@example.com',
    })).toEqual({
      id: 1,
      employeeId: '101',
      email: 'jane@example.com',
    });

    expect(() => EmployeeSchema.parse({ email: 'jane@example.com' }))
      .toThrow();
    expect(() => EmployeeSchema.parse({
      id: 0,
      email: 'jane@example.com',
    })).toThrow();
  });

  it('writes a snapshot and polling run to the APP database', async () => {
    const hrDb = new Database(':memory:');
    hrDb.exec(`
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY,
        employee_id TEXT,
        email TEXT,
        first_name TEXT,
        last_name TEXT
      )
    `);
    hrDb.prepare(`
      INSERT INTO employees (id, employee_id, email, first_name, last_name)
      VALUES (?, ?, ?, ?, ?)
    `).run(1, ' EMP-1 ', 'jane@example.com', 'Jane', 'Doe');

    const syncRunId = randomUUID();
    const result = await pollHrEmployees({
      appDatabase: appDb,
      hrEmployeeSource: new SqliteHrEmployeeSource(hrDb),
      syncRunId,
    });

    expect(result.recordCount).toBe(1);
    const row = appDb.prepare(
      'SELECT external_id, identifier, payload, sync_run_id FROM sync_logs',
    ).get() as {
      external_id: string;
      identifier: string;
      payload: string;
      sync_run_id: string;
    };
    expect({
      ...row,
      payload: JSON.parse(row.payload),
    }).toEqual({
      external_id: '1',
      identifier: 'jane@example.com',
      payload: {
        id: 1,
        employeeId: 'emp-1',
        legacyEmployeeId: ' EMP-1 ',
        email: 'jane@example.com',
        firstName: 'Jane',
        lastName: 'Doe',
      },
      sync_run_id: syncRunId,
    });
    expect(appDb.prepare(
      'SELECT record_count, status FROM polling_runs',
    ).get()).toEqual({
      record_count: 1,
      status: 'SUCCESS',
    });

    hrDb.close();
  });

  it('does not duplicate sync logs when rerunning the same sync run', async () => {
    const hrDb = new Database(':memory:');
    hrDb.exec(`
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY,
        email TEXT,
        first_name TEXT,
        last_name TEXT
      )
    `);
    hrDb.prepare(`
      INSERT INTO employees (id, email, first_name, last_name)
      VALUES (?, ?, ?, ?)
    `).run(1, 'jane@example.com', 'Jane', 'Doe');

    const syncRunId = randomUUID();
    await pollHrEmployees({
      appDatabase: appDb,
      hrEmployeeSource: new SqliteHrEmployeeSource(hrDb),
      syncRunId,
    });
    await pollHrEmployees({
      appDatabase: appDb,
      hrEmployeeSource: new SqliteHrEmployeeSource(hrDb),
      syncRunId,
    });

    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM sync_logs WHERE sync_run_id = ?',
    ).get(syncRunId)).toEqual({ count: 1 });

    hrDb.close();
  });

  it('archives mappings removed from the latest external snapshot', async () => {
    const hrDb = new Database(':memory:');
    hrDb.exec(`
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY,
        email TEXT,
        first_name TEXT,
        last_name TEXT
      )
    `);
    const insertEmployee = hrDb.prepare(`
      INSERT INTO employees (id, email, first_name, last_name)
      VALUES (?, ?, ?, ?)
    `);
    insertEmployee.run(1, 'jane@example.com', 'Jane', 'Doe');
    insertEmployee.run(
      2,
      'pending@example.com',
      'Pending',
      'Employee',
    );
    insertEmployee.run(
      3,
      'unmapped@example.com',
      'Unmapped',
      'Employee',
    );
    await pollHrEmployees({
      appDatabase: appDb,
      hrEmployeeSource: new SqliteHrEmployeeSource(hrDb),
    });
    appDb.replaceMapping(
      'entity-employee',
      'canonical-1',
      'system-hr',
      '1',
    );
    const insertMapping = appDb.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (?, 'entity-employee', 'system-hr', ?, ?, ?)
    `);
    insertMapping.run(
      'mapping-pending',
      'canonical-pending',
      '2',
      'PENDING_MANUAL_REVIEW',
    );
    insertMapping.run(
      'mapping-unmapped',
      'canonical-unmapped',
      '3',
      'UNMAPPED',
    );

    hrDb.prepare('DELETE FROM employees').run();
    await pollHrEmployees({
      appDatabase: appDb,
      hrEmployeeSource: new SqliteHrEmployeeSource(hrDb),
    });

    expect(appDb.prepare(`
      SELECT state, archived_at FROM mappings
      WHERE entity_id = 'entity-employee'
        AND system_id = 'system-hr'
        AND state = 'ARCHIVED'
      ORDER BY external_id
    `).all()).toEqual([{
      state: 'ARCHIVED',
      archived_at: expect.any(String),
    }, {
      state: 'ARCHIVED',
      archived_at: expect.any(String),
    }, {
      state: 'ARCHIVED',
      archived_at: expect.any(String),
    }]);
    hrDb.close();
  });

  it('fails and records FAILED when the HR database is unavailable', async () => {
    await expect(pollHrEmployees({
      appDatabase: appDb,
      hrEmployeeSource: {
        listEmployees: () => {
          throw new Error('HR unavailable');
        },
      },
    })).rejects.toThrow('HR employee polling failed: HR unavailable');

    expect(appDb.prepare(
      'SELECT status, error_message FROM polling_runs',
    ).get()).toEqual({
      status: 'FAILED',
      error_message: 'HR employee polling failed: HR unavailable',
    });
  });

  it('fails clearly when the APP database is unavailable', async () => {
    const closedDatabase = initializeDatabase(':memory:');
    closedDatabase.close();

    await expect(pollHrEmployees({
      appDatabase: closedDatabase,
      hrEmployeeSource: {
        listEmployees: () => [{
          id: 1,
          email: 'jane@example.com',
        }],
      },
    })).rejects.toThrow('HR employee polling failed');
  });
});


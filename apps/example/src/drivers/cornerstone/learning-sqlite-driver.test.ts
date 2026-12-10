// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createDatabaseAdapter,
  type DatabaseSession,
} from '@niceandjunky/bridgekit-baseline';
import {
  learningActionDeliveryDriverContributions,
} from './action-delivery-drivers.js';
import { LearningSqliteDriver } from './learning-sqlite-driver.js';
import {
  DatabaseHrEmployeeSnapshotSource,
} from '../sqlite/hr-employee-snapshot-source.js';
import {
  DatabaseHrEmployeeSource,
} from '../sqlite/hr-employee-source.js';
import {
  DatabaseLearningEmployeeSnapshotSource,
} from '../sqlite/learning-employee-snapshot-source.js';
import type {
  DatabaseAdapterSession,
  DatabaseAdapterTransaction,
  DatabaseConnectionType,
} from '@niceandjunky/bridgekit-engine';
import {
  pollHrEmployees,
} from '../../systems/hr/sync/employee-polling.js';
import type {
  EmployeeSnapshotPersistence,
} from '../../systems/app/sync/employee-snapshot.js';

describe('LearningSqliteDriver', () => {
  let directory: string;
  let connectionString: string;
  let fixture: Database.Database;
  let databaseSession: DatabaseSession;

  beforeEach(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgekit-learning-'));
    connectionString = path.join(directory, 'learning.db');
    fixture = new Database(connectionString);
    fixture.exec(`
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employeeId TEXT UNIQUE,
        firstName TEXT NOT NULL,
        lastName TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        department TEXT,
        startDate TEXT,
        managerId TEXT,
        active INTEGER NOT NULL DEFAULT 1
      )
    `);
    databaseSession = await createDatabaseAdapter({
      type: 'sqlite',
      connectionString,
    });
  });

  function recordingTransaction(
    statements: string[],
  ): DatabaseAdapterTransaction {
    return {
      async execute<Row extends Record<string, unknown>>(
        sql: string,
      ): Promise<{ rows: Row[]; affectedRows: number }> {
        statements.push(sql);
        if (sql.includes('information_schema.columns')) {
          return {
            rows: [
              'id',
              'employeeId',
              'firstName',
              'lastName',
              'email',
              'department',
              'startDate',
              'managerId',
              'active',
            ].map((name) => ({ name })) as Row[],
            affectedRows: 0,
          };
        }
        if (
          sql.includes('LAST_INSERT_ID()')
          || sql.includes('RETURNING')
        ) {
          return {
            rows: [{ id: 42 }] as Row[],
            affectedRows: 1,
          };
        }
        return { rows: [], affectedRows: 1 };
      },
    };
  }

  function recordingSession(
    dialect: DatabaseConnectionType,
    transaction: DatabaseAdapterTransaction,
  ): DatabaseAdapterSession {
    return {
      dialect,
      execute: transaction.execute,
      transaction: (operation) => operation(transaction),
      health: async () => ({ dialect, healthy: true }),
      close: async () => undefined,
    };
  }

  afterEach(async () => {
    await databaseSession.close();
    fixture.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  function createDriver(): LearningSqliteDriver {
    return new LearningSqliteDriver({ databaseSession });
  }

  it.each(['sqlite', 'mysql', 'mariadb', 'postgres'] as const)(
    'registers a Learning database delivery driver for %s',
    (connectionType) => {
      const contribution = learningActionDeliveryDriverContributions.find(
        (candidate) =>
          candidate.system === 'learning'
          && candidate.connectionType === connectionType,
      );

      expect(contribution).toBeDefined();
      expect(contribution?.requiredRuntimeConfiguration).toContain(
        'connectionString',
      );
    },
  );

  it.each(['mysql', 'mariadb', 'postgres'] as const)(
    'keeps %s identifiers, placeholders, and generated-ID SQL Client-owned',
    async (dialect) => {
      const statements: string[] = [];
      const transaction = recordingTransaction(statements);
      const session = recordingSession(dialect, transaction);
      const driver = new LearningSqliteDriver({ databaseSession: session });

      await expect(driver.deliver({
        targetSystem: 'learning',
        operation: 'learning.createEmployee',
        payload: {
          employeeId: 'employee-dialect',
          firstName: 'Avery',
          lastName: 'Stone',
          email: 'dialect@example.test',
        },
        idempotencyKey: 'transaction-dialect#0',
      })).resolves.toMatchObject({
        status: 'success',
        externalId: '42',
        transportMetadata: {
          transport: dialect,
          changes: 1,
        },
      });

      const sql = statements.join('\n');
      expect(sql).toContain('information_schema.columns');
      if (dialect === 'postgres') {
        expect(sql).toContain('table_name = $1');
        expect(sql).toContain('INSERT INTO "employees"');
        expect(sql).toContain('RETURNING "id"');
      } else {
        expect(sql).toContain('table_name = ?');
        expect(sql).toContain('INSERT INTO `employees`');
        expect(sql).toContain('SELECT LAST_INSERT_ID() AS id');
      }
    },
  );

  it.each([
    DatabaseHrEmployeeSource,
    DatabaseHrEmployeeSnapshotSource,
    DatabaseLearningEmployeeSnapshotSource,
  ])('reads Client-owned employee snapshots through a Database Session', async (
    SnapshotSource,
  ) => {
    const statements: string[] = [];
    const transaction = recordingTransaction(statements);
    const source = new SnapshotSource(
      recordingSession('postgres', transaction),
    );

    await expect(source.listEmployees()).resolves.toEqual([]);
    expect(statements).toEqual(['SELECT * FROM employees']);
  });

  it.each(['sqlite', 'mysql', 'mariadb', 'postgres'] as const)(
    'persists the configured HR snapshot connection type for %s',
    async (connectionType) => {
      let persistedConnectionType: string | undefined;
      const appDatabase: EmployeeSnapshotPersistence = {
        sync: {
          acquirePolling: async (input) => {
            persistedConnectionType = input.system.connectionType;
            await input.loadRecords();
            return {
              kind: 'BEGIN_POLLING',
              occurrenceType: 'POLLING_RUN',
              occurrenceId: 'polling-run',
              state: 'RUNNING',
              revision: 'revision-1',
              recordCount: 1,
            };
          },
        },
      };

      await pollHrEmployees({
        appDatabase,
        hrEmployeeSource: {
          listEmployees: () => [{
            id: 1,
            employeeId: 'employee-1',
            email: 'employee@example.test',
          }],
        },
        connectionType,
      });

      expect(persistedConnectionType).toBe(connectionType);
    },
  );

  it('rejects operations outside its Employee contract', async () => {
    const driver = createDriver();

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'host.provisionMember',
      payload: { memberId: 'member-42' },
      idempotencyKey: 'transaction-1#0',
    })).resolves.toEqual({
      status: 'terminal_failure',
      message: 'Unsupported Learning operation host.provisionMember',
    });
  });

  it('creates a canonical employee and returns the generated identifier', async () => {
    const driver = createDriver();

    const outcome = await driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.createEmployee',
      payload: {
        employeeId: 'employee-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
        department: 'Engineering',
        startDate: '2026-11-01',
        managerId: 'learning-manager-9',
      },
      idempotencyKey: 'transaction-1#0',
    });

    expect(outcome).toEqual({
      status: 'success',
      externalId: '1',
      transportMetadata: {
        transport: 'sqlite',
        changes: 1,
      },
    });
    expect(fixture.prepare('SELECT * FROM employees').get()).toEqual({
      id: 1,
      employeeId: 'employee-1',
      firstName: 'Avery',
      lastName: 'Stone',
      email: 'avery@example.test',
      department: 'Engineering',
      startDate: '2026-11-01',
      managerId: 'learning-manager-9',
      active: 1,
    });
  });

  it('executes Client-owned SQL through a normalized Database Session', async () => {
    const driver = createDriver();

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.createEmployee',
      payload: {
        employeeId: 'employee-session',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'session@example.test',
      },
      idempotencyKey: 'transaction-session#0',
    })).resolves.toMatchObject({
      status: 'success',
      externalId: '1',
      transportMetadata: {
        transport: 'sqlite',
        changes: 1,
      },
    });

    expect(fixture.prepare(
      'SELECT employeeId FROM employees WHERE id = 1',
    ).get()).toEqual({ employeeId: 'employee-session' });
  });

  it('creates an employee when the business employeeId is omitted', async () => {
    const driver = createDriver();

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.createEmployee',
      payload: {
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      idempotencyKey: 'transaction-optional-employee-id#0',
    })).resolves.toMatchObject({
      status: 'success',
      externalId: '1',
    });
    expect(fixture.prepare(
      'SELECT employeeId FROM employees WHERE id = 1',
    ).get()).toEqual({ employeeId: null });
  });

  it('updates only supplied employee fields by target identifier', async () => {
    fixture.prepare(`
      INSERT INTO employees (
        employeeId,
        firstName,
        lastName,
        email,
        department,
        startDate,
        managerId
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      'employee-1',
      'Avery',
      'Stone',
      'avery@example.test',
      'Support',
      '2026-10-01',
      'learning-manager-8',
    );
    const driver = createDriver();

    const outcome = await driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.updateEmployee',
      targetId: '1',
      payload: {
        employeeId: 'employee-2',
        firstName: 'Avery-Rose',
        department: 'Engineering',
        managerId: 'learning-manager-9',
      },
      idempotencyKey: 'transaction-2#0',
    });

    expect(outcome).toEqual({
      status: 'success',
      transportMetadata: {
        transport: 'sqlite',
        changes: 1,
      },
    });
    expect(fixture.prepare('SELECT * FROM employees').get()).toEqual({
      id: 1,
      employeeId: 'employee-2',
      firstName: 'Avery-Rose',
      lastName: 'Stone',
      email: 'avery@example.test',
      department: 'Engineering',
      startDate: '2026-10-01',
      managerId: 'learning-manager-9',
      active: 1,
    });
  });

  it('clears a manager relationship with an explicit null', async () => {
    fixture.prepare(`
      INSERT INTO employees (
        employeeId,
        firstName,
        lastName,
        email,
        managerId
      ) VALUES (?, ?, ?, ?, ?)
    `).run(
      'employee-1',
      'Avery',
      'Stone',
      'avery@example.test',
      'learning-manager-8',
    );
    const driver = createDriver();

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.updateEmployee',
      targetId: '1',
      payload: { managerId: null },
      idempotencyKey: 'transaction-clear-manager#0',
    })).resolves.toMatchObject({ status: 'success' });
    expect(fixture.prepare(
      'SELECT managerId FROM employees WHERE id = 1',
    ).get()).toEqual({ managerId: null });
  });

  it('deactivates an employee by its resolved Learning target identifier', async () => {
    fixture.prepare(`
      INSERT INTO employees (
        employeeId,
        firstName,
        lastName,
        email
      ) VALUES (?, ?, ?, ?)
    `).run('employee-1', 'Avery', 'Stone', 'avery@example.test');
    const driver = createDriver();

    const outcome = await driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.deactivateEmployee',
      targetId: '1',
      payload: {},
      idempotencyKey: 'transaction-deactivate#0',
    });

    expect(outcome).toEqual({
      status: 'success',
      transportMetadata: {
        transport: 'sqlite',
        changes: 1,
      },
    });
    expect(fixture.prepare(
      'SELECT active FROM employees WHERE id = 1',
    ).get()).toEqual({ active: 0 });
  });

  it('reactivates an employee through a focused update', async () => {
    fixture.prepare(`
      INSERT INTO employees (
        employeeId, firstName, lastName, email, active
      ) VALUES (?, ?, ?, ?, 0)
    `).run('employee-1', 'Avery', 'Stone', 'avery@example.test');
    const driver = createDriver();

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.updateEmployee',
      targetId: '1',
      payload: { active: true },
      idempotencyKey: 'transaction-reactivate#0',
    })).resolves.toMatchObject({ status: 'success' });
    expect(fixture.prepare(
      'SELECT active FROM employees WHERE id = 1',
    ).get()).toEqual({ active: 1 });
  });

  it('treats an already-missing deactivation target as an idempotent success', async () => {
    const driver = createDriver();

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.deactivateEmployee',
      targetId: 'missing',
      payload: {},
      idempotencyKey: 'transaction-deactivate-missing#0',
    })).resolves.toEqual({
      status: 'success',
      transportMetadata: {
        transport: 'sqlite',
        changes: 0,
      },
    });
  });

  it('treats an update with no matching target as terminal', async () => {
    const driver = createDriver();

    const outcome = await driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.updateEmployee',
      targetId: 'missing',
      payload: { department: 'Engineering' },
      idempotencyKey: 'transaction-3#0',
    });

    expect(outcome).toEqual({
      status: 'terminal_failure',
      message: 'Learning employee missing does not exist',
      transportMetadata: {
        transport: 'sqlite',
        changes: 0,
      },
    });
  });

  it('treats a missing employees schema as terminal', async () => {
    fixture.exec('DROP TABLE employees');
    const driver = createDriver();

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.createEmployee',
      payload: {
        employeeId: 'employee-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      idempotencyKey: 'transaction-5#0',
    })).resolves.toEqual({
      status: 'terminal_failure',
      message: expect.stringContaining('no such table: employees'),
    });
  });

  it('treats missing canonical columns as terminal', async () => {
    fixture.exec(`
      DROP TABLE employees;
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employeeId TEXT NOT NULL,
        firstName TEXT NOT NULL,
        lastName TEXT NOT NULL,
        email TEXT NOT NULL
      )
    `);
    const driver = createDriver();

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.createEmployee',
      payload: {
        employeeId: 'employee-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
        department: 'Engineering',
      },
      idempotencyKey: 'transaction-5-column#0',
    })).resolves.toEqual({
      status: 'terminal_failure',
      message: expect.stringContaining('no column named department'),
    });
  });

  it('requires the active column used for Learning deactivation', async () => {
    fixture.exec(`
      DROP TABLE employees;
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employeeId TEXT,
        firstName TEXT NOT NULL,
        lastName TEXT NOT NULL,
        email TEXT NOT NULL,
        department TEXT,
        startDate TEXT,
        managerId TEXT
      )
    `);
    const driver = createDriver();

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.deactivateEmployee',
      targetId: '1',
      payload: {},
      idempotencyKey: 'transaction-active-column#0',
    })).resolves.toEqual({
      status: 'terminal_failure',
      message: expect.stringContaining('no column named active'),
    });
  });

  it('keeps create delivery compatible with a schema that predates active state', async () => {
    fixture.exec(`
      DROP TABLE employees;
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employeeId TEXT,
        firstName TEXT NOT NULL,
        lastName TEXT NOT NULL,
        email TEXT NOT NULL,
        department TEXT,
        startDate TEXT,
        managerId TEXT
      )
    `);
    const driver = createDriver();

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.createEmployee',
      payload: {
        employeeId: 'employee-legacy',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      idempotencyKey: 'transaction-legacy#0',
    })).resolves.toMatchObject({
      status: 'success',
      externalId: '1',
    });
  });

  it('treats constraint violations as terminal', async () => {
    fixture.prepare(`
      INSERT INTO employees (
        employeeId,
        firstName,
        lastName,
        email
      ) VALUES (?, ?, ?, ?)
    `).run('employee-1', 'Avery', 'Stone', 'avery@example.test');
    const driver = createDriver();

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.createEmployee',
      payload: {
        employeeId: 'employee-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery.duplicate@example.test',
      },
      idempotencyKey: 'transaction-6#0',
    })).resolves.toEqual({
      status: 'terminal_failure',
      message: expect.stringContaining('constraint failed'),
    });
  });

  it('returns locked databases as retryable', async () => {
    await databaseSession.execute('PRAGMA busy_timeout = 10');
    fixture.exec('BEGIN EXCLUSIVE');
    const driver = createDriver();
    const startedAt = Date.now();

    const outcome = await driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.createEmployee',
      payload: {
        employeeId: 'employee-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      idempotencyKey: 'transaction-7#0',
    });
    const elapsedMs = Date.now() - startedAt;
    fixture.exec('ROLLBACK');

    expect(outcome).toEqual({
      status: 'retryable_failure',
      ambiguous: false,
      message: expect.stringContaining('timed out'),
    });
    expect(elapsedMs).toBeLessThan(1_000);
  });

  it('rejects a missing update target before executing database work', async () => {
    const driver = createDriver();

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.updateEmployee',
      payload: { department: 'Engineering' },
      idempotencyKey: 'transaction-8#0',
    })).resolves.toEqual({
      status: 'terminal_failure',
      message: 'Learning employee update requires a resolved target identifier',
    });
  });
});

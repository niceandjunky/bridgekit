// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  initializeDatabase as initializeDatabaseWithContribution,
} from '../../db/database.js';
import {
  EmployeeSchema,
  pollHrEmployees,
  registerPollingProcess,
  createReconciliationProcess,
  registerReconciliationProcess,
  hrEmployeePollingProcess,
  createHrEmployeePollingProcess,
  type PollingProcessRegistry,
} from './processes.js';
import {
  personEmployeeEntityPersistence,
} from './entity-persistence.js';
import {
  getPersonEmployeeRegistry,
} from '../contracts/person-employee.registry.js';

function initializeDatabase(dbPath?: string): Database.Database {
  return initializeDatabaseWithContribution(
    dbPath,
    getPersonEmployeeRegistry(),
    personEmployeeEntityPersistence,
  );
}

function insertReconciliationFixture(
  database: Database.Database,
): void {
  database.prepare(
    'INSERT INTO systems (id, name, type) VALUES (?, ?, ?)',
  ).run('system-hr', 'HR', 'postgres');
  database.prepare(
    'INSERT INTO systems (id, name, type) VALUES (?, ?, ?)',
  ).run('system-learning', 'Learning', 'mysql');
  database.prepare(
    'INSERT INTO entities (id, name, zod_schema) VALUES (?, ?, ?)',
  ).run(
    'entity-employee',
    'Employee',
    JSON.stringify({ type: 'object' }),
  );
}

function insertSyncLog(
  database: Database.Database,
  options: {
    id: string;
    systemId: string;
    externalId: string;
    payload: unknown;
    syncRunId?: string;
    createdAt?: string;
  },
): void {
  database.prepare(`
    INSERT INTO sync_logs (
      id, system_id, entity_id, external_id, identifier,
      payload, sync_run_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
  `).run(
    options.id,
    options.systemId,
    'entity-employee',
    options.externalId,
    options.payload &&
      typeof options.payload === 'object' &&
      'email' in options.payload
      ? String(options.payload.email)
      : null,
    JSON.stringify(options.payload),
    options.syncRunId ?? `run-${options.id}`,
    options.createdAt ?? null,
  );
}

function createEmployeeReconciliationProcess(
  database: Database.Database,
) {
  return createReconciliationProcess({
    appDatabase: database,
    sourceSystemId: 'system-hr',
    targetSystemId: 'system-learning',
    entityId: 'entity-employee',
  }, 5000);
}

describe('polling processes', () => {
  let appDb: Database.Database;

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

  it('rejects a non-positive reconciliation interval', () => {
    expect(() => createReconciliationProcess({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
      matchingRules: {
        fullMatch: ['email'],
        partialMatch: [],
      },
    }, 0)).toThrow('Reconciliation interval must be a positive integer');
  });

  it('registers a reconciliation process with a positive interval', () => {
    const registry: PollingProcessRegistry = new Map();
    const process = createReconciliationProcess({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
      matchingRules: {
        fullMatch: ['email'],
        partialMatch: [],
      },
    }, 5000);

    expect(registerReconciliationProcess(
      registry,
      process,
      10000,
    ).intervalMs).toBe(10000);
    expect(registry.get(process.name)?.intervalMs).toBe(10000);
  });

  it('creates an executable HR polling worker with interval and dependencies', async () => {
    const hrDatabase = {
      prepare: () => ({
        all: () => [{
          id: 'emp-1',
          email: 'jane@example.com',
          first_name: 'Jane',
          last_name: 'Doe',
        }],
      }),
    };
    const process = createHrEmployeePollingProcess({
      appDatabase: appDb,
      hrDatabase,
    }, 5000);

    await process.run();

    expect(process.intervalMs).toBe(5000);
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM sync_logs',
    ).get()).toEqual({ count: 1 });
  });

  it('validates employee identifier fields', () => {
    expect(EmployeeSchema.parse({
      id: 'emp-1',
      email: 'jane@example.com',
    })).toEqual({
      id: 'emp-1',
      email: 'jane@example.com',
    });

    expect(() => EmployeeSchema.parse({ email: 'jane@example.com' }))
      .toThrow();
  });

  it('writes a snapshot and polling run to the APP database', async () => {
    const hrDb = new Database(':memory:');
    hrDb.exec(`
      CREATE TABLE employees (
        id TEXT PRIMARY KEY,
        email TEXT,
        first_name TEXT,
        last_name TEXT
      )
    `);
    hrDb.prepare(`
      INSERT INTO employees (id, email, first_name, last_name)
      VALUES (?, ?, ?, ?)
    `).run('emp-1', 'jane@example.com', 'Jane', 'Doe');

    const syncRunId = randomUUID();
    const result = await pollHrEmployees({
      appDatabase: appDb,
      hrDatabase: hrDb,
      syncRunId,
    });

    expect(result.recordCount).toBe(1);
    expect(appDb.prepare(
      'SELECT external_id, identifier, sync_run_id FROM sync_logs',
    ).get()).toEqual({
      external_id: 'emp-1',
      identifier: 'jane@example.com',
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
        id TEXT PRIMARY KEY,
        email TEXT,
        first_name TEXT,
        last_name TEXT
      )
    `);
    hrDb.prepare(`
      INSERT INTO employees (id, email, first_name, last_name)
      VALUES (?, ?, ?, ?)
    `).run('emp-1', 'jane@example.com', 'Jane', 'Doe');

    const syncRunId = randomUUID();
    await pollHrEmployees({ appDatabase: appDb, hrDatabase: hrDb, syncRunId });
    await pollHrEmployees({ appDatabase: appDb, hrDatabase: hrDb, syncRunId });

    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM sync_logs WHERE sync_run_id = ?',
    ).get(syncRunId)).toEqual({ count: 1 });

    hrDb.close();
  });

  it('archives mappings removed from the latest external snapshot', async () => {
    const hrDb = new Database(':memory:');
    hrDb.exec(`
      CREATE TABLE employees (
        id TEXT PRIMARY KEY,
        email TEXT,
        first_name TEXT,
        last_name TEXT
      )
    `);
    const insertEmployee = hrDb.prepare(`
      INSERT INTO employees (id, email, first_name, last_name)
      VALUES (?, ?, ?, ?)
    `);
    insertEmployee.run('emp-1', 'jane@example.com', 'Jane', 'Doe');
    insertEmployee.run(
      'emp-pending',
      'pending@example.com',
      'Pending',
      'Employee',
    );
    insertEmployee.run(
      'emp-unmapped',
      'unmapped@example.com',
      'Unmapped',
      'Employee',
    );
    await pollHrEmployees({ appDatabase: appDb, hrDatabase: hrDb });
    appDb.replaceMapping(
      'entity-employee',
      'canonical-1',
      'system-hr',
      'emp-1',
    );
    const insertMapping = appDb.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (?, 'entity-employee', 'system-hr', ?, ?, ?)
    `);
    insertMapping.run(
      'mapping-pending',
      'canonical-pending',
      'emp-pending',
      'PENDING_MANUAL_REVIEW',
    );
    insertMapping.run(
      'mapping-unmapped',
      'canonical-unmapped',
      'emp-unmapped',
      'UNMAPPED',
    );

    hrDb.prepare('DELETE FROM employees').run();
    await pollHrEmployees({ appDatabase: appDb, hrDatabase: hrDb });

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
      hrDatabase: {
        prepare: () => ({
          all: () => {
            throw new Error('HR unavailable');
          },
        }),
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
      hrDatabase: {
        prepare: () => ({
          all: () => [{ id: 'emp-1', email: 'jane@example.com' }],
        }),
      },
    })).rejects.toThrow('HR employee polling failed');
  });
});

describe('employee reconciliation process', () => {
  let appDb: Database.Database;

  beforeEach(() => {
    appDb = initializeDatabase(':memory:');
    insertReconciliationFixture(appDb);
  });

  afterEach(() => {
    appDb.close();
  });

  it('maps a unique full match to one canonical identity', async () => {
    insertSyncLog(appDb, {
      id: 'hr-1',
      systemId: 'system-hr',
      externalId: 'hr-employee-1',
      payload: {
        id: 'hr-employee-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-1',
      systemId: 'system-learning',
      externalId: 'learning-user-1',
      payload: {
        id: 'learning-user-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane@example.com',
      },
    });

    await createEmployeeReconciliationProcess(appDb).run();

    const mappings = appDb.prepare(`
      SELECT system_id, internal_id, external_id, state
      FROM mappings
      ORDER BY system_id
    `).all() as Array<{
      system_id: string;
      internal_id: string;
      external_id: string;
      state: string;
    }>;
    expect(mappings).toHaveLength(2);
    expect(mappings.every((mapping) => mapping.state === 'MAPPED')).toBe(true);
    expect(mappings[0].internal_id).toBe(mappings[1].internal_id);
    expect(appDb.prepare(`
      SELECT employees.id, people.first_name, people.last_name, people.email
      FROM employees
      INNER JOIN people ON people.id = employees.person_id
      WHERE employees.id = ?
    `).get(mappings[0].internal_id)).toEqual({
      id: mappings[0].internal_id,
      first_name: 'Jane',
      last_name: 'Doe',
      email: 'jane@example.com',
    });
    expect(appDb.prepare(`
      SELECT reconciliation_state, reconciled_at
      FROM sync_logs
      ORDER BY system_id
    `).all()).toEqual([
      {
        reconciliation_state: 'MAPPED',
        reconciled_at: expect.any(String),
      },
      {
        reconciliation_state: 'MAPPED',
        reconciled_at: expect.any(String),
      },
    ]);
  });

  it('reuses an existing canonical identity from either system', async () => {
    insertSyncLog(appDb, {
      id: 'hr-existing',
      systemId: 'system-hr',
      externalId: 'hr-existing-1',
      payload: {
        id: 'hr-existing-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-existing',
      systemId: 'system-learning',
      externalId: 'learning-existing-1',
      payload: {
        id: 'learning-existing-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane@example.com',
      },
    });
    appDb.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (?, 'entity-employee', 'system-hr', ?, ?, 'MAPPED')
    `).run(
      'mapped-existing',
      'canonical-existing',
      'hr-existing-1',
    );

    await createEmployeeReconciliationProcess(appDb).run();

    expect(appDb.prepare(`
      SELECT system_id, internal_id, state
      FROM mappings
      ORDER BY system_id
    `).all()).toEqual([
      {
        system_id: 'system-hr',
        internal_id: 'canonical-existing',
        state: 'MAPPED',
      },
      {
        system_id: 'system-learning',
        internal_id: 'canonical-existing',
        state: 'MAPPED',
      },
    ]);
  });

  it('reviews conflicts between equally authoritative systems', async () => {
    insertSyncLog(appDb, {
      id: 'hr-authority-conflict',
      systemId: 'system-hr',
      externalId: 'hr-authority-conflict',
      payload: {
        id: 'hr-authority-conflict',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery-hr@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-authority-conflict',
      systemId: 'system-learning',
      externalId: 'learning-authority-conflict',
      payload: {
        id: 'learning-authority-conflict',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery-learning@example.com',
      },
    });

    await createReconciliationProcess({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
      matchingRules: {
        fullMatch: ['firstName', 'lastName'],
        partialMatch: ['email'],
        normalisation: {
          firstName: 'trim-lowercase',
          lastName: 'trim-lowercase',
          email: 'trim-lowercase',
        },
        authoritativeSystems: {
          firstName: ['hr', 'learning'],
          lastName: ['hr', 'learning'],
          email: ['hr', 'learning'],
        },
      },
    }, 5000).run();

    expect(appDb.prepare(`
      SELECT reconciliation_state, COUNT(*) AS count
      FROM sync_logs
      GROUP BY reconciliation_state
    `).all()).toEqual([
      { reconciliation_state: 'PENDING_MANUAL_REVIEW', count: 2 },
    ]);
  });

  it('preserves conflicting mapped identities and requests manual review', async () => {
    insertSyncLog(appDb, {
      id: 'hr-conflict',
      systemId: 'system-hr',
      externalId: 'hr-conflict-1',
      payload: {
        id: 'hr-conflict-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-conflict',
      systemId: 'system-learning',
      externalId: 'learning-conflict-1',
      payload: {
        id: 'learning-conflict-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane@example.com',
      },
    });
    const insertMapping = appDb.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (?, 'entity-employee', ?, ?, ?, 'MAPPED')
    `);
    insertMapping.run(
      'mapped-hr-conflict',
      'system-hr',
      'canonical-hr',
      'hr-conflict-1',
    );
    insertMapping.run(
      'mapped-learning-conflict',
      'system-learning',
      'canonical-learning',
      'learning-conflict-1',
    );

    await createEmployeeReconciliationProcess(appDb).run();

    expect(appDb.prepare(`
      SELECT internal_id, state FROM mappings ORDER BY system_id
    `).all()).toEqual([
      { internal_id: 'canonical-hr', state: 'MAPPED' },
      { internal_id: 'canonical-learning', state: 'MAPPED' },
    ]);
    expect(appDb.prepare(`
      SELECT reconciliation_state, reconciled_at
      FROM sync_logs ORDER BY system_id
    `).all()).toEqual([
      {
        reconciliation_state: 'PENDING_MANUAL_REVIEW',
        reconciled_at: null,
      },
      {
        reconciliation_state: 'PENDING_MANUAL_REVIEW',
        reconciled_at: null,
      },
    ]);
  });

  it('reviews authoritative conflicts without candidate edges', async () => {
    insertSyncLog(appDb, {
      id: 'hr-mapped-authority',
      systemId: 'system-hr',
      externalId: 'hr-mapped-authority',
      payload: {
        id: 'hr-mapped-authority',
        firstName: 'Avery',
        lastName: 'Source',
        email: 'source-authority@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-mapped-authority',
      systemId: 'system-learning',
      externalId: 'learning-mapped-authority',
      payload: {
        id: 'learning-mapped-authority',
        firstName: 'Different',
        lastName: 'Target',
        email: 'target-authority@example.com',
      },
    });
    const insertMapping = appDb.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (?, 'entity-employee', ?, 'canonical-authority', ?, 'MAPPED')
    `);
    insertMapping.run(
      'mapping-hr-authority',
      'system-hr',
      'hr-mapped-authority',
    );
    insertMapping.run(
      'mapping-learning-authority',
      'system-learning',
      'learning-mapped-authority',
    );

    await createReconciliationProcess({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
      matchingRules: {
        fullMatch: ['firstName', 'lastName', 'email'],
        partialMatch: [],
        normalisation: {
          firstName: 'trim-lowercase',
          lastName: 'trim-lowercase',
          email: 'trim-lowercase',
        },
        authoritativeSystems: {
          firstName: ['hr', 'learning'],
          lastName: ['hr', 'learning'],
          email: ['hr', 'learning'],
        },
      },
    }, 5000).run();

    expect(appDb.prepare(`
      SELECT reconciliation_state, COUNT(*) AS count
      FROM sync_logs
      GROUP BY reconciliation_state
    `).all()).toEqual([
      { reconciliation_state: 'PENDING_MANUAL_REVIEW', count: 2 },
    ]);
    expect(appDb.prepare(
      `SELECT COUNT(*) AS count FROM mappings WHERE state = 'MAPPED'`,
    ).get()).toEqual({ count: 2 });
  });

  it('creates pending mappings for a partial candidate', async () => {
    insertSyncLog(appDb, {
      id: 'hr-partial',
      systemId: 'system-hr',
      externalId: 'hr-partial-1',
      payload: {
        id: 'hr-partial-1',
        firstName: 'Janet',
        lastName: 'Doe',
        email: 'shared@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-partial',
      systemId: 'system-learning',
      externalId: 'learning-partial-1',
      payload: {
        id: 'learning-partial-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'shared@example.com',
      },
    });

    await createEmployeeReconciliationProcess(appDb).run();

    const mappings = appDb.prepare(`
      SELECT internal_id, state FROM mappings ORDER BY system_id
    `).all() as Array<{ internal_id: string; state: string }>;
    expect(mappings).toHaveLength(2);
    expect(mappings.every((mapping) =>
      mapping.state === 'PENDING_MANUAL_REVIEW',
    )).toBe(true);
    expect(mappings[0].internal_id).not.toBe(mappings[1].internal_id);
    expect(appDb.prepare(`
      SELECT reconciliation_state, reconciled_at
      FROM sync_logs ORDER BY system_id
    `).all()).toEqual([
      {
        reconciliation_state: 'PENDING_MANUAL_REVIEW',
        reconciled_at: null,
      },
      {
        reconciliation_state: 'PENDING_MANUAL_REVIEW',
        reconciled_at: null,
      },
    ]);
  });

  it('separates previously shared pending identities', async () => {
    insertSyncLog(appDb, {
      id: 'hr-legacy-pending',
      systemId: 'system-hr',
      externalId: 'hr-legacy-pending',
      payload: {
        id: 'hr-legacy-pending',
        firstName: 'Avery',
        lastName: 'Source',
        email: 'legacy-shared@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-legacy-pending',
      systemId: 'system-learning',
      externalId: 'learning-legacy-pending',
      payload: {
        id: 'learning-legacy-pending',
        firstName: 'Avery',
        lastName: 'Target',
        email: 'legacy-shared@example.com',
      },
    });
    const insertMapping = appDb.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (?, 'entity-employee', ?, 'legacy-shared-identity', ?, ?)
    `);
    insertMapping.run(
      'mapping-legacy-hr',
      'system-hr',
      'hr-legacy-pending',
      'PENDING_MANUAL_REVIEW',
    );
    insertMapping.run(
      'mapping-legacy-learning',
      'system-learning',
      'learning-legacy-pending',
      'PENDING_MANUAL_REVIEW',
    );

    await createEmployeeReconciliationProcess(appDb).run();

    const activeMappings = appDb.prepare(`
      SELECT internal_id
      FROM mappings
      WHERE state = 'PENDING_MANUAL_REVIEW'
    `).all() as Array<{ internal_id: string }>;
    expect(activeMappings).toHaveLength(2);
    expect(activeMappings[0].internal_id).not.toBe(
      activeMappings[1].internal_id,
    );
    expect(appDb.prepare(`
      SELECT state, COUNT(*) AS count
      FROM mappings
      WHERE id IN ('mapping-legacy-hr', 'mapping-legacy-learning')
      GROUP BY state
    `).all()).toEqual([{ state: 'ARCHIVED', count: 2 }]);
  });

  it('keeps mixed full and partial candidates pending', async () => {
    insertSyncLog(appDb, {
      id: 'hr-ambiguous',
      systemId: 'system-hr',
      externalId: 'hr-ambiguous-1',
      payload: {
        id: 'hr-ambiguous-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-full',
      systemId: 'system-learning',
      externalId: 'learning-full-1',
      payload: {
        id: 'learning-full-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-partial',
      systemId: 'system-learning',
      externalId: 'learning-partial-1',
      payload: {
        id: 'learning-partial-1',
        firstName: 'Janet',
        lastName: 'Roe',
        email: 'jane@example.com',
      },
    });

    await createEmployeeReconciliationProcess(appDb).run();

    const mappings = appDb.prepare(`
      SELECT internal_id, state FROM mappings
    `).all() as Array<{ internal_id: string; state: string }>;
    expect(mappings).toHaveLength(3);
    expect(mappings.every(
      (mapping) => mapping.state === 'PENDING_MANUAL_REVIEW',
    )).toBe(true);
    expect(new Set(mappings.map((mapping) => mapping.internal_id)).size).toBe(3);
    expect(appDb.prepare(`
      SELECT COUNT(*) AS count FROM sync_logs
      WHERE reconciliation_state = 'PENDING_MANUAL_REVIEW'
        AND reconciled_at IS NULL
    `).get()).toEqual({ count: 3 });
  });

  it('keeps multiply matched external records on separate identities', async () => {
    for (const employee of [
      {
        id: 'hr-ambiguous-a',
        firstName: 'Casey',
        lastName: 'Jones',
        email: 'shared-casey@example.com',
      },
      {
        id: 'hr-ambiguous-b',
        firstName: 'Casey',
        lastName: 'Jones',
        email: 'shared-casey@example.com',
      },
    ]) {
      insertSyncLog(appDb, {
        id: employee.id,
        systemId: 'system-hr',
        externalId: employee.id,
        payload: employee,
      });
    }
    insertSyncLog(appDb, {
      id: 'learning-ambiguous',
      systemId: 'system-learning',
      externalId: 'learning-ambiguous',
      payload: {
        id: 'learning-ambiguous',
        firstName: 'Casey',
        lastName: 'Jones',
        email: 'shared-casey@example.com',
      },
    });

    await createEmployeeReconciliationProcess(appDb).run();

    const mappings = appDb.prepare(`
      SELECT external_id, internal_id, state
      FROM mappings
      ORDER BY external_id
    `).all() as Array<{
      external_id: string;
      internal_id: string;
      state: string;
    }>;
    expect(mappings).toHaveLength(3);
    expect(mappings.map((mapping) => mapping.state)).toEqual([
      'PENDING_MANUAL_REVIEW',
      'PENDING_MANUAL_REVIEW',
      'PENDING_MANUAL_REVIEW',
    ]);
    expect(new Set(mappings.map((mapping) =>
      mapping.internal_id,
    )).size).toBe(3);
    expect(appDb.prepare(`
      SELECT COUNT(*) AS count
      FROM mappings
      INNER JOIN employees ON employees.id = mappings.internal_id
      WHERE mappings.state = 'PENDING_MANUAL_REVIEW'
    `).get()).toEqual({ count: 3 });
  });

  it('records unmatched snapshots as unmapped', async () => {
    insertSyncLog(appDb, {
      id: 'hr-unmatched',
      systemId: 'system-hr',
      externalId: 'hr-unmatched-1',
      payload: {
        id: 'hr-unmatched-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-unmatched',
      systemId: 'system-learning',
      externalId: 'learning-unmatched-1',
      payload: {
        id: 'learning-unmatched-1',
        firstName: 'John',
        lastName: 'Smith',
        email: 'john@example.com',
      },
    });

    await createEmployeeReconciliationProcess(appDb).run();

    expect(appDb.prepare(`
      SELECT state FROM mappings ORDER BY system_id
    `).all()).toEqual([
      { state: 'UNMAPPED' },
      { state: 'UNMAPPED' },
    ]);
    expect(appDb.prepare(`
      SELECT reconciliation_state, reconciled_at
      FROM sync_logs ORDER BY system_id
    `).all()).toEqual([
      {
        reconciliation_state: 'UNMAPPED',
        reconciled_at: null,
      },
      {
        reconciliation_state: 'UNMAPPED',
        reconciled_at: null,
      },
    ]);
  });

  it('archives an unmapped identity superseded by a full match', async () => {
    insertSyncLog(appDb, {
      id: 'hr-unmapped-promotion',
      systemId: 'system-hr',
      externalId: 'hr-unmapped-promotion',
      payload: {
        id: 'hr-unmapped-promotion',
        firstName: 'Morgan',
        lastName: 'Stone',
        email: 'morgan@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-unmapped-original',
      systemId: 'system-learning',
      externalId: 'learning-unmapped-promotion',
      payload: {
        id: 'learning-unmapped-promotion',
        firstName: 'Different',
        lastName: 'Person',
        email: 'different@example.com',
      },
    });
    const process = createEmployeeReconciliationProcess(appDb);
    await process.run();

    insertSyncLog(appDb, {
      id: 'learning-unmapped-latest',
      systemId: 'system-learning',
      externalId: 'learning-unmapped-promotion',
      createdAt: '2099-01-01T00:00:00.000Z',
      payload: {
        id: 'learning-unmapped-promotion',
        firstName: 'Morgan',
        lastName: 'Stone',
        email: 'morgan@example.com',
      },
    });
    await process.run();

    expect(appDb.prepare(`
      SELECT state, archived_at, COUNT(*) AS count
      FROM mappings
      WHERE system_id = 'system-learning'
      GROUP BY state
      ORDER BY state
    `).all()).toEqual([
      { state: 'ARCHIVED', archived_at: expect.any(String), count: 1 },
      { state: 'MAPPED', archived_at: null, count: 1 },
    ]);
  });

  it('reuses unchanged mapped and pending associations on rerun', async () => {
    insertSyncLog(appDb, {
      id: 'hr-mapped-rerun',
      systemId: 'system-hr',
      externalId: 'hr-mapped-rerun-1',
      payload: {
        id: 'hr-mapped-rerun-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'mapped@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-mapped-rerun',
      systemId: 'system-learning',
      externalId: 'learning-mapped-rerun-1',
      payload: {
        id: 'learning-mapped-rerun-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'mapped@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'hr-pending-rerun',
      systemId: 'system-hr',
      externalId: 'hr-pending-rerun-1',
      payload: {
        id: 'hr-pending-rerun-1',
        firstName: 'Janet',
        lastName: 'Doe',
        email: 'pending@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-pending-rerun',
      systemId: 'system-learning',
      externalId: 'learning-pending-rerun-1',
      payload: {
        id: 'learning-pending-rerun-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'pending@example.com',
      },
    });
    const process = createEmployeeReconciliationProcess(appDb);

    await process.run();
    const firstMappings = appDb.prepare(`
      SELECT id, internal_id, state FROM mappings ORDER BY id
    `).all();
    await process.run();

    expect(appDb.prepare(`
      SELECT id, internal_id, state FROM mappings ORDER BY id
    `).all()).toEqual(firstMappings);
    expect(appDb.prepare(`
      SELECT COUNT(*) AS count FROM mappings
    `).get()).toEqual({ count: 4 });
    expect(appDb.prepare(`
      SELECT reconciliation_state, COUNT(*) AS count
      FROM sync_logs
      GROUP BY reconciliation_state
      ORDER BY reconciliation_state
    `).all()).toEqual([
      { reconciliation_state: 'MAPPED', count: 2 },
      { reconciliation_state: 'PENDING_MANUAL_REVIEW', count: 2 },
    ]);
  });

  it('promotes pending mappings and archives superseded candidates', async () => {
    insertSyncLog(appDb, {
      id: 'hr-promotion',
      systemId: 'system-hr',
      externalId: 'hr-promotion-1',
      payload: {
        id: 'hr-promotion-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'shared-promotion@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-a-pending',
      systemId: 'system-learning',
      externalId: 'learning-a',
      payload: {
        id: 'learning-a',
        firstName: 'Janet',
        lastName: 'Doe',
        email: 'shared-promotion@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-b-pending',
      systemId: 'system-learning',
      externalId: 'learning-b',
      payload: {
        id: 'learning-b',
        firstName: 'Jill',
        lastName: 'Doe',
        email: 'shared-promotion@example.com',
      },
    });
    const process = createEmployeeReconciliationProcess(appDb);
    await process.run();
    const originalMappings = appDb.prepare(`
      SELECT external_id, id, internal_id
      FROM mappings
      WHERE external_id IN ('hr-promotion-1', 'learning-a')
      ORDER BY external_id
    `).all();

    insertSyncLog(appDb, {
      id: 'learning-a-full-latest',
      systemId: 'system-learning',
      externalId: 'learning-a',
      createdAt: '2099-01-01T00:00:00.000Z',
      payload: {
        id: 'learning-a',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'shared-promotion@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-b-unmatched-latest',
      systemId: 'system-learning',
      externalId: 'learning-b',
      createdAt: '2099-01-01T00:00:00.000Z',
      payload: {
        id: 'learning-b',
        firstName: 'Jill',
        lastName: 'Roe',
        email: 'different-promotion@example.com',
      },
    });

    await process.run();

    const promotedMappings = appDb.prepare(`
      SELECT external_id, id, internal_id, state
      FROM mappings
      WHERE state = 'MAPPED'
      ORDER BY external_id
    `).all() as Array<{
      external_id: string;
      id: string;
      internal_id: string;
      state: string;
    }>;
    expect(promotedMappings).toEqual([
      {
        external_id: 'hr-promotion-1',
        id: (originalMappings[0] as { id: string }).id,
        internal_id: (originalMappings[0] as { internal_id: string }).internal_id,
        state: 'MAPPED',
      },
      {
        external_id: 'learning-a',
        id: expect.any(String),
        internal_id: (originalMappings[0] as { internal_id: string }).internal_id,
        state: 'MAPPED',
      },
    ]);
    expect(promotedMappings[1].id).not.toBe(
      (originalMappings[1] as { id: string }).id,
    );
    expect(appDb.prepare(`
      SELECT state FROM mappings
      WHERE external_id = 'learning-b'
      ORDER BY state
    `).all()).toEqual([
      { state: 'ARCHIVED' },
      { state: 'UNMAPPED' },
    ]);
  });

  it('rolls back mapping and sync-log outcomes when persistence fails', async () => {
    insertSyncLog(appDb, {
      id: 'hr-rollback',
      systemId: 'system-hr',
      externalId: 'hr-rollback-1',
      payload: {
        id: 'hr-rollback-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'rollback@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-rollback',
      systemId: 'system-learning',
      externalId: 'learning-rollback-1',
      payload: {
        id: 'learning-rollback-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'rollback@example.com',
      },
    });
    appDb.exec(`
      CREATE TRIGGER fail_mapping_insert
      BEFORE INSERT ON mappings
      BEGIN
        SELECT RAISE(ABORT, 'mapping write failed');
      END
    `);

    await expect(
      createEmployeeReconciliationProcess(appDb).run(),
    ).resolves.toBeUndefined();

    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM mappings',
    ).get()).toEqual({ count: 0 });
    expect(appDb.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_logs
      WHERE reconciliation_state = 'UNMAPPED'
        AND reconciled_at IS NULL
    `).get()).toEqual({ count: 2 });
    expect(appDb.prepare(`
      SELECT status, policy_satisfied, status_message
      FROM reconciliation_runs
    `).get()).toEqual({
      status: 'PARTIAL',
      policy_satisfied: 0,
      status_message: 'Reconciliation failed: mapping write failed',
    });
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM people',
    ).get()).toEqual({ count: 0 });
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM employees',
    ).get()).toEqual({ count: 0 });
  });

  it('records satisfied and unsatisfied sync policy outcomes', async () => {
    insertSyncLog(appDb, {
      id: 'hr-policy',
      systemId: 'system-hr',
      externalId: 'hr-policy-1',
      payload: {
        id: 'hr-policy-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane-policy@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-policy',
      systemId: 'system-learning',
      externalId: 'learning-policy-1',
      payload: {
        id: 'learning-policy-1',
        firstName: 'John',
        lastName: 'Smith',
        email: 'john-policy@example.com',
      },
    });

    await createEmployeeReconciliationProcess(appDb).run();
    await createReconciliationProcess({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
      matchingRules: {
        fullMatch: ['firstName', 'lastName', 'email'],
        partialMatch: ['email'],
      },
      syncPolicy: {
        fullCoverage: false,
        exclusive: false,
      },
    }, 5000).run();

    expect(appDb.prepare(`
      SELECT policy_satisfied, status
      FROM reconciliation_runs
      ORDER BY rowid
    `).all()).toEqual([
      { policy_satisfied: 0, status: 'PARTIAL' },
      { policy_satisfied: 1, status: 'PARTIAL' },
    ]);
  });

  it('never demotes or reassigns an existing mapped association', async () => {
    insertSyncLog(appDb, {
      id: 'hr-mapped-preserved',
      systemId: 'system-hr',
      externalId: 'hr-preserved-1',
      payload: {
        id: 'hr-preserved-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'changed-source@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-mapped-preserved',
      systemId: 'system-learning',
      externalId: 'learning-preserved-1',
      payload: {
        id: 'learning-preserved-1',
        firstName: 'Jane',
        lastName: 'Roe',
        email: 'changed-target@example.com',
      },
    });
    const insertMapping = appDb.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (?, 'entity-employee', ?, 'canonical-preserved', ?, 'MAPPED')
    `);
    insertMapping.run(
      'mapping-hr-preserved',
      'system-hr',
      'hr-preserved-1',
    );
    insertMapping.run(
      'mapping-learning-preserved',
      'system-learning',
      'learning-preserved-1',
    );

    await createEmployeeReconciliationProcess(appDb).run();

    expect(appDb.prepare(`
      SELECT id, internal_id, state FROM mappings ORDER BY system_id
    `).all()).toEqual([
      {
        id: 'mapping-hr-preserved',
        internal_id: 'canonical-preserved',
        state: 'MAPPED',
      },
      {
        id: 'mapping-learning-preserved',
        internal_id: 'canonical-preserved',
        state: 'MAPPED',
      },
    ]);
    expect(appDb.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_logs
      WHERE reconciliation_state = 'MAPPED'
        AND reconciled_at IS NOT NULL
    `).get()).toEqual({ count: 2 });
  });

  it('reviews a match that would reuse one system mapping twice', async () => {
    insertSyncLog(appDb, {
      id: 'hr-exclusive',
      systemId: 'system-hr',
      externalId: 'hr-exclusive-1',
      payload: {
        id: 'hr-exclusive-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'exclusive@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-existing-exclusive',
      systemId: 'system-learning',
      externalId: 'learning-existing-1',
      payload: {
        id: 'learning-existing-1',
        firstName: 'Other',
        lastName: 'Person',
        email: 'other@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-candidate-exclusive',
      systemId: 'system-learning',
      externalId: 'learning-candidate-1',
      payload: {
        id: 'learning-candidate-1',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'exclusive@example.com',
      },
    });
    const insertMapping = appDb.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (?, 'entity-employee', ?, 'canonical-exclusive', ?, 'MAPPED')
    `);
    insertMapping.run(
      'mapped-hr-exclusive',
      'system-hr',
      'hr-exclusive-1',
    );
    insertMapping.run(
      'mapped-learning-existing-exclusive',
      'system-learning',
      'learning-existing-1',
    );

    await createEmployeeReconciliationProcess(appDb).run();

    expect(appDb.prepare(`
      SELECT external_id, state FROM mappings
      WHERE system_id = 'system-learning'
      ORDER BY external_id
    `).all()).toEqual([
      {
        external_id: 'learning-candidate-1',
        state: 'PENDING_MANUAL_REVIEW',
      },
      {
        external_id: 'learning-existing-1',
        state: 'MAPPED',
      },
    ]);
    expect(appDb.prepare(`
      SELECT reconciliation_state FROM sync_logs
      WHERE id = 'learning-candidate-exclusive'
    `).get()).toEqual({
      reconciliation_state: 'PENDING_MANUAL_REVIEW',
    });
  });
});

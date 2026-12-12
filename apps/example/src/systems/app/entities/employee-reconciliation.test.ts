// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createSqliteAsyncAppPersistence,
  initializeDatabase as initializeDatabaseWithContribution,
  type DatabaseConnection,
} from '../../../../../../packages/engine/src/persistence/database.js';
import {
  createReconciliationProcess,
  reconcileEmployeeRecords,
  registerReconciliationProcess,
} from './employee-reconciliation.js';
import {
  personEmployeeEntityPersistence,
} from '../entity-persistence.js';
import {
  getPersonEmployeeRegistry,
} from '../../contracts/person-employee.registry.js';
import {
  bridgekitSystemContribution,
} from '../../contribution.js';

async function initializeDatabase(
  dbPath?: string,
): Promise<DatabaseConnection> {
  const database = initializeDatabaseWithContribution(
    dbPath,
    getPersonEmployeeRegistry(),
    personEmployeeEntityPersistence,
    (context) =>
      bridgekitSystemContribution.syncPersistenceContributions!(context),
  );
  await createSqliteAsyncAppPersistence(database).migrate(
    personEmployeeEntityPersistence,
    getPersonEmployeeRegistry(),
  );
  return database;
}

function insertReconciliationFixture(
  database: DatabaseConnection,
): void {
  database.prepare(
    'INSERT OR IGNORE INTO systems (id, name, type) VALUES (?, ?, ?)',
  ).run('system-hr', 'HR', 'postgres');
  database.prepare(
    'INSERT OR IGNORE INTO systems (id, name, type) VALUES (?, ?, ?)',
  ).run('system-learning', 'Learning', 'mysql');
  database.prepare(
    'INSERT OR IGNORE INTO entities (id, name, zod_schema) VALUES (?, ?, ?)',
  ).run(
    'entity-employee',
    'Employee',
    JSON.stringify({ type: 'object' }),
  );
  database.prepare(`
    INSERT INTO polling_runs (
      id, system_id, entity_id, sync_run_id, completed_at, status
    ) VALUES (
      ?, ?, 'entity-employee', ?, CURRENT_TIMESTAMP, 'SUCCESS'
    )
  `).run(
    'fixture-hr-snapshot',
    'system-hr',
    'fixture-hr-sync',
  );
  database.prepare(`
    INSERT INTO polling_runs (
      id, system_id, entity_id, sync_run_id, completed_at, status
    ) VALUES (
      ?, ?, 'entity-employee', ?, CURRENT_TIMESTAMP, 'SUCCESS'
    )
  `).run(
    'fixture-learning-snapshot',
    'system-learning',
    'fixture-learning-sync',
  );
}

async function publishHrSnapshot(
  database: DatabaseConnection,
  snapshotId: string,
  records: ReadonlyArray<{
    externalId: string;
    payload: Record<string, unknown>;
  }>,
): Promise<void> {
  await database.sync.acquirePolling({
    pollingRunId: snapshotId,
    system: { id: 'system-hr', name: 'HR', connectionType: 'postgres' },
    entity: { id: 'entity-employee', name: 'Employee', schema: {} },
    syncRunId: `sync-${snapshotId}`,
    failureName: 'Polling failed',
    emptySnapshotMessage: 'Polling was empty',
    allowEmptySnapshot: true,
    loadRecords: async () => records.map((record, index) => ({
      id: `${snapshotId}-${index}`,
      externalId: record.externalId,
      identifier:
        typeof record.payload.email === 'string'
          ? record.payload.email
          : null,
      mappingExternalIdAliases: [],
      identityProjection: {
        employeeId: record.payload.employeeId,
        email: record.payload.email,
        firstName: record.payload.firstName,
        lastName: record.payload.lastName,
      },
      transferProjection: record.payload,
      sourceRepresentation: record.payload,
      observationMetadata: {},
    })),
  });
}

function insertCanonicalEmployee(
  database: DatabaseConnection,
  internalId: string,
  employeeId = 'fixture-employee',
): void {
  const personId = `${internalId}-person`;
  database.prepare(`
    INSERT INTO people (id, first_name, last_name, email)
    VALUES (?, 'Fixture', 'Employee', 'fixture@example.com')
  `).run(personId);
  database.prepare(`
    INSERT INTO employees (id, person_id, employee_id)
    VALUES (?, ?, ?)
  `).run(internalId, personId, employeeId);
}

function insertSyncLog(
  database: DatabaseConnection,
  options: {
    id: string;
    systemId: string;
    externalId: string;
    payload: unknown;
    syncRunId?: string;
    createdAt?: string;
  },
): void {
  const payload =
    options.systemId === 'system-hr' &&
    options.payload !== null &&
    typeof options.payload === 'object' &&
    'id' in options.payload &&
    typeof options.payload.id === 'string'
      ? { ...options.payload, id: 1 }
      : options.payload;
  const pollingRunId = options.systemId === 'system-hr'
    ? 'fixture-hr-snapshot'
    : 'fixture-learning-snapshot';
  const syncRunId = options.systemId === 'system-hr'
    ? 'fixture-hr-sync'
    : 'fixture-learning-sync';
  database.prepare(`
    DELETE FROM sync_logs
    WHERE polling_run_id = ? AND external_id = ?
  `).run(pollingRunId, options.externalId);
  database.prepare(`
    INSERT INTO sync_logs (
      id, system_id, entity_id, external_id, identifier,
      payload, identity_projection, transfer_projection,
      source_representation, observation_metadata, sync_run_id,
      polling_run_id, created_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP)
    )
  `).run(
    options.id,
    options.systemId,
    'entity-employee',
    options.externalId,
    payload !== null &&
      typeof payload === 'object' &&
      'email' in payload
      ? String(payload.email)
      : null,
    JSON.stringify(payload),
    JSON.stringify(payload),
    JSON.stringify(payload),
    JSON.stringify(payload),
    '{}',
    options.syncRunId ?? syncRunId,
    pollingRunId,
    options.createdAt ?? null,
  );
  database.prepare(`
    UPDATE polling_runs
    SET record_count = (
      SELECT COUNT(*)
      FROM sync_logs
      WHERE polling_run_id = ?
    )
    WHERE id = ?
  `).run(pollingRunId, pollingRunId);
}

function createEmployeeReconciliationProcess(
  database: DatabaseConnection,
) {
  return createReconciliationProcess({
    appDatabase: database,
    sourceSystemId: 'system-hr',
    targetSystemId: 'system-learning',
    entityId: 'entity-employee',
  }, 5000);
}

describe('employee reconciliation process', () => {
  let appDb: DatabaseConnection;

  beforeEach(async () => {
    appDb = await initializeDatabase(':memory:');
    insertReconciliationFixture(appDb);
  });

  afterEach(() => {
    appDb.close();
  });

  it('materializes a complete HR snapshot into durable desired state', async () => {
    await publishHrSnapshot(appDb, 'snapshot-create', [{
      externalId: 'hr-record-1',
      payload: {
        id: 1,
        employeeId: 'EMP-1',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        department: 'Research',
        startDate: '1843-01-01',
      },
    }]);

    await reconcileEmployeeRecords({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
    });

    expect(appDb.prepare(`
      SELECT mappings.external_id, mappings.state, employees.employee_id,
             people.first_name, people.last_name, people.email,
             desired.projection, desired.source_present
      FROM mappings
      INNER JOIN employees ON employees.id = mappings.internal_id
      INNER JOIN people ON people.id = employees.person_id
      INNER JOIN desired_projections AS desired
        ON desired.internal_id = mappings.internal_id
       AND desired.target_system_id = 'system-learning'
      WHERE mappings.system_id = 'system-hr'
    `).get()).toEqual({
      external_id: 'hr-record-1',
      state: 'MAPPED',
      employee_id: 'emp-1',
      first_name: 'Ada',
      last_name: 'Lovelace',
      email: 'ada@example.com',
      projection: JSON.stringify({
        employeeId: 'emp-1',
        email: 'ada@example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
        department: 'Research',
        startDate: '1843-01-01',
        managerId: undefined,
      }),
      source_present: 1,
    });
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM actions',
    ).get()).toEqual({ count: 0 });
  });

  it('persists reconciliation lifecycle through the Sync command module', async () => {
    await publishHrSnapshot(appDb, 'snapshot-command', [{
      externalId: 'hr-record-command',
      payload: {
        id: 1,
        employeeId: 'EMP-COMMAND',
        firstName: 'Command',
        lastName: 'Employee',
        email: 'command@example.com',
      },
    }]);
    const legacyMethods = new Set<PropertyKey>([
      'beginReconciliationRun',
      'completeReconciliationRun',
      'failReconciliationRun',
      'upsertDesiredProjection',
      'markDesiredProjectionsAbsent',
      'upsertReconciliationMapping',
      'replaceReconciliationMapping',
      'archiveSupersededReconciliationMappings',
      'markSyncLogsState',
    ]);
    const commandOnlyDatabase = new Proxy(appDb, {
      get(target, property) {
        if (legacyMethods.has(property)) {
          throw new Error(
            `Legacy reconciliation persistence method ${String(property)} was used`,
          );
        }
        const value = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const result = await reconcileEmployeeRecords({
      appDatabase: commandOnlyDatabase,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
    });

    expect(appDb.prepare(`
      SELECT status, matched_count, policy_satisfied
      FROM reconciliation_runs
      WHERE id = ?
    `).get(result.runId)).toEqual({
      status: 'SUCCESS',
      matched_count: 1,
      policy_satisfied: 1,
    });
  });

  it('updates desired state for the same HR external ID', async () => {
    await publishHrSnapshot(appDb, 'snapshot-initial', [{
      externalId: 'hr-stable-id',
      payload: {
        id: 1,
        employeeId: 'EMP-OLD',
        firstName: 'Ada',
        lastName: 'Byron',
        email: 'ada.old@example.com',
      },
    }]);
    await reconcileEmployeeRecords({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
    });
    const original = appDb.prepare(`
      SELECT internal_id FROM mappings WHERE external_id = 'hr-stable-id'
    `).get() as { internal_id: string };

    await publishHrSnapshot(appDb, 'snapshot-update', [{
      externalId: 'hr-stable-id',
      payload: {
        id: 1,
        employeeId: 'EMP-NEW',
        firstName: 'Augusta Ada',
        lastName: 'Lovelace',
        email: 'ada.new@example.com',
      },
    }]);
    await reconcileEmployeeRecords({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
    });

    expect(appDb.prepare(`
      SELECT employees.id, employees.employee_id, people.first_name,
             people.last_name, people.email, desired.projection
      FROM employees
      INNER JOIN people ON people.id = employees.person_id
      INNER JOIN desired_projections AS desired
        ON desired.internal_id = employees.id
    `).get()).toEqual({
      id: original.internal_id,
      employee_id: 'emp-new',
      first_name: 'Augusta Ada',
      last_name: 'Lovelace',
      email: 'ada.new@example.com',
      projection: JSON.stringify({
        employeeId: 'emp-new',
        email: 'ada.new@example.com',
        firstName: 'Augusta Ada',
        lastName: 'Lovelace',
      }),
    });
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM desired_projections',
    ).get()).toEqual({ count: 1 });
  });

  it('records absence and reactivates the prior identity on reappearance', async () => {
    await publishHrSnapshot(appDb, 'snapshot-present', [{
      externalId: 'hr-returning-id',
      payload: {
        id: 7,
        employeeId: 'EMP-7',
        email: 'returning@example.com',
        firstName: 'Returning',
        lastName: 'Employee',
      },
    }]);
    await reconcileEmployeeRecords({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
    });
    const original = appDb.prepare(`
      SELECT internal_id FROM mappings
      WHERE system_id = 'system-hr' AND external_id = 'hr-returning-id'
    `).get() as { internal_id: string };

    await publishHrSnapshot(appDb, 'snapshot-absent', []);
    await reconcileEmployeeRecords({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
    });

    expect(appDb.prepare(`
      SELECT source_present, projection, polling_run_id
      FROM desired_projections
      WHERE internal_id = ?
    `).get(original.internal_id)).toEqual({
      source_present: 0,
      projection: JSON.stringify({
        employeeId: 'emp-7',
        email: 'returning@example.com',
        firstName: 'Returning',
        lastName: 'Employee',
      }),
      polling_run_id: 'snapshot-absent',
    });
    expect(appDb.prepare(`
      SELECT deleted_at FROM employees WHERE id = ?
    `).get(original.internal_id)).toEqual({ deleted_at: null });

    await publishHrSnapshot(appDb, 'snapshot-reappeared', [{
      externalId: 'hr-returning-id',
      payload: {
        id: 7,
        employeeId: 'EMP-7',
        email: 'returning@example.com',
        firstName: 'Returning',
        lastName: 'Employee',
      },
    }]);
    await reconcileEmployeeRecords({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
    });

    expect(appDb.prepare(`
      SELECT internal_id, state
      FROM mappings
      WHERE system_id = 'system-hr' AND external_id = 'hr-returning-id'
      ORDER BY CASE state WHEN 'MAPPED' THEN 0 ELSE 1 END
      LIMIT 1
    `).get()).toEqual({
      internal_id: original.internal_id,
      state: 'MAPPED',
    });
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM employees',
    ).get()).toEqual({ count: 1 });
  });

  it('rejects incomplete snapshots without materializing source state', async () => {
    appDb.prepare(`
      DELETE FROM polling_runs WHERE id = 'fixture-hr-snapshot'
    `).run();
    appDb.prepare(`
      INSERT INTO polling_runs (id, system_id, entity_id, status)
      VALUES ('snapshot-incomplete', 'system-hr', 'entity-employee', 'RUNNING')
    `).run();

    await expect(reconcileEmployeeRecords({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
    })).rejects.toThrow(
      'Reconciliation requires a complete source snapshot',
    );

    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM employees',
    ).get()).toEqual({ count: 0 });
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM desired_projections',
    ).get()).toEqual({ count: 0 });
    expect(appDb.prepare(`
      SELECT status, status_message
      FROM reconciliation_runs
    `).get()).toEqual({
      status: 'PARTIAL',
      status_message:
        'Reconciliation failed: ' +
        'Reconciliation requires a complete source snapshot',
    });
  });

  it('rolls back source materialization and retries the snapshot atomically', async () => {
    await publishHrSnapshot(appDb, 'snapshot-retry', [{
      externalId: 'hr-retry-id',
      payload: {
        id: 9,
        employeeId: 'EMP-9',
        firstName: 'Retry',
        lastName: 'Employee',
        email: 'retry@example.com',
      },
    }]);
    appDb.exec(`
      CREATE TRIGGER fail_desired_projection_insert
      BEFORE INSERT ON desired_projections
      BEGIN
        SELECT RAISE(ABORT, 'desired projection write failed');
      END
    `);

    await expect(reconcileEmployeeRecords({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
    })).rejects.toThrow('desired projection write failed');

    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM employees',
    ).get()).toEqual({ count: 0 });
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM mappings',
    ).get()).toEqual({ count: 0 });
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM desired_projections',
    ).get()).toEqual({ count: 0 });

    appDb.exec('DROP TRIGGER fail_desired_projection_insert');
    await reconcileEmployeeRecords({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
    });

    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM employees',
    ).get()).toEqual({ count: 1 });
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM mappings',
    ).get()).toEqual({ count: 1 });
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM desired_projections',
    ).get()).toEqual({ count: 1 });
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
    const registry = new Map();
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

  it('ignores blank identity values during snapshot reconciliation', async () => {
    insertSyncLog(appDb, {
      id: 'hr-blank-identity',
      systemId: 'system-hr',
      externalId: 'hr-blank-identity',
      payload: {
        id: 'hr-blank-identity',
        employeeId: '   ',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: ' ',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-blank-identity',
      systemId: 'system-learning',
      externalId: 'learning-blank-identity',
      payload: {
        id: 'learning-blank-identity',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: '',
      },
    });

    await reconcileEmployeeRecords({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
    });

    expect(appDb.prepare(`
      SELECT reconciliation_state, COUNT(*) AS count
      FROM sync_logs
      GROUP BY reconciliation_state
    `).all()).toEqual([
      { reconciliation_state: 'MAPPED', count: 2 },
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
    insertCanonicalEmployee(appDb, 'canonical-existing', 'existing');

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
    insertCanonicalEmployee(appDb, 'canonical-hr', 'hr-conflict');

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
    insertCanonicalEmployee(appDb, 'canonical-authority', 'authority');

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
    insertCanonicalEmployee(
      appDb,
      'legacy-shared-identity',
      'legacy-shared',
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

  it.each([
    [
      'employeeId',
      { employeeId: 'duplicate-1', firstName: 'One', email: 'one@test.com' },
      { employeeId: 'DUPLICATE-1', firstName: 'Two', email: 'two@test.com' },
    ],
    [
      'email',
      { employeeId: 'unique-1', email: 'shared@test.com', firstName: 'One' },
      { employeeId: 'unique-2', email: ' SHARED@test.com ', firstName: 'Two' },
    ],
    [
      'name pair',
      {
        employeeId: 'name-1',
        firstName: ' Ada ',
        lastName: 'LOVELACE',
        email: 'one@test.com',
      },
      {
        employeeId: 'name-2',
        firstName: 'ada',
        lastName: 'lovelace',
        email: 'two@test.com',
      },
    ],
  ])('reviews duplicate %s evidence within a snapshot', async (
    _field,
    first,
    second,
  ) => {
    insertSyncLog(appDb, {
      id: 'hr-duplicate-a',
      systemId: 'system-hr',
      externalId: 'hr-duplicate-a',
      payload: { id: 'hr-duplicate-a', ...first },
    });
    insertSyncLog(appDb, {
      id: 'hr-duplicate-b',
      systemId: 'system-hr',
      externalId: 'hr-duplicate-b',
      payload: { id: 'hr-duplicate-b', ...second },
    });

    await createEmployeeReconciliationProcess(appDb).run();

    expect(appDb.prepare(`
      SELECT state, reconciliation_state, COUNT(*) AS count
      FROM mappings
      INNER JOIN sync_logs
        ON mappings.system_id = sync_logs.system_id
       AND mappings.external_id = sync_logs.external_id
      WHERE mappings.state = 'PENDING_MANUAL_REVIEW'
        AND sync_logs.reconciliation_state = 'PENDING_MANUAL_REVIEW'
      GROUP BY state, reconciliation_state
    `).all()).toEqual([{
      state: 'PENDING_MANUAL_REVIEW',
      reconciliation_state: 'PENDING_MANUAL_REVIEW',
      count: 2,
    }]);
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
      { state: 'MAPPED' },
      { state: 'UNMAPPED' },
    ]);
    expect(appDb.prepare(`
      SELECT reconciliation_state, reconciled_at
      FROM sync_logs ORDER BY system_id
    `).all()).toEqual([
      {
        reconciliation_state: 'MAPPED',
        reconciled_at: expect.any(String),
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
        lastName: 'Roe',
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

  it('reviews conflicts without demoting an existing mapped association', async () => {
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
    insertCanonicalEmployee(appDb, 'canonical-preserved', 'preserved');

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
      WHERE reconciliation_state = 'PENDING_MANUAL_REVIEW'
        AND reconciled_at IS NULL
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
    insertCanonicalEmployee(appDb, 'canonical-exclusive', 'exclusive');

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

  it('retains a pinned mapping when a duplicate row enters the snapshot', async () => {
    const existingEmployee = {
      id: 'learning-existing-duplicate',
      employeeId: 'EMP-100',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
    };
    insertSyncLog(appDb, {
      id: 'hr-pinned-duplicate',
      systemId: 'system-hr',
      externalId: 'hr-pinned-duplicate',
      payload: {
        id: 'hr-pinned-duplicate',
        employeeId: 'emp-100',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-existing-duplicate',
      systemId: 'system-learning',
      externalId: 'learning-existing-duplicate',
      payload: existingEmployee,
    });
    insertSyncLog(appDb, {
      id: 'learning-new-duplicate',
      systemId: 'system-learning',
      externalId: 'learning-new-duplicate',
      payload: {
        ...existingEmployee,
        id: 'learning-new-duplicate',
      },
    });
    appDb.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (?, 'entity-employee', ?, 'canonical-pinned', ?, 'MAPPED')
    `).run(
      'mapping-pinned-learning',
      'system-learning',
      'learning-existing-duplicate',
    );

    await createEmployeeReconciliationProcess(appDb).run();

    expect(appDb.prepare(`
      SELECT external_id, internal_id, state
      FROM mappings
      WHERE system_id = 'system-learning'
      ORDER BY external_id
    `).all()).toEqual([
      {
        external_id: 'learning-existing-duplicate',
        internal_id: 'canonical-pinned',
        state: 'MAPPED',
      },
      {
        external_id: 'learning-new-duplicate',
        internal_id: expect.not.stringMatching('canonical-pinned'),
        state: 'PENDING_MANUAL_REVIEW',
      },
    ]);
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM actions',
    ).get()).toEqual({ count: 0 });
  });

  it('does not migrate a duplicate row onto an existing pinned mapping', async () => {
    insertSyncLog(appDb, {
      id: 'hr-pinned-original',
      systemId: 'system-hr',
      externalId: 'EMP-300',
      payload: {
        id: 'hr-pinned-original',
        employeeId: 'EMP-300',
        firstName: 'Katherine',
        lastName: 'Johnson',
      },
    });
    insertSyncLog(appDb, {
      id: 'hr-pinned-new-duplicate',
      systemId: 'system-hr',
      externalId: 'hr-new-300',
      payload: {
        id: 'hr-pinned-new-duplicate',
        employeeId: 'emp-300',
        firstName: 'Katherine',
        lastName: 'Johnson',
      },
    });
    appDb.prepare(`
      INSERT INTO people (id, first_name, last_name)
      VALUES ('canonical-300-person', 'Katherine', 'Johnson')
    `).run();
    appDb.prepare(`
      INSERT INTO employees (id, person_id, employee_id)
      VALUES ('canonical-300', 'canonical-300-person', 'emp-300')
    `).run();
    appDb.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (
        'mapping-pinned-300',
        'entity-employee',
        'system-hr',
        'canonical-300',
        'EMP-300',
        'MAPPED'
      )
    `).run();

    await reconcileEmployeeRecords({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
    });

    expect(appDb.prepare(`
      SELECT external_id, internal_id, state
      FROM mappings
      WHERE system_id = 'system-hr'
      ORDER BY external_id
    `).all()).toEqual([
      {
        external_id: 'EMP-300',
        internal_id: 'canonical-300',
        state: 'MAPPED',
      },
      {
        external_id: 'hr-new-300',
        internal_id: expect.not.stringMatching('canonical-300'),
        state: 'PENDING_MANUAL_REVIEW',
      },
    ]);
    expect(appDb.prepare(`
      SELECT reconciliation_state, COUNT(*) AS count
      FROM sync_logs
      GROUP BY reconciliation_state
    `).all()).toEqual([
      { reconciliation_state: 'MAPPED', count: 1 },
      { reconciliation_state: 'PENDING_MANUAL_REVIEW', count: 1 },
    ]);
  });

  it('keeps a pinned mapping and reviews conflicting candidate evidence', async () => {
    insertSyncLog(appDb, {
      id: 'hr-pinned-conflict',
      systemId: 'system-hr',
      externalId: 'hr-pinned-conflict',
      payload: {
        id: 'hr-pinned-conflict',
        employeeId: 'EMP-200',
        email: 'source@example.com',
        firstName: 'Grace',
        lastName: 'Hopper',
      },
    });
    insertSyncLog(appDb, {
      id: 'learning-pinned-conflict',
      systemId: 'system-learning',
      externalId: 'learning-pinned-conflict',
      payload: {
        id: 'learning-pinned-conflict',
        employeeId: 'emp-200',
        email: 'target@example.com',
        firstName: 'Grace',
        lastName: 'Hopper',
      },
    });
    appDb.prepare(`
      INSERT INTO people (id, first_name, last_name, email)
      VALUES ('canonical-conflict-person', 'Grace', 'Hopper', 'source@example.com')
    `).run();
    appDb.prepare(`
      INSERT INTO employees (id, person_id, employee_id)
      VALUES ('canonical-conflict', 'canonical-conflict-person', 'emp-200')
    `).run();
    appDb.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (?, 'entity-employee', 'system-hr', 'canonical-conflict', ?, 'MAPPED')
    `).run('mapping-pinned-conflict', 'hr-pinned-conflict');

    await reconcileEmployeeRecords({
      appDatabase: appDb,
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
    });

    expect(appDb.prepare(`
      SELECT system_id, internal_id, state
      FROM mappings
      ORDER BY system_id
    `).all()).toEqual([
      {
        system_id: 'system-hr',
        internal_id: 'canonical-conflict',
        state: 'MAPPED',
      },
      {
        system_id: 'system-learning',
        internal_id: expect.any(String),
        state: 'PENDING_MANUAL_REVIEW',
      },
    ]);
    expect(appDb.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_logs
      WHERE reconciliation_state = 'PENDING_MANUAL_REVIEW'
    `).get()).toEqual({ count: 2 });
    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM actions',
    ).get()).toEqual({ count: 0 });
  });
});

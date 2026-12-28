// SPDX-License-Identifier: Apache-2.0
import { createHrEmployeePollingDriverFixture } from '../../../../test/fixtures/hr-employee-polling-driver.js';
import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSqliteAsyncAppPersistence,
  initializeDatabase as initializeDatabaseWithContribution,
  type DatabaseConnection,
} from '../../../../../../packages/engine/src/persistence/database.js';
import {
  EmployeeSchema,
  pollHrEmployees,
} from './employee-polling.js';
import {
  personEmployeeEntityPersistence,
} from '../../app/entity-persistence.js';
import {
  getPersonEmployeeRegistry,
} from '../../contracts/person-employee.registry.js';
import type {
  EmployeeSnapshotPersistence,
} from '../../app/sync/employee-snapshot.js';
import {
  SqliteHrEmployeePollingDriver,
} from '../../../drivers/sqlite/hr-employee-polling-driver.js';
import {
  coreHrEmployeePollingDriverContribution,
} from '../../../drivers/core/hr-employee-polling-driver.js';
import {
  createPollingDriverRegistry,
} from './polling-driver.js';

async function initializeDatabase(
  dbPath?: string,
): Promise<DatabaseConnection> {
  const database = initializeDatabaseWithContribution(
    dbPath,
    getPersonEmployeeRegistry(),
    personEmployeeEntityPersistence,
  );
  await createSqliteAsyncAppPersistence(database).migrate(
    personEmployeeEntityPersistence,
    getPersonEmployeeRegistry(),
  );
  return database;
}

describe('polling processes', () => {
  let appDb: DatabaseConnection;

  beforeEach(async () => {
    appDb = await initializeDatabase(':memory:');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    appDb.close();
  });

  it('requires a Polling Driver', async () => {
    await expect(pollHrEmployees({
      appDatabase: appDb,
    })).rejects.toThrow('HR polling requires hrPollingDriver');
  });

  it.each(['sqlite', 'api'] as const)(
    'persists the configured snapshot connection type for %s',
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
        hrPollingDriver: createHrEmployeePollingDriverFixture({
          listEmployees: () => [{
            id: 1,
            employeeId: 'employee-1',
            email: 'employee@example.test',
          }],
        }),
        connectionType,
      });

      expect(persistedConnectionType).toBe(connectionType);
    },
  );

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

  it('publishes a complete snapshot through the SQLite Polling Driver', async () => {
    const hrDb = new Database(':memory:');
    try {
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
        INSERT INTO employees (
          id, employee_id, email, first_name, last_name
        ) VALUES (?, ?, ?, ?, ?)
      `).run(1, 'EMP-1', 'jane@example.com', 'Jane', 'Doe');

      const result = await pollHrEmployees({
        appDatabase: appDb,
        hrPollingDriver: new SqliteHrEmployeePollingDriver(hrDb),
      });

      expect(result.recordCount).toBe(1);
      expect(appDb.sync.listLatestSyncLogs(
        'system-hr',
        'entity-employee',
      ).map(({ external_id }) => external_id)).toEqual(['1']);
    } finally {
      hrDb.close();
    }
  });

  it('publishes only a complete Core Polling Driver scan', async () => {
    vi.stubEnv('MOCK_OUTBOUND', 'false');
    vi.stubEnv('HR_CONNECTION_TYPE', 'api');
    vi.stubEnv('HR_API_URL', 'https://tenant.core-software.co.uk/api/v2');
    vi.stubEnv('HR_API_TOKEN', 'fixture-secret');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: [{
          id: 31,
          employee_id: 'EMP-31',
          first_name: 'Core',
          last_name: 'Employee',
          email: 'core@example.test',
        }],
        pagination: {
          page: 1,
          pageSize: 100,
          total: 1,
          totalPages: 1,
        },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: [],
        pagination: {
          page: 1,
          pageSize: 100,
          total: 0,
          totalPages: 0,
        },
      }), { status: 200 })));
    const driver = createPollingDriverRegistry([
      coreHrEmployeePollingDriverContribution,
    ]).resolve({
      system: 'hr',
      connectionType: 'api',
      driverId: 'core-v2',
    });

    const result = await pollHrEmployees({
      appDatabase: appDb,
      hrPollingDriver: driver,
      connectionType: 'api',
    });

    expect(result.recordCount).toBe(1);
    expect(appDb.sync.listLatestSyncLogs(
      'system-hr',
      'entity-employee',
    ).map(({ external_id }) => external_id)).toEqual(['31']);
    const published = appDb.prepare(`
      SELECT source_representation
      FROM sync_logs
    `).get() as { source_representation: string };
    expect(JSON.parse(published.source_representation)).toEqual({
      id: 31,
      employeeId: 'emp-31',
      legacyEmployeeId: 'EMP-31',
      firstName: 'Core',
      lastName: 'Employee',
      email: 'core@example.test',
    });
    expect(appDb.prepare(
      'SELECT status, record_count FROM polling_runs',
    ).get()).toEqual({
      status: 'SUCCESS',
      record_count: 1,
    });
  });

  it('resumes the same Poll Run after a retryable page diagnostic', async () => {
    const syncRunId = 'sync-retryable-page';
    let callCount = 0;
    const retryingDriver = {
      pollPage: async (checkpoint?: unknown) => {
        callCount += 1;
        if (callCount === 1) {
          expect(checkpoint).toBeUndefined();
          return {
            records: [{
              id: 1,
              employeeId: 'EMP-1',
              email: 'first@example.com',
            }],
            nextCheckpoint: { afterId: 1 },
          };
        }
        expect(checkpoint).toEqual({ afterId: 1 });
        return {
          records: [],
          diagnostics: {
            classification: 'retryable' as const,
            reason: 'rate limited',
            retryHintMs: 5_000,
            delaySource: 'server' as const,
          },
        };
      },
    };

    await expect(pollHrEmployees({
      appDatabase: appDb,
      hrPollingDriver: retryingDriver,
      syncRunId,
    })).rejects.toThrow(
      'HR employee polling failed: rate limited',
    );

    const retryRow = appDb.prepare(`
      SELECT id, status, attempt_count, next_attempt_at, diagnostics,
        error_message, checkpoint
      FROM polling_runs
    `).get() as {
      id: string;
      status: string;
      attempt_count: number;
      next_attempt_at: string;
      diagnostics: string;
      error_message: string;
      checkpoint: string;
    };
    expect({
      ...retryRow,
      diagnostics: JSON.parse(retryRow.diagnostics),
      checkpoint: JSON.parse(retryRow.checkpoint),
      next_attempt_at: expect.any(String),
    }).toEqual({
      id: expect.any(String),
      status: 'RUNNING',
      attempt_count: 1,
      next_attempt_at: expect.any(String),
      diagnostics: {
        classification: 'retryable',
        reason: 'rate limited',
        retryHintMs: 5_000,
        delaySource: 'server',
        nextAttemptAt: expect.any(String),
      },
      error_message: 'HR employee polling failed: rate limited',
      checkpoint: { afterId: 1 },
    });
    expect(appDb.prepare(`
      SELECT COUNT(*) AS count FROM polling_pages
    `).get()).toEqual({ count: 1 });
    expect(appDb.prepare(`
      SELECT COUNT(*) AS count FROM sync_logs
    `).get()).toEqual({ count: 0 });

    const earlyDriver = {
      pollPage: async () => {
        throw new Error('Vendor must not be called before the retry deadline');
      },
    };
    await expect(pollHrEmployees({
      appDatabase: appDb,
      hrPollingDriver: earlyDriver,
      syncRunId,
    })).rejects.toThrow(
      'HR employee polling failed: rate limited',
    );
    expect(appDb.prepare(`
      SELECT attempt_count FROM polling_runs
    `).get()).toEqual({ attempt_count: 1 });
    appDb.prepare(`
      UPDATE polling_runs
      SET next_attempt_at = '2000-01-01T00:00:00.000Z'
      WHERE id = ?
    `).run(retryRow.id);

    const resumed = await pollHrEmployees({
      appDatabase: appDb,
      hrPollingDriver: {
        pollPage: async (checkpoint?: unknown) => {
          expect(checkpoint).toEqual({ afterId: 1 });
          return {
            records: [{
              id: 2,
              employeeId: 'EMP-2',
              email: 'second@example.com',
            }],
          };
        },
      },
      syncRunId,
    });

    expect(resumed.pollingRunId).toBe(retryRow.id);
    expect(appDb.prepare(`
      SELECT status, record_count, attempt_count, next_attempt_at,
        diagnostics, error_message
      FROM polling_runs
      WHERE id = ?
    `).get(retryRow.id)).toEqual({
      status: 'SUCCESS',
      record_count: 2,
      attempt_count: 1,
      next_attempt_at: null,
      diagnostics: null,
      error_message: null,
    });
    expect(appDb.sync.listLatestSyncLogs(
      'system-hr',
      'entity-employee',
    ).map(({ external_id }) => external_id)).toEqual(['1', '2']);
  });

  it('writes a snapshot and polling run to the APP database', async () => {
    const hrDb = new Database(':memory:');
    try {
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
        hrPollingDriver: new SqliteHrEmployeePollingDriver(hrDb),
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
    } finally {
      hrDb.close();
    }
  });

  it('persists polling lifecycle through the Sync command module', async () => {
    const legacyMethods = new Set<PropertyKey>([
      'beginPollingRun',
      'completePollingRun',
      'failPollingRun',
    ]);
    const commandOnlyDatabase = new Proxy(appDb, {
      get(target, property) {
        if (legacyMethods.has(property)) {
          throw new Error(`Legacy polling persistence method ${String(property)} was used`);
        }
        const value = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const result = await pollHrEmployees({
      appDatabase: commandOnlyDatabase,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          email: 'jane@example.com',
        }],
      }),
    });

    expect(appDb.prepare(
      'SELECT status, record_count FROM polling_runs WHERE id = ?',
    ).get(result.pollingRunId)).toEqual({
      status: 'SUCCESS',
      record_count: 1,
    });
  });

  it('clamps authoritative Polling retry hints to a 24-hour deadline', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-23T12:00:00.000Z'));

    await expect(pollHrEmployees({
      appDatabase: appDb,
      hrPollingDriver: {
        pollPage: async () => ({
          records: [],
          diagnostics: {
            classification: 'retryable',
            reason: 'vendor requested a long delay',
            retryHintMs: 48 * 60 * 60 * 1000,
            delaySource: 'server',
          },
        }),
      },
      syncRunId: 'sync-clamped-hint',
    })).rejects.toThrow('vendor requested a long delay');

    expect(appDb.prepare(`
      SELECT next_attempt_at, diagnostics
      FROM polling_runs
    `).get()).toEqual({
      next_attempt_at: '2026-12-24T12:00:00.000Z',
      diagnostics: JSON.stringify({
        classification: 'retryable',
        reason: 'vendor requested a long delay',
        retryHintMs: 24 * 60 * 60 * 1000,
        delaySource: 'server',
        nextAttemptAt: '2026-12-24T12:00:00.000Z',
      }),
    });
  });

  it('uses bounded exponential fallback when a retry hint is absent', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-23T12:00:00.000Z'));
    vi.spyOn(Math, 'random').mockReturnValue(1);

    await expect(pollHrEmployees({
      appDatabase: appDb,
      hrPollingDriver: {
        pollPage: async () => ({
          records: [],
          diagnostics: {
            classification: 'retryable',
            reason: 'temporary failure without a hint',
          },
        }),
      },
      syncRunId: 'sync-fallback-hint',
    })).rejects.toThrow('temporary failure without a hint');

    expect(appDb.prepare(`
      SELECT next_attempt_at, diagnostics
      FROM polling_runs
    `).get()).toEqual({
      next_attempt_at: '2026-12-23T12:00:01.200Z',
      diagnostics: JSON.stringify({
        classification: 'retryable',
        reason: 'temporary failure without a hint',
        retryHintMs: 1200,
        delaySource: 'fallback',
        nextAttemptAt: '2026-12-23T12:00:01.200Z',
      }),
    });
  });

  it('returns the authoritative completed Poll Run after an idempotent race', async () => {
    const syncRunId = 'sync-idempotent-race';
    const authoritativePollingRunId = 'polling-authoritative';
    const result = await pollHrEmployees({
      appDatabase: appDb,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => {
          appDb.prepare(`
            INSERT INTO polling_runs (
              id, system_id, entity_id, sync_run_id,
              completed_at, status, record_count
            ) VALUES (?, 'system-hr', 'entity-employee', ?,
              CURRENT_TIMESTAMP, 'SUCCESS', 0)
          `).run(authoritativePollingRunId, syncRunId);
          return [{
            id: 1,
            email: 'jane@example.com',
          }];
        },
      }),
      syncRunId,
      preserveMappings: false,
      allowEmptySnapshot: true,
    });

    expect(result.pollingRunId).toBe(authoritativePollingRunId);
    expect(result.recordCount).toBe(0);
    expect(appDb.prepare(
      'SELECT status FROM polling_runs WHERE id = ?',
    ).get(authoritativePollingRunId)).toEqual({
      status: 'SUCCESS',
    });
  });

  it('publishes one complete snapshot with distinct identity and transfer projections', async () => {
    const hrDb = new Database(':memory:');
    try {
      hrDb.exec(`
        CREATE TABLE employees (
          id INTEGER PRIMARY KEY,
          employee_id TEXT,
          email TEXT,
          first_name TEXT,
          last_name TEXT,
          department TEXT,
          start_date TEXT,
          manager_id INTEGER
        )
      `);
      hrDb.prepare(`
        INSERT INTO employees (
          id, employee_id, email, first_name, last_name,
          department, start_date, manager_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        7,
        ' EMP-7 ',
        'employee@example.com',
        'Test',
        'Employee',
        'Engineering',
        '2026-01-02',
        3,
      );

      await pollHrEmployees({
        appDatabase: appDb,
        hrPollingDriver: new SqliteHrEmployeePollingDriver(hrDb),
      });

      const row = appDb.prepare(`
        SELECT
          external_id,
          polling_run_id,
          identity_projection,
          transfer_projection,
          source_representation,
          observation_metadata,
          p.status
        FROM sync_logs AS l
        JOIN polling_runs AS p ON p.id = l.polling_run_id
      `).get() as {
        external_id: string;
        polling_run_id: string;
        identity_projection: string;
        transfer_projection: string;
        source_representation: string;
        observation_metadata: string;
        status: string;
      };

      expect({
        ...row,
        identity_projection: JSON.parse(row.identity_projection),
        transfer_projection: JSON.parse(row.transfer_projection),
        source_representation: JSON.parse(row.source_representation),
        observation_metadata: JSON.parse(row.observation_metadata),
      }).toEqual({
        external_id: '7',
        polling_run_id: expect.any(String),
        identity_projection: {
          employeeId: 'emp-7',
          email: 'employee@example.com',
          firstName: 'test',
          lastName: 'employee',
        },
        transfer_projection: {
          employeeId: 'emp-7',
          email: 'employee@example.com',
          firstName: 'Test',
          lastName: 'Employee',
          department: 'Engineering',
          startDate: '2026-01-02',
          managerId: 3,
        },
        source_representation: {
          id: 7,
          employeeId: 'emp-7',
          legacyEmployeeId: ' EMP-7 ',
          email: 'employee@example.com',
          firstName: 'Test',
          lastName: 'Employee',
          department: 'Engineering',
          startDate: '2026-01-02',
          managerId: 3,
        },
        observation_metadata: {
          observedAt: expect.any(String),
        },
        status: 'SUCCESS',
      });
    } finally {
      hrDb.close();
    }
  });

  it('does not duplicate sync logs when rerunning the same sync run', async () => {
    const hrDb = new Database(':memory:');
    try {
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
        hrPollingDriver: new SqliteHrEmployeePollingDriver(hrDb),
        syncRunId,
      });
      await pollHrEmployees({
        appDatabase: appDb,
        hrPollingDriver: new SqliteHrEmployeePollingDriver(hrDb),
        syncRunId,
      });

      expect(appDb.prepare(
        'SELECT COUNT(*) AS count FROM sync_logs WHERE sync_run_id = ?',
      ).get(syncRunId)).toEqual({ count: 1 });
      expect(appDb.sync.listLatestSyncLogs(
        'system-hr',
        'entity-employee',
      ).map(({ external_id }) => external_id)).toEqual(['1']);
      expect(appDb.prepare(`
        SELECT COUNT(*) AS count
        FROM polling_runs
        WHERE status = 'SUCCESS'
      `).get()).toEqual({ count: 1 });
    } finally {
      hrDb.close();
    }
  });

  it('fails the complete snapshot when a source record ID is duplicated', async () => {
    await expect(pollHrEmployees({
      appDatabase: appDb,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          { id: 9, employeeId: 'EMP-9', email: 'first@example.com' },
          { id: 9, employeeId: 'EMP-OTHER', email: 'second@example.com' },
        ],
      }),
    })).rejects.toThrow('Duplicate HR Employee source record ID: 9');

    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM sync_logs',
    ).get()).toEqual({ count: 0 });
    expect(appDb.prepare(
      'SELECT record_count, status, error_message FROM polling_runs',
    ).get()).toEqual({
      record_count: 0,
      status: 'FAILED',
      error_message: 'HR employee polling failed: Duplicate HR Employee source record ID: 9',
    });
  });

  it('fails an authoritative empty snapshot unless explicitly allowed', async () => {
    await expect(pollHrEmployees({
      appDatabase: appDb,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [],
      }),
    })).rejects.toThrow(
      'HR employee polling failed: HR Employee snapshot is empty',
    );

    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM sync_logs',
    ).get()).toEqual({ count: 0 });
    expect(appDb.prepare(
      'SELECT record_count, status FROM polling_runs',
    ).get()).toEqual({
      record_count: 0,
      status: 'FAILED',
    });
  });

  it('publishes nothing when a later source page fails', async () => {
    await expect(pollHrEmployees({
      appDatabase: appDb,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: async () => {
          throw new Error('pagination failed on page 2');
        },
      }),
    })).rejects.toThrow(
      'HR employee polling failed: pagination failed on page 2',
    );

    expect(appDb.prepare(
      'SELECT COUNT(*) AS count FROM sync_logs',
    ).get()).toEqual({ count: 0 });
    expect(appDb.prepare(
      'SELECT record_count, status FROM polling_runs',
    ).get()).toEqual({
      record_count: 0,
      status: 'FAILED',
    });
  });

  it('archives mappings removed from the latest external snapshot', async () => {
    const hrDb = new Database(':memory:');
    try {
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
        hrPollingDriver: new SqliteHrEmployeePollingDriver(hrDb),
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
        hrPollingDriver: new SqliteHrEmployeePollingDriver(hrDb),
        allowEmptySnapshot: true,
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
    } finally {
      hrDb.close();
    }
  });

  it('fails and records FAILED when the HR database is unavailable', async () => {
    await expect(pollHrEmployees({
      appDatabase: appDb,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => {
          throw new Error('HR unavailable');
        },
      }),
    })).rejects.toThrow('HR employee polling failed: HR unavailable');

    expect(appDb.prepare(
      'SELECT status, error_message FROM polling_runs',
    ).get()).toEqual({
      status: 'FAILED',
      error_message: 'HR employee polling failed: HR unavailable',
    });
  });

  it('fails clearly when the APP database is unavailable', async () => {
    const closedDatabase = await initializeDatabase(':memory:');
    closedDatabase.close();

    await expect(pollHrEmployees({
      appDatabase: closedDatabase,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [{
          id: 1,
          email: 'jane@example.com',
        }],
      }),
    })).rejects.toThrow('HR employee polling failed');
  });

  it('does not expose collecting Poll Run rows to reconciliation', () => {
    appDb.prepare(`
      INSERT INTO polling_runs (id, system_id, entity_id, status)
      VALUES (
        'polling-run-incomplete',
        'system-hr',
        'entity-employee',
        'RUNNING'
      )
    `).run();
    appDb.prepare(`
      INSERT INTO sync_logs (
        id, system_id, entity_id, external_id, identifier, payload,
        identity_projection, transfer_projection, source_representation,
        observation_metadata, sync_run_id, polling_run_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'sync-log-collecting',
      'system-hr',
      'entity-employee',
      '11',
      'employee@example.com',
      '{}',
      '{}',
      '{}',
      '{"id":11}',
      '{"observedAt":"2026-11-29T00:00:00Z"}',
      'sync-run-incomplete',
      'polling-run-incomplete',
    );

    expect(appDb.sync.listLatestSyncLogs(
      'system-hr',
      'entity-employee',
    )).toEqual([]);
  });

  it('replaces collected rows when the same incomplete run is resumed', async () => {
    const pollingRunId = 'polling-run-resumed';
    appDb.prepare(`
      INSERT INTO polling_runs (id, system_id, entity_id, status)
      VALUES (?, 'system-hr', 'entity-employee', 'RUNNING')
    `).run(pollingRunId);
    appDb.prepare(`
      INSERT INTO sync_logs (
        id, system_id, entity_id, external_id, identifier, payload,
        identity_projection, transfer_projection, source_representation,
        observation_metadata, sync_run_id, polling_run_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'sync-log-stale',
      'system-hr',
      'entity-employee',
      'old-record',
      'old@example.com',
      '{}',
      '{}',
      '{}',
      '{"id":99}',
      '{}',
      'sync-run-resumed',
      pollingRunId,
    );

    await appDb.sync.acquirePolling({
      pollingRunId,
      system: { id: 'system-hr', name: 'HR', connectionType: 'postgres' },
      entity: { id: 'entity-employee', name: 'Employee', schema: {} },
      syncRunId: 'sync-run-resumed',
      failureName: 'Polling failed',
      emptySnapshotMessage: 'Polling was empty',
      loadRecords: async () => [{
        id: 'sync-log-current',
        externalId: '12',
        identifier: 'current@example.com',
        mappingExternalIdAliases: [],
        identityProjection: { email: 'current@example.com' },
        transferProjection: { email: 'current@example.com' },
        sourceRepresentation: { id: 12, email: 'current@example.com' },
        observationMetadata: { observedAt: '2026-11-29T00:00:00Z' },
      }],
    });

    expect(appDb.sync.listLatestSyncLogs(
      'system-hr',
      'entity-employee',
    ).map(({ external_id }) => external_id)).toEqual(['12']);
  });
});


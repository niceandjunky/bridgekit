// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveHrEmployeePollingDriver,
} from './hr-employee-polling-source.js';
import {
  pollHrEmployees,
} from './employee-polling.js';
import {
  createSyncBootstrapRefreshProcess,
  processSyncBootstrap,
} from '../../bootstrap-process.js';
import {
  processSyncClaim,
} from '../../learning/processes/hr-employee-sync.js';
import type {
  AsyncSyncPersistenceConnection,
  SystemConnections,
} from '@niceandjunky/bridgekit-engine';
import {
  openSyncPersistence,
} from '@niceandjunky/bridgekit-engine';
import {
  createDatabaseAdapter as createBaselineDatabaseAdapter,
} from '@niceandjunky/bridgekit-baseline';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import {
  personEmployeeEntityPersistence,
} from '../../app/entity-persistence.js';
import {
  getPersonEmployeeRegistry,
} from '../../contracts/person-employee.registry.js';

const coreConnections: SystemConnections = {
  hr: {
    type: 'api',
    apiUrl: 'https://core.example.test/api/v2',
    apiToken: 'fixture-secret',
  },
};

describe('HR Employee Polling Driver composition', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('rejects Core at admission in Mock Outbound Mode before construction', () => {
    const fetchRequest = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchRequest);

    expect(() => resolveHrEmployeePollingDriver({
      connections: {
        hr: {
          type: 'api',
          apiUrl: 'https://core.example.test/api/v2',
          apiToken: 'fixture-secret',
        },
      },
      databaseSessions: {},
      mockOutbound: true,
    })).toThrow(
      'Core HR polling is unavailable in Mock Outbound Mode',
    );
    expect(fetchRequest).not.toHaveBeenCalled();
  });

  it('returns a ready Driver that maps rows and publishes Engine polling', async () => {
    const acquirePolling = vi.fn(async (input) => {
      const page = await input.loadPage?.();
      expect(page).toMatchObject({
        records: [
          expect.objectContaining({
            externalId: '7',
            transferProjection: {
              employeeId: 'emp-7',
              email: 'seven@example.com',
              firstName: 'Seven',
              lastName: 'Example',
              department: undefined,
              startDate: undefined,
              managerId: undefined,
            },
          }),
        ],
      });
      return {
        kind: 'BEGIN_POLLING',
        occurrenceType: 'POLLING_RUN',
        occurrenceId: 'polling-run',
        state: 'RUNNING',
        revision: 'revision-1',
        recordCount: 1,
      };
    });
    const driver = resolveHrEmployeePollingDriver({
      connections: {
        hr: {
          type: 'sqlite',
          connectionString: ':memory:',
        },
      },
      databaseSessions: {
        hr: {
          dialect: 'sqlite',
          execute: vi.fn(async (sql: string) => ({
            rows: sql.includes('LIMIT 100')
              ? [{
                  id: 7,
                  employee_id: 'EMP-7',
                  email: 'seven@example.com',
                  first_name: 'Seven',
                  last_name: 'Example',
                }]
              : [],
            affectedRows: 1,
          })),
          health: vi.fn(),
          close: vi.fn(),
        } as never,
      },
    });

    await expect(pollHrEmployees({
      appDatabase: {
        sync: {
          acquirePolling,
        },
      },
      hrPollingDriver: driver,
      syncRunId: 'sync-ready-source',
      preserveMappings: true,
    })).resolves.toEqual({
      syncRunId: 'sync-ready-source',
      pollingRunId: 'polling-run',
      recordCount: 1,
      status: 'SUCCESS',
    });
    expect(acquirePolling).toHaveBeenCalledOnce();
  });

  it('publishes a real SQLite Poll Run with complete Sync Logs', async () => {
    const directory = mkdtempSync(
      path.join(tmpdir(), 'bridgekit-template-polling-source-'),
    );
    const appDatabasePath = path.join(directory, 'app.db');
    let appPersistence:
      | Awaited<ReturnType<typeof openSyncPersistence>>
      | undefined;
    let appSession:
      | Awaited<ReturnType<typeof createBaselineDatabaseAdapter>>
      | undefined;
    let hrSession:
      | Awaited<ReturnType<typeof createBaselineDatabaseAdapter>>
      | undefined;
    try {
      appPersistence = await openSyncPersistence({
        driver: 'sqlite',
        connection: appDatabasePath,
        entityPersistence: personEmployeeEntityPersistence,
      },
        getPersonEmployeeRegistry(),
      );
      appSession = await createBaselineDatabaseAdapter({
        type: 'sqlite',
        connectionString: appDatabasePath,
      });
      hrSession = await createBaselineDatabaseAdapter({
        type: 'sqlite',
        connectionString: ':memory:',
      });
      await hrSession.execute(`
        CREATE TABLE employees (
          id INTEGER PRIMARY KEY,
          employee_id TEXT,
          email TEXT,
          first_name TEXT,
          last_name TEXT
        )
      `);
      await hrSession.execute(
        `INSERT INTO employees (
          id, employee_id, email, first_name, last_name
        ) VALUES (?, ?, ?, ?, ?)`,
        [1, 'EMP-1', 'one@example.com', 'One', 'Employee'],
      );
      const driver = resolveHrEmployeePollingDriver({
        connections: {
          hr: {
            type: 'sqlite',
            connectionString: ':memory:',
          },
        },
        databaseSessions: { hr: hrSession },
      });

      const result = await pollHrEmployees({
        appDatabase: { sync: appPersistence },
        hrPollingDriver: driver,
        syncRunId: 'sync-sqlite-composition',
      });

      expect(result).toMatchObject({
        syncRunId: 'sync-sqlite-composition',
        recordCount: 1,
        status: 'SUCCESS',
      });
      expect((await appSession.execute(
        `
        SELECT status, record_count
        FROM polling_runs
        WHERE id = ?
      `,
        [result.pollingRunId],
      )).rows[0]).toEqual({
        status: 'SUCCESS',
        record_count: 1,
      });
      expect((await appSession.execute(`
        SELECT
          external_id,
          identifier,
          sync_run_id,
          polling_run_id,
          reconciliation_state
        FROM sync_logs
      `)).rows[0]).toEqual({
        external_id: '1',
        identifier: 'one@example.com',
        sync_run_id: 'sync-sqlite-composition',
        polling_run_id: result.pollingRunId,
        reconciliation_state: 'UNMAPPED',
      });
    } finally {
      try {
        await hrSession?.close();
      } finally {
        try {
          await appSession?.close();
        } finally {
          try {
            await appPersistence?.close();
          } finally {
            rmSync(directory, { recursive: true, force: true });
          }
        }
      }
    }
  });

  it('constructs Core from the validated System Connection, not environment fallback', async () => {
    vi.stubEnv('HR_API_URL', '');
    vi.stubEnv('HR_API_TOKEN', '');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({
        data: [],
        pagination: {
          page: 1,
          pageSize: 100,
          total: 0,
          totalPages: 0,
        },
      }), { status: 200 }),
    ));

    const driver = resolveHrEmployeePollingDriver({
      connections: {
        hr: {
          type: 'api',
          apiUrl: 'https://core.example.test/api/v2',
          apiToken: 'connection-secret',
        },
      },
      databaseSessions: {},
      mockOutbound: false,
    });

    expect(await driver.pollPage()).toEqual({ records: [] });
    expect(fetch).toHaveBeenCalledWith(
      'https://core.example.test/api/v2/staff_members',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer connection-secret',
        }),
      }),
    );
  });

  it('rejects a non-HR Connection Type without selecting a fallback', () => {
    expect(() => resolveHrEmployeePollingDriver({
      connections: {
        hr: {
          type: 'mysql',
          connectionString:
            'mysql://bridgekit:secret@database.example.test/hr',
          tls: {
            enabled: false,
            rejectUnauthorized: true,
          },
          pool: {
            maxConnections: 5,
            acquisitionTimeoutMs: 5000,
            idleTimeoutMs: 30000,
          },
        },
      },
      databaseSessions: {},
      mockOutbound: false,
    })).toThrow(
      'HR_CONNECTION_TYPE must select either sqlite or api',
    );
  });

  it('rejects Core Bootstrap admission before Poll Run persistence', async () => {
    vi.stubEnv('MOCK_OUTBOUND', 'true');
    const getLatestBootstrapRun = vi.fn();

    await expect(processSyncBootstrap({
      sync: {
        getLatestBootstrapRun,
      },
    } as unknown as AsyncSyncPersistenceConnection, coreConnections))
      .rejects.toThrow(
        'Core HR polling is unavailable in Mock Outbound Mode',
      );
    expect(getLatestBootstrapRun).not.toHaveBeenCalled();
  });

  it('rejects Core source refresh before inspection or I/O', async () => {
    const inspectBootstrap = vi.fn();
    const refresh = createSyncBootstrapRefreshProcess({
      sync: {
        inspectBootstrap,
      },
    } as never, coreConnections, {
      mockOutbound: true,
    });

    await expect(refresh.refresh({
      bootstrapRunId: 'bootstrap-run',
      snapshot: 'source',
    })).rejects.toThrow(
      'Core HR polling is unavailable in Mock Outbound Mode',
    );
    expect(inspectBootstrap).not.toHaveBeenCalled();
  });

  it('rejects Core scheduled reconciliation before persistence', async () => {
    vi.stubEnv('MOCK_OUTBOUND', 'true');
    const acquirePolling = vi.fn();

    await expect(processSyncClaim({
      sync: {
        acquirePolling,
      },
    } as never, coreConnections, {
      id: 'sync-run',
      processName: 'hr-employees-learning',
      triggerId: 'trigger',
    } as never, new AbortController().signal)).rejects.toThrow(
      'Core HR polling is unavailable in Mock Outbound Mode',
    );
    expect(acquirePolling).not.toHaveBeenCalled();
  });
});

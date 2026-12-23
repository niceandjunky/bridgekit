// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveHrEmployeePollingDriver,
} from './hr-employee-polling-source.js';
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

const coreConnections: SystemConnections = {
  hr: {
    type: 'api',
    apiUrl: 'https://core.example.test/api/v2',
    apiToken: 'fixture-secret',
  },
};

describe('HR Employee polling source composition', () => {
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

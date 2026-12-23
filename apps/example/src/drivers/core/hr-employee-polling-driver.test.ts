// SPDX-License-Identifier: Apache-2.0
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  coreHrEmployeePollingDriverContribution,
} from '../../index.js';
import {
  createPollingDriverRegistry,
} from '../../systems/hr/sync/polling-driver.js';
import * as coreModule from './hr-employee-polling-driver.js';

describe('Core HR Employee Polling Driver contribution', () => {
  beforeEach(() => {
    vi.stubEnv('MOCK_OUTBOUND', 'false');
    vi.stubEnv('HR_CONNECTION_TYPE', 'api');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('acquires an eventual keyset scan through an empty terminal probe', async () => {
    vi.stubEnv('HR_API_URL', 'https://tenant.core-software.co.uk/api/v2/');
    vi.stubEnv('HR_API_TOKEN', 'fixture-secret');
    const fetchRequest = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        data: [
          {
            id: 7,
            employee_id: 42,
            first_name: ' Jane ',
            last_name: ' Doe ',
            email: ' jane@example.test ',
            ignored: 'forward-compatible',
          },
          {
            id: 8,
            employee_id: null,
            first_name: null,
            last_name: null,
            email: null,
          },
        ],
        pagination: {
          page: 1,
          pageSize: 100,
          total: 2,
          totalPages: 1,
        },
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: [{
          id: 9,
          employee_id: 'EMP-9',
          first_name: 'John',
          last_name: 'Smith',
          email: 'john@example.test',
        }],
        pagination: {
          page: 1,
          pageSize: 100,
          total: 1,
          totalPages: 1,
        },
        ignored: true,
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: [],
        pagination: {
          page: 1,
          pageSize: 100,
          total: 0,
          totalPages: 0,
        },
      }));
    vi.stubGlobal('fetch', fetchRequest);
    const registry = createPollingDriverRegistry([
      coreHrEmployeePollingDriverContribution,
    ]);
    const driver = registry.resolve({
      system: 'hr',
      connectionType: 'api',
      driverId: 'core-v2',
    });

    const first = await driver.pollPage();
    const second = await driver.pollPage(first.nextCheckpoint);
    const terminal = await driver.pollPage(second.nextCheckpoint);

    expect(first.records).toEqual([
      {
        id: 7,
        employeeId: '42',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane@example.test',
      },
      { id: 8 },
    ]);
    expect(second.records).toEqual([{
      id: 9,
      employeeId: 'EMP-9',
      firstName: 'John',
      lastName: 'Smith',
      email: 'john@example.test',
    }]);
    expect(terminal).toEqual({ records: [] });
    expect(fetchRequest).toHaveBeenCalledTimes(3);
    expect(fetchRequest).toHaveBeenNthCalledWith(
      1,
      'https://tenant.core-software.co.uk/api/v2/staff_members',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer fixture-secret',
        },
        body: JSON.stringify({
          page: 1,
          pageSize: 100,
          ordering: {
            field: 'id',
            order: 'asc',
          },
        }),
      }),
    );
    expect(fetchRequest).toHaveBeenNthCalledWith(
      2,
      'https://tenant.core-software.co.uk/api/v2/staff_members',
      expect.objectContaining({
        body: JSON.stringify({
          page: 1,
          pageSize: 100,
          ordering: {
            field: 'id',
            order: 'asc',
          },
          filters: [{
            field: 'id',
            filter: 'GREATER_THAN',
            value: '8',
          }],
        }),
      }),
    );
    expect(fetchRequest).toHaveBeenNthCalledWith(
      3,
      'https://tenant.core-software.co.uk/api/v2/staff_members',
      expect.objectContaining({
        body: JSON.stringify({
          page: 1,
          pageSize: 100,
          ordering: {
            field: 'id',
            order: 'asc',
          },
          filters: [{
            field: 'id',
            filter: 'GREATER_THAN',
            value: '9',
          }],
        }),
      }),
    );
  });

  it.each([
    [408, undefined],
    [429, 7_000],
    [503, undefined],
  ])(
    'returns safe retry diagnostics for HTTP %s',
    async (httpStatus, retryHintMs) => {
      vi.stubEnv('HR_API_URL', 'https://tenant.core-software.co.uk/api/v2');
      vi.stubEnv('HR_API_TOKEN', 'fixture-secret');
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse(
          { error: { message: 'fixture-secret response body' } },
          httpStatus,
          httpStatus === 429 ? { 'Retry-After': '7' } : {},
        ),
      ));
      const driver = createPollingDriverRegistry([
        coreHrEmployeePollingDriverContribution,
      ]).resolve({
        system: 'hr',
        connectionType: 'api',
        driverId: 'core-v2',
      });

      const page = await driver.pollPage();

      expect(page.records).toEqual([]);
      expect(page.diagnostics).toEqual({
        classification: 'retryable',
        httpStatus,
        reason: `Core request failed with HTTP ${httpStatus}`,
        ...(retryHintMs === undefined ? {} : {
          retryHintMs,
          delaySource: 'server',
        }),
      });
      expect(JSON.stringify(page.diagnostics)).not.toContain('fixture-secret');
      expect(JSON.stringify(page.diagnostics)).not.toContain('response body');
    },
  );

  it('returns safe retry diagnostics for an ambiguous transport failure', async () => {
    vi.stubEnv('HR_API_URL', 'https://tenant.core-software.co.uk/api/v2');
    vi.stubEnv('HR_API_TOKEN', 'fixture-secret');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(
      new Error('fixture-secret socket failure'),
    ));
    const driver = createPollingDriverRegistry([
      coreHrEmployeePollingDriverContribution,
    ]).resolve({
      system: 'hr',
      connectionType: 'api',
      driverId: 'core-v2',
    });

    const page = await driver.pollPage();

    expect(page).toEqual({
      records: [],
      diagnostics: {
        classification: 'retryable',
        reason: 'Core request failed before receiving a response',
      },
    });
    expect(JSON.stringify(page)).not.toContain('fixture-secret');
  });

  it('keeps the Core implementation private behind one contribution', () => {
    expect(Object.keys(coreModule)).toEqual([
      'coreHrEmployeePollingDriverContribution',
    ]);
  });

  it('rejects Core construction in mock outbound mode without a fixture context', () => {
    vi.stubEnv('HR_API_URL', 'https://tenant.core-software.co.uk/api/v2');
    vi.stubEnv('HR_API_TOKEN', 'fixture-secret');
    vi.stubEnv('MOCK_OUTBOUND', 'true');
    const fetchRequest = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchRequest);
    const registry = createPollingDriverRegistry([
      coreHrEmployeePollingDriverContribution,
    ]);

    expect(() => registry.resolve({
      system: 'hr',
      connectionType: 'api',
      driverId: 'core-v2',
    })).toThrow(
      'Core HR polling is unavailable in mock outbound mode',
    );
    expect(fetchRequest).not.toHaveBeenCalled();
  });

  it('does not infer Core from populated API variables without selection', () => {
    vi.stubEnv('HR_CONNECTION_TYPE', '');
    vi.stubEnv('HR_API_URL', 'https://tenant.core-software.co.uk/api/v2');
    vi.stubEnv('HR_API_TOKEN', 'fixture-secret');
    const registry = createPollingDriverRegistry([
      coreHrEmployeePollingDriverContribution,
    ]);

    expect(() => registry.resolve({
      system: 'hr',
      connectionType: 'api',
      driverId: 'core-v2',
    })).toThrow(
      'HR_CONNECTION_TYPE must select api for Core HR polling',
    );
  });

  it.each([400, 401, 404])(
    'returns terminal diagnostics for HTTP %s',
    async (httpStatus) => {
      vi.stubEnv('HR_API_URL', 'https://tenant.core-software.co.uk/api/v2');
      vi.stubEnv('HR_API_TOKEN', 'fixture-secret');
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({ error: 'not retryable' }, httpStatus),
      ));
      const driver = createPollingDriverRegistry([
        coreHrEmployeePollingDriverContribution,
      ]).resolve({
        system: 'hr',
        connectionType: 'api',
        driverId: 'core-v2',
      });

      expect(await driver.pollPage()).toEqual({
        records: [],
        diagnostics: {
          classification: 'terminal',
          httpStatus,
          reason: `Core request failed with HTTP ${httpStatus}`,
        },
      });
    },
  );

  it('does not complete a scan at the 100-record page limit', async () => {
    vi.stubEnv('HR_API_URL', 'https://tenant.core-software.co.uk/api/v2');
    vi.stubEnv('HR_API_TOKEN', 'fixture-secret');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: Array.from({ length: 100 }, (_, index) => ({
          id: index + 1,
          employee_id: null,
          first_name: null,
          last_name: null,
          email: null,
        })),
        pagination: {
          page: 1,
          pageSize: 100,
          total: 100,
          totalPages: 1,
        },
      }),
    ));
    const driver = createPollingDriverRegistry([
      coreHrEmployeePollingDriverContribution,
    ]).resolve({
      system: 'hr',
      connectionType: 'api',
      driverId: 'core-v2',
    });

    const page = await driver.pollPage();

    expect(page.records).toHaveLength(100);
    expect(page.nextCheckpoint).toEqual(expect.any(String));
  });

  it('rejects a page above the 100-record limit', async () => {
    vi.stubEnv('HR_API_URL', 'https://tenant.core-software.co.uk/api/v2');
    vi.stubEnv('HR_API_TOKEN', 'fixture-secret');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: Array.from({ length: 101 }, (_, index) => ({
          id: index + 1,
          employee_id: null,
          first_name: null,
          last_name: null,
          email: null,
        })),
        pagination: {
          page: 1,
          pageSize: 100,
          total: 101,
          totalPages: 2,
        },
      }),
    ));
    const driver = createPollingDriverRegistry([
      coreHrEmployeePollingDriverContribution,
    ]).resolve({
      system: 'hr',
      connectionType: 'api',
      driverId: 'core-v2',
    });

    expect(await driver.pollPage()).toEqual({
      records: [],
      diagnostics: {
        classification: 'terminal',
        httpStatus: 200,
        reason: 'Core response schema is invalid',
      },
    });
  });

  it.each([
    [
      'an invalid envelope',
      {
        data: [],
        pagination: {
          page: 2,
          pageSize: 100,
          total: 0,
          totalPages: 0,
        },
      },
      'Core response schema is invalid',
    ],
    [
      'a blank employee field',
      {
        data: [{
          id: 1,
          employee_id: null,
          first_name: ' ',
          last_name: null,
          email: null,
        }],
        pagination: {
          page: 1,
          pageSize: 100,
          total: 1,
          totalPages: 1,
        },
      },
      'Core response schema is invalid',
    ],
    [
      'out-of-order records',
      {
        data: [
          {
            id: 2,
            employee_id: null,
            first_name: null,
            last_name: null,
            email: null,
          },
          {
            id: 1,
            employee_id: null,
            first_name: null,
            last_name: null,
            email: null,
          },
        ],
        pagination: {
          page: 1,
          pageSize: 100,
          total: 2,
          totalPages: 1,
        },
      },
      'Core page integrity is invalid',
    ],
  ])('returns terminal diagnostics for %s', async (
    _name,
    body,
    reason,
  ) => {
    vi.stubEnv('HR_API_URL', 'https://tenant.core-software.co.uk/api/v2');
    vi.stubEnv('HR_API_TOKEN', 'fixture-secret');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(body),
    ));
    const driver = createPollingDriverRegistry([
      coreHrEmployeePollingDriverContribution,
    ]).resolve({
      system: 'hr',
      connectionType: 'api',
      driverId: 'core-v2',
    });

    expect(await driver.pollPage()).toEqual({
      records: [],
      diagnostics: {
        classification: 'terminal',
        httpStatus: 200,
        reason,
      },
    });
  });

  it('rejects an invalid checkpoint without making a request', async () => {
    vi.stubEnv('HR_API_URL', 'https://tenant.core-software.co.uk/api/v2');
    vi.stubEnv('HR_API_TOKEN', 'fixture-secret');
    const fetchRequest = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchRequest);
    const driver = createPollingDriverRegistry([
      coreHrEmployeePollingDriverContribution,
    ]).resolve({
      system: 'hr',
      connectionType: 'api',
      driverId: 'core-v2',
    });

    expect(await driver.pollPage({ afterId: 7 })).toEqual({
      records: [],
      diagnostics: {
        classification: 'terminal',
        reason: 'Core checkpoint is invalid',
      },
    });
    expect(fetchRequest).not.toHaveBeenCalled();
  });

  it('rejects continuation data that does not exceed the checkpoint', async () => {
    vi.stubEnv('HR_API_URL', 'https://tenant.core-software.co.uk/api/v2');
    vi.stubEnv('HR_API_TOKEN', 'fixture-secret');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        data: [{
          id: 7,
          employee_id: null,
          first_name: null,
          last_name: null,
          email: null,
        }],
        pagination: {
          page: 1,
          pageSize: 100,
          total: 1,
          totalPages: 1,
        },
      }))
      .mockResolvedValueOnce(jsonResponse({
        data: [{
          id: 7,
          employee_id: null,
          first_name: null,
          last_name: null,
          email: null,
        }],
        pagination: {
          page: 1,
          pageSize: 100,
          total: 1,
          totalPages: 1,
        },
      })));
    const driver = createPollingDriverRegistry([
      coreHrEmployeePollingDriverContribution,
    ]).resolve({
      system: 'hr',
      connectionType: 'api',
      driverId: 'core-v2',
    });

    const first = await driver.pollPage();
    expect(await driver.pollPage(first.nextCheckpoint)).toEqual({
      records: [],
      diagnostics: {
        classification: 'terminal',
        httpStatus: 200,
        reason: 'Core page integrity is invalid',
      },
    });
  });
});

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Readonly<Record<string, string>> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}

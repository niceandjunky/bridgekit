// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import {
  HttpLearningClient,
  LearningApiDriver,
} from './learning-client.js';
import { oauthAuthentication } from '@niceandjunky/bridgekit-baseline';

describe('HttpLearningClient', () => {
  it('rejects operations outside its Employee contract', async () => {
    const fetch = vi.fn();
    const driver = new LearningApiDriver({
      baseUrl: 'https://learning.example.test/api',
      token: 'secret',
      fetch,
    });

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'host.provisionMember',
      payload: { memberId: 'member-42' },
      idempotencyKey: 'transaction-1#0',
    })).resolves.toEqual({
      status: 'terminal_failure',
      message: 'Unsupported Learning operation host.provisionMember',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('normalizes a successful create into an Action Delivery outcome', async () => {
    const driver = new LearningApiDriver({
      baseUrl: 'https://learning.example.test/api',
      token: 'secret',
      mockOutbound: false,
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        JSON.stringify({ id: 'learning-42' }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      )),
    });

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.createEmployee',
      payload: { employeeId: 'employee-42' },
      idempotencyKey: 'transaction-1#0',
    })).resolves.toEqual({
      status: 'success',
      externalId: 'learning-42',
      transportMetadata: {
        transport: 'http',
        httpStatus: 201,
        body: { id: 'learning-42' },
      },
    });
  });

  it('classifies HTTP failures and ambiguous network failures', async () => {
    const responses = [
      new Response('invalid employee', { status: 422 }),
      new Response('temporarily unavailable', { status: 503 }),
    ];
    const fetchRequest = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(responses[0]!)
      .mockResolvedValueOnce(responses[1]!)
      .mockRejectedValueOnce(new Error('connection closed after request'));
    const driver = new LearningApiDriver({
      baseUrl: 'https://learning.example.test/api',
      token: 'secret',
      mockOutbound: false,
      fetch: fetchRequest,
    });
    const request = {
      targetSystem: 'learning',
      operation: 'learning.createEmployee' as const,
      payload: { employeeId: 'employee-42' },
      idempotencyKey: 'transaction-1#0',
    };

    await expect(driver.deliver(request)).resolves.toEqual({
      status: 'terminal_failure',
      message: 'target responded with HTTP 422',
      transportMetadata: {
        transport: 'http',
        httpStatus: 422,
        body: 'invalid employee',
      },
    });
    await expect(driver.deliver(request)).resolves.toEqual({
      status: 'retryable_failure',
      message: 'target responded with HTTP 503',
      transportMetadata: {
        transport: 'http',
        httpStatus: 503,
        body: 'temporarily unavailable',
      },
    });
    await expect(driver.deliver(request)).resolves.toEqual({
      status: 'retryable_failure',
      ambiguous: true,
      message: 'connection closed after request',
    });
  });

  it('classifies a rate limit response as retryable with its hint', async () => {
    const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      'rate limited',
      { status: 429, headers: { 'Retry-After': '30' } },
    ));
    const driver = new LearningApiDriver({
      baseUrl: 'https://learning.example.test/api',
      token: 'secret',
      mockOutbound: false,
      fetch: fetchRequest,
    });

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.createEmployee',
      payload: { employeeId: 'employee-42' },
      idempotencyKey: 'transaction-1#0',
    })).resolves.toEqual({
      status: 'retryable_failure',
      message: 'target responded with HTTP 429',
      retryHint: { retryAfterMs: 30_000 },
      transportMetadata: {
        transport: 'http',
        httpStatus: 429,
        body: 'rate limited',
      },
    });
  });

  it('uses injected OAuth authentication and returns a rate-limit hint once', async () => {
    const getAccessToken = vi.fn().mockResolvedValue('oauth-access-token');
    const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      'temporarily unavailable',
      {
        status: 503,
        headers: { 'Retry-After': '60' },
      },
    ));
    const driver = new LearningApiDriver({
      baseUrl: 'https://learning.example.test/api',
      authentication: oauthAuthentication({ getAccessToken }),
      mockOutbound: false,
      fetch: fetchRequest,
    });

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.createEmployee',
      payload: { employeeId: 'employee-42' },
      idempotencyKey: 'transaction-1#0',
    })).resolves.toEqual({
      status: 'retryable_failure',
      message: 'target responded with HTTP 503',
      retryHint: { retryAfterMs: 60_000 },
      transportMetadata: {
        transport: 'http',
        httpStatus: 503,
        body: 'temporarily unavailable',
      },
    });
    expect(fetchRequest).toHaveBeenCalledOnce();
    expect(fetchRequest).toHaveBeenCalledWith(
      'https://learning.example.test/api/employees',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer oauth-access-token',
        }),
      }),
    );
  });

  it('keeps vendor-specific endpoints, headers, and envelopes overrideable', async () => {
    const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      '{"employee":{"identifier":"learning-42"}}',
      { status: 201 },
    ));
    const driver = new LearningApiDriver({
      baseUrl: 'https://learning.example.test',
      token: 'secret',
      createEmployeePath: '/v2/people',
      extractExternalId: (body) => (
        body as { employee: { identifier: string } }
      ).employee.identifier,
      prepareRequest: (request) => ({
        ...request,
        headers: {
          ...request.headers,
          'X-Learning-Schema': 'v2',
        },
      }),
      mockOutbound: false,
      fetch: fetchRequest,
    });

    await expect(driver.createEmployee(
      { employeeId: 'employee-42' },
      'transaction-1#0',
    )).resolves.toEqual({
      httpStatus: 201,
      body: { employee: { identifier: 'learning-42' } },
      externalId: 'learning-42',
    });
    expect(fetchRequest).toHaveBeenCalledWith(
      'https://learning.example.test/v2/people',
      expect.objectContaining({
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': 'transaction-1#0',
          'X-Learning-Schema': 'v2',
          Authorization: 'Bearer secret',
        },
      }),
    );
  });

  it('creates an employee with the stable idempotency key', async () => {
    const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ id: 'learning-42' }),
      { status: 201, headers: { 'Content-Type': 'application/json' } },
    ));
    const client = new HttpLearningClient({
      baseUrl: 'https://learning.example.test/api',
      token: 'secret',
      mockOutbound: false,
      fetch: fetchRequest,
    });

    const result = await client.createEmployee(
      { employeeId: 'employee-42', firstName: 'Avery' },
      'transaction-1#0',
    );

    expect(fetchRequest).toHaveBeenCalledOnce();
    expect(fetchRequest).toHaveBeenCalledWith(
      'https://learning.example.test/api/employees',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Authorization': 'Bearer secret',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'transaction-1#0',
        },
        body: JSON.stringify({ employeeId: 'employee-42', firstName: 'Avery' }),
      }),
    );
    expect(result).toEqual({
      httpStatus: 201,
      body: { id: 'learning-42' },
      externalId: 'learning-42',
    });
  });

  it('updates an employee at the resolved Learning ID with the stable idempotency key', async () => {
    const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ ok: true }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));
    const client = new HttpLearningClient({
      baseUrl: 'https://learning.example.test/api',
      token: 'secret',
      mockOutbound: false,
      fetch: fetchRequest,
    });

    const result = await client.updateEmployee(
      'learning-42',
      { firstName: 'Avery', managerId: 'learning-manager-9' },
      'transaction-1#0',
    );

    expect(fetchRequest).toHaveBeenCalledOnce();
    expect(fetchRequest).toHaveBeenCalledWith(
      'https://learning.example.test/api/employees/learning-42',
      expect.objectContaining({
        method: 'PATCH',
        headers: {
          'Authorization': 'Bearer secret',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'transaction-1#0',
        },
        body: JSON.stringify({
          firstName: 'Avery',
          managerId: 'learning-manager-9',
        }),
      }),
    );
    expect(result).toEqual({
      httpStatus: 200,
      body: { ok: true },
    });
  });

  it('deactivates an employee at the resolved Learning ID with the stable idempotency key', async () => {
    const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ active: false }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));
    const client = new HttpLearningClient({
      baseUrl: 'https://learning.example.test/api',
      token: 'secret',
      mockOutbound: false,
      fetch: fetchRequest,
    });

    const result = await client.deactivateEmployee(
      'learning-42',
      'transaction-1#0',
    );

    expect(fetchRequest).toHaveBeenCalledOnce();
    expect(fetchRequest).toHaveBeenCalledWith(
      'https://learning.example.test/api/employees/learning-42',
      expect.objectContaining({
        method: 'PATCH',
        headers: {
          'Authorization': 'Bearer secret',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'transaction-1#0',
        },
        body: JSON.stringify({ active: false }),
      }),
    );
    expect(result).toEqual({
      httpStatus: 200,
      body: { active: false },
    });
  });

  it('uses separate vendor endpoint overrides for update and deactivation', async () => {
    const fetchRequest = vi.fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    const client = new HttpLearningClient({
      baseUrl: 'https://learning.example.test/api',
      token: 'secret',
      mockOutbound: false,
      fetch: fetchRequest,
      updateEmployeePath: (employeeId) => `/people/${employeeId}/profile`,
      deactivateEmployeePath: (employeeId) => `/people/${employeeId}/deactivate`,
    });

    await client.updateEmployee(
      'learning-42',
      { firstName: 'Avery' },
      'transaction-update#0',
    );
    await client.deactivateEmployee(
      'learning-42',
      'transaction-deactivate#0',
    );

    expect(fetchRequest).toHaveBeenNthCalledWith(
      1,
      'https://learning.example.test/api/people/learning-42/profile',
      expect.objectContaining({ method: 'PATCH' }),
    );
    expect(fetchRequest).toHaveBeenNthCalledWith(
      2,
      'https://learning.example.test/api/people/learning-42/deactivate',
      expect.objectContaining({ method: 'PATCH' }),
    );
  });

  it('treats an already-missing deactivation target as an idempotent success', async () => {
    const client = new HttpLearningClient({
      baseUrl: 'https://learning.example.test/api',
      token: 'secret',
      mockOutbound: false,
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        'employee not found',
        { status: 404 },
      )),
    });

    await expect(client.deliver({
      targetSystem: 'learning',
      operation: 'learning.deactivateEmployee',
      targetId: 'learning-42',
      payload: {},
      idempotencyKey: 'transaction-1#0',
    })).resolves.toEqual({
      status: 'success',
      transportMetadata: {
        transport: 'http',
        httpStatus: 404,
        body: 'employee not found',
      },
    });
  });

  it.each([
    {
      httpStatus: 422,
      status: 'terminal_failure',
    },
    {
      httpStatus: 503,
      status: 'retryable_failure',
    },
  ] as const)(
    'classifies deactivation HTTP $httpStatus as $status',
    async ({ httpStatus, status }) => {
      const client = new HttpLearningClient({
        baseUrl: 'https://learning.example.test/api',
        token: 'secret',
        mockOutbound: false,
        fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(
          'employee delivery failed',
          { status: httpStatus },
        )),
      });

      await expect(client.deliver({
        targetSystem: 'learning',
        operation: 'learning.deactivateEmployee',
        targetId: 'learning-42',
        payload: {},
        idempotencyKey: 'transaction-1#0',
      })).resolves.toMatchObject({
        status,
        transportMetadata: {
          transport: 'http',
          httpStatus,
        },
      });
    },
  );

  it('preserves a known non-JSON HTTP response for status classification', async () => {
    const client = new HttpLearningClient({
      baseUrl: 'https://learning.example.test/api',
      token: 'secret',
      mockOutbound: false,
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        'invalid employee',
        { status: 422 },
      )),
    });

    await expect(client.createEmployee(
      { employeeId: 'employee-42' },
      'transaction-1#0',
    )).resolves.toEqual({
      httpStatus: 422,
      body: 'invalid employee',
    });
  });

  it('short-circuits non-loopback outbound calls in mock mode', async () => {
    const fetchRequest = vi.fn<typeof fetch>();
    const client = new HttpLearningClient({
      baseUrl: 'https://learning.example.test/api',
      mockOutbound: true,
      fetch: fetchRequest,
    });

    await expect(client.createEmployee(
      { employeeId: 'employee-42' },
      'transaction-1#0',
    )).resolves.toEqual({
      httpStatus: 200,
      body: { id: 'mock-transaction-1#0', mock: true },
      externalId: 'mock-transaction-1#0',
    });
    expect(fetchRequest).not.toHaveBeenCalled();
  });

  it('records a simulated 200 outcome for Action Delivery', async () => {
    const fetchRequest = vi.fn<typeof fetch>();
    const driver = new LearningApiDriver({
      baseUrl: 'https://learning.example.test/api',
      mockOutbound: true,
      fetch: fetchRequest,
    });

    await expect(driver.deliver({
      targetSystem: 'learning',
      operation: 'learning.createEmployee',
      payload: { employeeId: 'employee-42' },
      idempotencyKey: 'transaction-1#0',
    })).resolves.toEqual({
      status: 'success',
      externalId: 'mock-transaction-1#0',
      transportMetadata: {
        transport: 'mock',
        httpStatus: 200,
        body: {
          id: 'mock-transaction-1#0',
          mock: true,
        },
      },
    });
    expect(fetchRequest).not.toHaveBeenCalled();
  });

  it('allows controlled loopback boundaries in mock mode', async () => {
    const fetchRequest = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({ id: 'learning-local-42' }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const client = new HttpLearningClient({
      baseUrl: 'http://127.0.0.1:4567/api',
      token: 'secret',
      mockOutbound: true,
    });

    await expect(client.createEmployee(
      { employeeId: 'employee-42' },
      'transaction-1#0',
    )).resolves.toEqual({
      httpStatus: 201,
      body: { id: 'learning-local-42' },
      externalId: 'learning-local-42',
    });
    expect(fetchRequest).toHaveBeenCalledOnce();
  });
});

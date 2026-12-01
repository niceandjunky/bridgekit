// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import {
  oauthAuthentication,
  staticBearerAuthentication,
} from '../src/api/authentication.js';
import { ApiDriver } from '../src/api/api-driver.js';
import {
  nextLinkPagination,
  offsetLimitPagination,
  pageNumberPagination,
} from '../src/api/pagination.js';

describe('ApiDriver', () => {
  it('short-circuits external calls in explicit mock mode', async () => {
    const fetchRequest = vi.fn<typeof fetch>();
    const driver = new ApiDriver({
      baseUrl: 'https://vendor.example.test',
      mockOutbound: true,
      fetch: fetchRequest,
    });

    await expect(driver.request({ path: '/employees' })).resolves.toEqual({
      httpStatus: 200,
      headers: {},
      body: { mock: true },
    });
    expect(fetchRequest).not.toHaveBeenCalled();
  });

  it('prepares one authenticated request and returns a retry hint', async () => {
    const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ error: 'rate limited' }),
      {
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          'Retry-After': '120',
        },
      },
    ));
    const driver = new ApiDriver({
      baseUrl: 'https://vendor.example.test/v1',
      authentication: staticBearerAuthentication('secret'),
      mockOutbound: false,
      fetch: fetchRequest,
    });

    await expect(driver.request({
      path: '/employees',
      method: 'POST',
      headers: { 'X-Vendor': 'bridgekit' },
      body: { employeeId: 'employee-42' },
    })).resolves.toEqual({
      httpStatus: 429,
      headers: expect.objectContaining({
        'content-type': 'application/json',
        'retry-after': '120',
      }),
      body: { error: 'rate limited' },
      retryHint: { retryAfterMs: 120_000 },
    });
    expect(fetchRequest).toHaveBeenCalledOnce();
    expect(fetchRequest).toHaveBeenCalledWith(
      'https://vendor.example.test/v1/employees',
      expect.objectContaining({
        method: 'POST',
        headers: {
          Authorization: 'Bearer secret',
          'Content-Type': 'application/json',
          'X-Vendor': 'bridgekit',
        },
        body: JSON.stringify({ employeeId: 'employee-42' }),
      }),
    );
  });

  it('can acquire OAuth credentials from an injected token source', async () => {
    const refresh = vi.fn();
    const getAccessToken = vi.fn().mockResolvedValue('access-token');
    const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ ok: true }),
      { status: 200 },
    ));
    const driver = new ApiDriver({
      baseUrl: 'https://vendor.example.test',
      authentication: oauthAuthentication(
        { getAccessToken },
        refresh,
      ),
      mockOutbound: false,
      fetch: fetchRequest,
    });

    await driver.request({ path: '/employees' });

    expect(refresh).toHaveBeenCalledOnce();
    expect(getAccessToken).toHaveBeenCalledOnce();
    expect(fetchRequest).toHaveBeenCalledWith(
      'https://vendor.example.test/employees',
      expect.objectContaining({
        headers: {
          Authorization: 'Bearer access-token',
        },
      }),
    );
  });

  it('allows a vendor-specific retry hint policy', async () => {
    const driver = new ApiDriver({
      baseUrl: 'https://vendor.example.test',
      mockOutbound: false,
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        'rate limited',
        { status: 429, headers: { 'X-Reset-Delay': '9' } },
      )),
      retryHintPolicy: ({ headers }) => ({
        retryAfterMs: Number(headers['x-reset-delay']) * 1000,
      }),
    });

    await expect(driver.request({ path: '/employees' })).resolves.toEqual(
      expect.objectContaining({
        httpStatus: 429,
        retryHint: { retryAfterMs: 9000 },
      }),
    );
  });

  it('interprets standard RateLimit-Reset values as delay seconds', async () => {
    const driver = new ApiDriver({
      baseUrl: 'https://vendor.example.test',
      mockOutbound: false,
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        'rate limited',
        { status: 429, headers: { 'RateLimit-Reset': '120' } },
      )),
    });

    await expect(driver.request({ path: '/employees' })).resolves.toEqual(
      expect.objectContaining({
        retryHint: { retryAfterMs: 120_000 },
      }),
    );
  });

  it.each([
    {
      name: 'page-number',
      policy: pageNumberPagination({
        hasNextPage: ({ pageIndex }) => pageIndex === 0,
      }),
      expectedUrls: [
        'https://vendor.example.test/employees?page=1',
        'https://vendor.example.test/employees?page=2',
      ],
    },
    {
      name: 'offset-limit',
      policy: offsetLimitPagination({
        limit: 1,
        hasNextPage: ({ pageIndex }) => pageIndex === 0,
      }),
      expectedUrls: [
        'https://vendor.example.test/employees?offset=0&limit=1',
        'https://vendor.example.test/employees?offset=1&limit=1',
      ],
    },
    {
      name: 'next-link',
      policy: nextLinkPagination({
        getNextLink: ({ body }) => (body as { next?: string }).next,
      }),
      expectedUrls: [
        'https://vendor.example.test/employees',
        'https://vendor.example.test/employees?page=2',
      ],
    },
  ])('supports $name pagination', async ({ policy, expectedUrls }) => {
    const fetchRequest = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(
        { id: 'employee-1', next: expectedUrls[1] },
      ), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(
        { id: 'employee-2' },
      ), { status: 200 }));
    const driver = new ApiDriver({
      baseUrl: 'https://vendor.example.test',
      mockOutbound: false,
      fetch: fetchRequest,
    });

    const pages = await driver.paginate(
      { path: '/employees' },
      policy,
    );

    expect(pages.map((page) => page.body)).toEqual([
      { id: 'employee-1', next: expectedUrls[1] },
      { id: 'employee-2' },
    ]);
    expect(fetchRequest.mock.calls.map(([url]) => url)).toEqual(expectedUrls);
  });

  it('rejects authenticated next links on another origin', async () => {
    const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ next: 'https://untrusted.example.test/employees?page=2' }),
      { status: 200 },
    ));
    const driver = new ApiDriver({
      baseUrl: 'https://vendor.example.test',
      authentication: staticBearerAuthentication('secret'),
      mockOutbound: false,
      fetch: fetchRequest,
    });

    await expect(driver.paginate(
      { path: '/employees' },
      nextLinkPagination({
        getNextLink: ({ body }) => (
          body as { next: string }
        ).next,
      }),
    )).rejects.toThrow(
      'Pagination next link must stay on origin https://vendor.example.test',
    );
    expect(fetchRequest).toHaveBeenCalledOnce();
  });
});

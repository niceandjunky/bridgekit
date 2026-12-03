// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
  it('keeps package fixtures transport-neutral', () => {
    const packageRoot = fileURLToPath(new URL('../', import.meta.url));
    const forbiddenTerms = new RegExp(
      `\\b(?:${[
        'per' + 'son',
        'emp' + 'loyee',
        'h' + 'r',
        'learn' + 'ing',
        'zell' + 'is',
        'corner' + 'stone',
      ].join('|')})\\b`,
      'i',
    );
    const collectFiles = (directory: string): string[] => (
      fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name === 'dist') {
          return [];
        }

        const entryPath = path.join(directory, entry.name);
        return entry.isDirectory() ? collectFiles(entryPath) : [entryPath];
      })
    );
    const matches = collectFiles(packageRoot).flatMap((filePath) => (
      forbiddenTerms.test(fs.readFileSync(filePath, 'utf8'))
        ? [path.relative(packageRoot, filePath)]
        : []
    ));

    expect(matches).toEqual([]);
  });

  it('short-circuits external calls in explicit mock mode', async () => {
    const fetchRequest = vi.fn<typeof fetch>();
    const driver = new ApiDriver({
      baseUrl: 'https://api.example.test',
      mockOutbound: true,
      fetch: fetchRequest,
    });

    await expect(driver.request({ path: '/records' })).resolves.toEqual({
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
      baseUrl: 'https://api.example.test/v1',
      authentication: staticBearerAuthentication('secret'),
      mockOutbound: false,
      fetch: fetchRequest,
    });

    await expect(driver.request({
      path: '/records',
      method: 'POST',
      headers: { 'X-Client': 'bridgekit' },
      body: { recordId: 'record-42' },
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
      'https://api.example.test/v1/records',
      expect.objectContaining({
        method: 'POST',
        headers: {
          Authorization: 'Bearer secret',
          'Content-Type': 'application/json',
          'X-Client': 'bridgekit',
        },
        body: JSON.stringify({ recordId: 'record-42' }),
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
      baseUrl: 'https://api.example.test',
      authentication: oauthAuthentication(
        { getAccessToken },
        refresh,
      ),
      mockOutbound: false,
      fetch: fetchRequest,
    });

    await driver.request({ path: '/records' });

    expect(refresh).toHaveBeenCalledOnce();
    expect(getAccessToken).toHaveBeenCalledOnce();
    expect(fetchRequest).toHaveBeenCalledWith(
      'https://api.example.test/records',
      expect.objectContaining({
        headers: {
          Authorization: 'Bearer access-token',
        },
      }),
    );
  });

  it('allows a custom retry hint policy', async () => {
    const driver = new ApiDriver({
      baseUrl: 'https://api.example.test',
      mockOutbound: false,
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        'rate limited',
        { status: 429, headers: { 'X-Reset-Delay': '9' } },
      )),
      retryHintPolicy: ({ headers }) => ({
        retryAfterMs: Number(headers['x-reset-delay']) * 1000,
      }),
    });

    await expect(driver.request({ path: '/records' })).resolves.toEqual(
      expect.objectContaining({
        httpStatus: 429,
        retryHint: { retryAfterMs: 9000 },
      }),
    );
  });

  it('interprets standard RateLimit-Reset values as delay seconds', async () => {
    const driver = new ApiDriver({
      baseUrl: 'https://api.example.test',
      mockOutbound: false,
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        'rate limited',
        { status: 429, headers: { 'RateLimit-Reset': '120' } },
      )),
    });

    await expect(driver.request({ path: '/records' })).resolves.toEqual(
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
        'https://api.example.test/records?page=1',
        'https://api.example.test/records?page=2',
      ],
    },
    {
      name: 'offset-limit',
      policy: offsetLimitPagination({
        limit: 1,
        hasNextPage: ({ pageIndex }) => pageIndex === 0,
      }),
      expectedUrls: [
        'https://api.example.test/records?offset=0&limit=1',
        'https://api.example.test/records?offset=1&limit=1',
      ],
    },
    {
      name: 'next-link',
      policy: nextLinkPagination({
        getNextLink: ({ body }) => (body as { next?: string }).next,
      }),
      expectedUrls: [
        'https://api.example.test/records',
        'https://api.example.test/records?page=2',
      ],
    },
  ])('supports $name pagination', async ({ policy, expectedUrls }) => {
    const fetchRequest = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(
        { id: 'record-1', next: expectedUrls[1] },
      ), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(
        { id: 'record-2' },
      ), { status: 200 }));
    const driver = new ApiDriver({
      baseUrl: 'https://api.example.test',
      mockOutbound: false,
      fetch: fetchRequest,
    });

    const pages = await driver.paginate(
      { path: '/records' },
      policy,
    );

    expect(pages.map((page) => page.body)).toEqual([
      { id: 'record-1', next: expectedUrls[1] },
      { id: 'record-2' },
    ]);
    expect(fetchRequest.mock.calls.map(([url]) => url)).toEqual(expectedUrls);
  });

  it('rejects authenticated next links on another origin', async () => {
    const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ next: 'https://untrusted.example.test/records?page=2' }),
      { status: 200 },
    ));
    const driver = new ApiDriver({
      baseUrl: 'https://api.example.test',
      authentication: staticBearerAuthentication('secret'),
      mockOutbound: false,
      fetch: fetchRequest,
    });

    await expect(driver.paginate(
      { path: '/records' },
      nextLinkPagination({
        getNextLink: ({ body }) => (
          body as { next: string }
        ).next,
      }),
    )).rejects.toThrow(
      'Pagination next link must stay on origin https://api.example.test',
    );
    expect(fetchRequest).toHaveBeenCalledOnce();
  });
});

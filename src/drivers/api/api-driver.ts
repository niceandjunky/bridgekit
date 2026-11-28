// SPDX-License-Identifier: Apache-2.0
import { config } from '../../env.js';
import type { ApiAuthentication } from './authentication.js';
import type { PaginationPolicy } from './pagination.js';

export interface ApiRequest {
  path: string;
  method?: string;
  headers?: Readonly<Record<string, string>>;
  body?: unknown;
  signal?: AbortSignal;
}

export interface ApiRetryHint {
  retryAfterMs: number;
}

export interface ApiResponse<T = unknown> {
  httpStatus: number;
  headers: Readonly<Record<string, string>>;
  body: T;
  retryHint?: ApiRetryHint;
}

export type ApiRetryHintPolicy = (
  context: Pick<ApiResponse, 'httpStatus' | 'headers' | 'body'>,
) => ApiRetryHint | undefined;

export interface ApiDriverOptions {
  baseUrl: string;
  authentication?: ApiAuthentication;
  timeoutMs?: number;
  mockOutbound?: boolean;
  fetch?: typeof globalThis.fetch;
  decodeResponse?: (
    responseText: string,
    response: Response,
  ) => unknown | Promise<unknown>;
  prepareRequest?: (request: ApiRequest) => ApiRequest | Promise<ApiRequest>;
  mockResponse?: (request: ApiRequest) => ApiResponse | Promise<ApiResponse>;
  retryHintPolicy?: ApiRetryHintPolicy;
}

export class ApiDriver {
  private readonly baseUrl: string;

  public constructor(private readonly options: ApiDriverOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
  }

  public async request<T = unknown>(
    request: ApiRequest,
  ): Promise<ApiResponse<T>> {
    if (this.shouldMockOutbound()) {
      if (this.options.mockResponse) {
        return await this.options.mockResponse(request) as ApiResponse<T>;
      }
      return {
        httpStatus: 200,
        headers: {},
        body: { mock: true } as T,
      };
    }

    const prepared = await this.options.prepareRequest?.(request) ?? request;
    const url = resolveUrl(this.baseUrl, prepared.path);
    const headers: Record<string, string> = {
      ...(prepared.body === undefined ? {} : {
        'Content-Type': 'application/json',
      }),
      ...prepared.headers,
    };
    await this.options.authentication?.({ url, headers });
    const body = prepared.body === undefined
      ? undefined
      : typeof prepared.body === 'string'
        ? prepared.body
        : JSON.stringify(prepared.body);
    const response = await (this.options.fetch ?? globalThis.fetch)(url, {
      method: prepared.method ?? 'GET',
      headers,
      ...(body === undefined ? {} : { body }),
      signal: prepared.signal
        ?? AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
    });
    const responseText = await response.text();
    const decoded = this.options.decodeResponse
      ? await this.options.decodeResponse(responseText, response)
      : decodeResponseBody(responseText);
    const responseHeaders = Object.fromEntries(response.headers.entries());
    const retryContext = {
      httpStatus: response.status,
      headers: responseHeaders,
      body: decoded,
    };
    const retryHint = this.options.retryHintPolicy
      ? this.options.retryHintPolicy(retryContext)
      : extractApiRetryHint(retryContext);

    return {
      httpStatus: response.status,
      headers: responseHeaders,
      body: decoded as T,
      ...(retryHint ? { retryHint } : {}),
    };
  }

  public async paginate<T = unknown>(
    request: ApiRequest,
    policy: PaginationPolicy,
    maxPages = 1000,
  ): Promise<Array<ApiResponse<T>>> {
    const pages: Array<ApiResponse<T>> = [];
    const visited = new Set<string>();
    let url = policy.initialUrl(resolveUrl(this.baseUrl, request.path));
    for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
      if (visited.has(url)) {
        throw new Error(`Pagination policy repeated URL ${url}`);
      }
      visited.add(url);
      const response = await this.request<T>({ ...request, path: url });
      pages.push(response);
      const nextUrl = policy.nextUrl({
        url,
        response,
        body: response.body,
        pageIndex,
      });
      if (nextUrl === undefined) {
        return pages;
      }
      const baseOrigin = new URL(this.baseUrl).origin;
      if (new URL(nextUrl, url).origin !== baseOrigin) {
        throw new Error(
          `Pagination next link must stay on origin ${baseOrigin}`,
        );
      }
      url = nextUrl;
    }
    throw new Error(`Pagination exceeded the maximum of ${maxPages} pages`);
  }

  private shouldMockOutbound(): boolean {
    return shouldMockApiOutbound(this.baseUrl, this.options.mockOutbound);
  }
}

export function shouldMockApiOutbound(
  baseUrl: string,
  mockOutbound = config.mockOutbound === 'true',
): boolean {
  if (!mockOutbound) {
    return false;
  }
  const hostname = new URL(baseUrl).hostname;
  return hostname !== 'localhost'
    && hostname !== '127.0.0.1'
    && hostname !== '[::1]';
}

function resolveUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//.test(path)) {
    return path;
  }
  return `${baseUrl}/${path.replace(/^\/+/, '')}`;
}

function decodeResponseBody(responseText: string): unknown {
  if (!responseText) {
    return null;
  }
  try {
    return JSON.parse(responseText) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) {
      return responseText;
    }
    throw error;
  }
}

export function extractApiRetryHint(
  { headers }: Pick<ApiResponse, 'headers'>,
): ApiRetryHint | undefined {
  const retryAfter = headers['retry-after'];
  if (retryAfter !== undefined) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return { retryAfterMs: seconds * 1000 };
    }
    const at = Date.parse(retryAfter);
    if (!Number.isNaN(at)) {
      return { retryAfterMs: Math.max(0, at - Date.now()) };
    }
  }

  const resetDelay = headers['ratelimit-reset'];
  if (resetDelay !== undefined) {
    const seconds = Number(resetDelay);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return { retryAfterMs: seconds * 1000 };
    }
  }

  const resetAt = headers['x-ratelimit-reset'];
  if (resetAt !== undefined) {
    const seconds = Number(resetAt);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return { retryAfterMs: Math.max(0, seconds * 1000 - Date.now()) };
    }
  }
  return undefined;
}

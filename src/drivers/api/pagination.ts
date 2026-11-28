// SPDX-License-Identifier: Apache-2.0
import type { ApiResponse } from './api-driver.js';

export interface PaginationContext {
  url: string;
  response: ApiResponse;
  body: unknown;
  pageIndex: number;
}

export interface PaginationPolicy {
  initialUrl(url: string): string;
  nextUrl(context: PaginationContext): string | undefined;
}

export interface PageNumberPaginationOptions {
  pageParameter?: string;
  initialPage?: number;
  pageSizeParameter?: string;
  pageSize?: number;
  hasNextPage: (context: PaginationContext) => boolean;
}

export function pageNumberPagination(
  options: PageNumberPaginationOptions,
): PaginationPolicy {
  const pageParameter = options.pageParameter ?? 'page';
  const initialPage = options.initialPage ?? 1;
  return {
    initialUrl(url) {
      const parsed = new URL(url);
      parsed.searchParams.set(pageParameter, String(initialPage));
      if (
        options.pageSizeParameter !== undefined
        && options.pageSize !== undefined
      ) {
        parsed.searchParams.set(
          options.pageSizeParameter,
          String(options.pageSize),
        );
      }
      return parsed.toString();
    },
    nextUrl({ url, pageIndex, response, body }) {
      if (!options.hasNextPage({ url, response, body, pageIndex })) {
        return undefined;
      }
      const parsed = new URL(url);
      parsed.searchParams.set(
        pageParameter,
        String(initialPage + pageIndex + 1),
      );
      return parsed.toString();
    },
  };
}

export interface OffsetLimitPaginationOptions {
  offsetParameter?: string;
  limitParameter?: string;
  initialOffset?: number;
  limit: number;
  hasNextPage: (context: PaginationContext) => boolean;
}

export function offsetLimitPagination(
  options: OffsetLimitPaginationOptions,
): PaginationPolicy {
  const offsetParameter = options.offsetParameter ?? 'offset';
  const limitParameter = options.limitParameter ?? 'limit';
  const initialOffset = options.initialOffset ?? 0;
  return {
    initialUrl(url) {
      const parsed = new URL(url);
      parsed.searchParams.set(offsetParameter, String(initialOffset));
      parsed.searchParams.set(limitParameter, String(options.limit));
      return parsed.toString();
    },
    nextUrl({ url, pageIndex, response, body }) {
      if (!options.hasNextPage({ url, response, body, pageIndex })) {
        return undefined;
      }
      const parsed = new URL(url);
      parsed.searchParams.set(
        offsetParameter,
        String(initialOffset + ((pageIndex + 1) * options.limit)),
      );
      parsed.searchParams.set(limitParameter, String(options.limit));
      return parsed.toString();
    },
  };
}

export interface NextLinkPaginationOptions {
  getNextLink: (context: PaginationContext) => string | null | undefined;
}

export function nextLinkPagination(
  options: NextLinkPaginationOptions,
): PaginationPolicy {
  return {
    initialUrl: (url) => url,
    nextUrl(context) {
      const next = options.getNextLink(context);
      return next ? new URL(next, context.url).toString() : undefined;
    },
  };
}

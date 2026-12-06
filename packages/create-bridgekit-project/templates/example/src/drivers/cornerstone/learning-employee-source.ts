// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  ApiDriver,
  staticBearerAuthentication,
  type PaginationPolicy,
} from '@niceandjunky/bridgekit-baseline';

const optionalEmployeeString = z.string().nullish()
  .transform((value) => value ?? undefined);
const learningEmployeeRecordSchema = z.object({
  id: z.union([z.string().trim().min(1), z.number().int()]),
  employeeId: z.union([z.string(), z.number()]).nullish()
    .transform((value) => value === null || value === undefined
      ? undefined
      : String(value)),
  email: z.string().email().nullish()
    .transform((value) => value ?? undefined),
  firstName: optionalEmployeeString,
  lastName: optionalEmployeeString,
  department: optionalEmployeeString,
  startDate: optionalEmployeeString,
  managerId: z.union([z.string(), z.number()]).nullish()
    .transform((value) => value ?? undefined),
}).passthrough();

const learningEmployeePageSchema = z.object({
  employees: z.array(learningEmployeeRecordSchema).optional(),
  data: z.array(learningEmployeeRecordSchema).optional(),
  nextPage: z.union([z.string(), z.number()]).nullable().optional(),
});

export interface LearningEmployeeSource {
  listEmployees():
    | readonly Record<string, unknown>[]
    | Promise<readonly Record<string, unknown>[]>;
}

export interface HttpLearningEmployeeSourceOptions {
  baseUrl: string;
  token?: string;
  fetch?: typeof globalThis.fetch;
  employeesPath?: string;
  mockOutbound?: boolean;
}

export class HttpLearningEmployeeSource implements LearningEmployeeSource {
  private readonly employeesPath: string;
  private readonly api: ApiDriver;

  public constructor(
    options: HttpLearningEmployeeSourceOptions,
  ) {
    this.employeesPath = options.employeesPath ?? '/employees';
    const mockOutbound = options.mockOutbound
      ?? (options.fetch === undefined && process.env.MOCK_OUTBOUND === 'true');
    this.api = new ApiDriver({
      baseUrl: options.baseUrl,
      authentication: options.token
        ? staticBearerAuthentication(options.token)
        : undefined,
      fetch: options.fetch,
      mockOutbound,
      ...(mockOutbound
        ? {
            mockResponse: () => ({
              httpStatus: 200,
              headers: {},
              body: {
                employees: [],
                nextPage: null,
              },
            }),
          }
        : {}),
    });
  }

  public async listEmployees(): Promise<readonly Record<string, unknown>[]> {
    const records: Record<string, unknown>[] = [];
    let pages;
    try {
      pages = await this.api.paginate({
        path: this.employeesPath,
      }, pageTokenPagination());
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith('Pagination policy repeated URL')
      ) {
        throw new Error('Learning Employee snapshot pagination loop', {
          cause: error,
        });
      }
      if (error instanceof z.ZodError) {
        throw new Error('Learning Employee snapshot page is invalid', {
          cause: error,
        });
      }
      throw error;
    }
    for (const response of pages) {
      if (response.httpStatus < 200 || response.httpStatus >= 300) {
        throw new Error(
          `Learning Employee snapshot request failed with HTTP ${response.httpStatus}`,
        );
      }
      const parsed = learningEmployeePageSchema.safeParse(
        response.body,
      );
      if (!parsed.success) {
        throw new Error('Learning Employee snapshot page is invalid');
      }
      const pageRecords = parsed.data.employees ?? parsed.data.data;
      if (pageRecords === undefined) {
        throw new Error('Learning Employee snapshot page is missing records');
      }
      records.push(...pageRecords.map((record) =>
        Object.fromEntries(
          Object.entries(record).filter(([, value]) => value !== undefined),
        ),
      ));
    }
    return records;
  }
}

function pageTokenPagination(): PaginationPolicy {
  return {
    initialUrl(url) {
      const next = new URL(url);
      next.searchParams.set('page', '1');
      return next.toString();
    },
    nextUrl({ url, body }) {
      const parsed = learningEmployeePageSchema.parse(body);
      if (parsed.nextPage === undefined || parsed.nextPage === null) {
        return undefined;
      }
      const next = new URL(url);
      next.searchParams.set('page', String(parsed.nextPage));
      return next.toString();
    },
  };
}

export {
  HttpLearningEmployeeSource as CornerstoneLearningEmployeeSource,
};

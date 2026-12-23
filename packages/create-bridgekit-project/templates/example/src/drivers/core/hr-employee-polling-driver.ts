// SPDX-License-Identifier: Apache-2.0
import {
  ApiDriver,
  isSuccessHttpStatus,
  staticBearerAuthentication,
} from '@niceandjunky/bridgekit-baseline';
import { z } from 'zod';

const CORE_LIST_PATH = '/staff_members';
const CORE_PAGE_SIZE = 100;

interface CorePollingDriverPage {
  readonly records: readonly Record<string, unknown>[];
  readonly nextCheckpoint?: unknown;
  readonly diagnostics?: {
    readonly classification: 'retryable' | 'terminal';
    readonly httpStatus?: number;
    readonly reason?: string;
    readonly retryHintMs?: number;
    readonly delaySource?: 'server' | 'vendor' | 'fallback';
  };
}

interface CoreDriverFactoryContext {
  readonly mockOutbound?: boolean;
}

const coreEmployeeSchema = z.object({
  id: z.number().int().positive(),
  employee_id: nullable(
    z.union([
      z.string().trim().min(1),
      z.number().int(),
    ]).transform(String),
  ),
  first_name: nullable(z.string().trim().min(1)),
  last_name: nullable(z.string().trim().min(1)),
  email: nullable(z.string().trim().email()),
}).passthrough();

const corePageResponseSchema = z.object({
  data: z.array(coreEmployeeSchema).max(CORE_PAGE_SIZE),
  pagination: z.object({
    page: z.number().int(),
    pageSize: z.number().int(),
    total: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
  }).passthrough(),
}).passthrough();

class CoreHrEmployeePollingDriver {
  public constructor(
    private readonly api: ApiDriver,
  ) {}

  public async pollPage(
    checkpoint?: unknown,
  ): Promise<CorePollingDriverPage> {
    let afterId;
    try {
      afterId = decodeCheckpoint(checkpoint);
    } catch {
      return terminalPage('Core checkpoint is invalid');
    }
    let response;
    try {
      response = await this.api.request({
        path: CORE_LIST_PATH,
        method: 'POST',
        body: {
          page: 1,
          pageSize: CORE_PAGE_SIZE,
          ordering: {
            field: 'id',
            order: 'asc',
          },
          ...(afterId === undefined
            ? {}
            : {
                filters: [{
                  field: 'id',
                  filter: 'GREATER_THAN',
                  value: String(afterId),
                }],
              }),
        },
      });
    } catch {
      return {
        records: [],
        diagnostics: {
          classification: 'retryable',
          reason: 'Core request failed before receiving a response',
        },
      };
    }
    if (!isSuccessHttpStatus(response.httpStatus)) {
      const classification = response.httpStatus === 408
        || response.httpStatus === 429
        || response.httpStatus >= 500
        ? 'retryable'
        : 'terminal';
      return {
        records: [],
        diagnostics: {
          classification,
          httpStatus: response.httpStatus,
          reason:
            `Core request failed with HTTP ${response.httpStatus}`,
          ...(classification === 'retryable'
            && response.retryHint !== undefined
            ? {
                retryHintMs: response.retryHint.retryAfterMs,
                delaySource: 'server' as const,
              }
            : {}),
        },
      };
    }
    const parsed = corePageResponseSchema.safeParse(response.body);
    if (
      !parsed.success
      || parsed.data.pagination.page !== 1
      || parsed.data.pagination.pageSize !== CORE_PAGE_SIZE
    ) {
      return terminalPage(
        'Core response schema is invalid',
        response.httpStatus,
      );
    }

    const records = parsed.data.data;
    let previousId = afterId ?? 0;
    for (const record of records) {
      if (record.id <= previousId) {
        return terminalPage(
          'Core page integrity is invalid',
          response.httpStatus,
        );
      }
      previousId = record.id;
    }
    if (records.length === 0) {
      return { records: [] };
    }

    const lastId = records.at(-1)?.id;
    if (lastId === undefined) {
      return terminalPage(
        'Core page integrity is invalid',
        response.httpStatus,
      );
    }
    return {
      records: records.map((record) => ({
        id: record.id,
        ...(record.employee_id === undefined
          ? {}
          : { employeeId: record.employee_id }),
        ...(record.first_name === undefined
          ? {}
          : { firstName: record.first_name }),
        ...(record.last_name === undefined
          ? {}
          : { lastName: record.last_name }),
        ...(record.email === undefined
          ? {}
          : { email: record.email }),
      })),
      nextCheckpoint: encodeCheckpoint(lastId),
    };
  }
}

function terminalPage(
  reason: string,
  httpStatus?: number,
): CorePollingDriverPage {
  return {
    records: [],
    diagnostics: {
      classification: 'terminal',
      ...(httpStatus === undefined ? {} : { httpStatus }),
      reason,
    },
  };
}

function nullable<T extends z.ZodType>(schema: T) {
  return schema.nullable().transform((value) =>
    value === null ? undefined : value);
}

function encodeCheckpoint(afterId: number): string {
  return Buffer.from(JSON.stringify({ afterId }), 'utf8')
    .toString('base64url');
}

function decodeCheckpoint(checkpoint?: unknown): number | undefined {
  if (checkpoint === undefined) {
    return undefined;
  }
  if (typeof checkpoint !== 'string') {
    throw new Error('Core HR polling checkpoint is invalid');
  }
  try {
    const parsed = z.object({
      afterId: z.number().int().positive(),
    }).safeParse(JSON.parse(
      Buffer.from(checkpoint, 'base64url').toString('utf8'),
    ));
    if (!parsed.success) {
      throw new Error('Core HR polling checkpoint is invalid');
    }
    return parsed.data.afterId;
  } catch (error) {
    if (
      error instanceof Error
      && error.message === 'Core HR polling checkpoint is invalid'
    ) {
      throw error;
    }
    throw new Error('Core HR polling checkpoint is invalid', {
      cause: error,
    });
  }
}

export const coreHrEmployeePollingDriverContribution = {
  system: 'hr',
  connectionType: 'api',
  driverId: 'core-v2',
  create: (context?: unknown) => {
    const factoryContext = parseFactoryContext(context);
    const baseUrl = process.env.HR_API_URL?.trim();
    const token = process.env.HR_API_TOKEN?.trim();
    if (!baseUrl) {
      throw new Error('HR_API_URL is required for Core HR polling');
    }
    if (!token) {
      throw new Error('HR_API_TOKEN is required for Core HR polling');
    }
    const mockOutbound = factoryContext.mockOutbound
      ?? process.env.MOCK_OUTBOUND === 'true';
    if (mockOutbound) {
      throw new Error('Core HR polling is unavailable in mock outbound mode');
    }
    return new CoreHrEmployeePollingDriver(new ApiDriver({
      baseUrl,
      authentication: staticBearerAuthentication(token),
      mockOutbound,
    }));
  },
} as const;

function parseFactoryContext(
  context?: unknown,
): CoreDriverFactoryContext {
  if (context === undefined) {
    return {};
  }
  if (
    typeof context !== 'object'
    || context === null
    || Array.isArray(context)
  ) {
    throw new Error('Core HR polling factory context is invalid');
  }
  const mockOutbound = 'mockOutbound' in context
    ? context.mockOutbound
    : undefined;
  if (mockOutbound !== undefined && typeof mockOutbound !== 'boolean') {
    throw new Error('Core HR polling factory context is invalid');
  }
  return {
    ...(typeof mockOutbound === 'boolean'
      ? { mockOutbound }
      : {}),
  };
}

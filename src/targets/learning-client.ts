// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { config } from '../env.js';
import { isSuccessHttpStatus } from './http-status.js';

export interface LearningDeliveryResponse {
  httpStatus: number;
  body: unknown;
  externalId?: string;
}

export interface LearningClient {
  createEmployee(
    payload: unknown,
    idempotencyKey: string,
  ): Promise<LearningDeliveryResponse>;
  updateEmployee(
    employeeId: string,
    payload: unknown,
    idempotencyKey: string,
  ): Promise<LearningDeliveryResponse>;
}

export interface HttpLearningClientOptions {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  mockOutbound?: boolean;
  fetch?: typeof globalThis.fetch;
}

const learningEmployeeResponseSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
}).passthrough();

function isLoopbackUrl(url: string): boolean {
  const hostname = new URL(url).hostname;
  return hostname === 'localhost'
    || hostname === '127.0.0.1'
    || hostname === '[::1]';
}

export class HttpLearningClient implements LearningClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof globalThis.fetch | undefined;

  public constructor(private readonly options: HttpLearningClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetch;
  }

  private shouldMockOutbound(): boolean {
    return (this.options.mockOutbound ?? config.mockOutbound === 'true')
      && !isLoopbackUrl(this.baseUrl);
  }

  public async createEmployee(
    payload: unknown,
    idempotencyKey: string,
  ): Promise<LearningDeliveryResponse> {
    if (
      !this.fetchImpl &&
      this.shouldMockOutbound()
    ) {
      return {
        httpStatus: 200,
        body: { id: `mock-${idempotencyKey}`, mock: true },
        externalId: `mock-${idempotencyKey}`,
      };
    }

    const response = await (this.fetchImpl ?? globalThis.fetch)(
      `${this.baseUrl}/employees`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.options.token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
      },
    );
    const responseText = await response.text();
    const body: unknown = parseResponseBody(responseText);
    const parsed = isSuccessHttpStatus(response.status)
      ? learningEmployeeResponseSchema.safeParse(body)
      : undefined;

    return {
      httpStatus: response.status,
      body,
      ...(parsed?.success ? { externalId: parsed.data.id } : {}),
    };
  }

  public async updateEmployee(
    employeeId: string,
    payload: unknown,
    idempotencyKey: string,
  ): Promise<LearningDeliveryResponse> {
    if (
      !this.fetchImpl &&
      this.shouldMockOutbound()
    ) {
      return {
        httpStatus: 200,
        body: { id: employeeId, mock: true },
      };
    }

    const response = await (this.fetchImpl ?? globalThis.fetch)(
      `${this.baseUrl}/employees/${encodeURIComponent(employeeId)}`,
      {
        method: 'PATCH',
        headers: {
          'Authorization': `Bearer ${this.options.token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
      },
    );
    const responseText = await response.text();

    return {
      httpStatus: response.status,
      body: parseResponseBody(responseText),
    };
  }
}

function parseResponseBody(responseText: string): unknown {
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

export class InMemoryLearningClient implements LearningClient {
  public readonly requests: Array<{
    employeeId?: string;
    payload: unknown;
    idempotencyKey: string;
  }> = [];
  public readonly updateRequests: Array<{
    employeeId: string;
    payload: unknown;
    idempotencyKey: string;
  }> = [];

  public constructor(private readonly nextExternalId = 'learning-1') {}

  public async createEmployee(
    payload: unknown,
    idempotencyKey: string,
  ): Promise<LearningDeliveryResponse> {
    this.requests.push({ payload, idempotencyKey });
    return {
      httpStatus: 201,
      body: { id: this.nextExternalId },
      externalId: this.nextExternalId,
    };
  }

  public async updateEmployee(
    employeeId: string,
    payload: unknown,
    idempotencyKey: string,
  ): Promise<LearningDeliveryResponse> {
    const request = { employeeId, payload, idempotencyKey };
    this.requests.push(request);
    this.updateRequests.push(request);
    return {
      httpStatus: 200,
      body: { id: employeeId },
    };
  }
}

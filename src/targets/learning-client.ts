// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { config } from '../env.js';
import type {
  ActionDeliveryDriver,
  DeliveryOutcome,
  DeliveryRequest,
} from './action-delivery-driver.js';
import { isSuccessHttpStatus } from './http-status.js';

export interface LearningDeliveryResponse {
  httpStatus: number;
  body: unknown;
  externalId?: string;
}

export interface LearningClient extends ActionDeliveryDriver {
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

export class LearningApiDriver implements LearningClient {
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

  public async deliver(request: DeliveryRequest): Promise<DeliveryOutcome> {
    if (!isLearningOperation(request.operation)) {
      return unsupportedLearningOperation(request.operation);
    }
    return deliverLearningOperation(this, request, () => {
      if (!this.shouldMockOutbound()) {
        return undefined;
      }
      const externalId = request.operation === 'createEmployee'
        ? `mock-${request.idempotencyKey}`
        : request.targetId;
      return {
        status: 'success',
        ...(externalId ? { externalId } : {}),
        transportMetadata: {
          transport: 'mock',
          body: { id: externalId, mock: true },
        },
      };
    });
  }

  public async createEmployee(
    payload: unknown,
    idempotencyKey: string,
  ): Promise<LearningDeliveryResponse> {
    if (this.shouldMockOutbound()) {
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
    if (this.shouldMockOutbound()) {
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

export { LearningApiDriver as HttpLearningClient };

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

  public async deliver(request: DeliveryRequest): Promise<DeliveryOutcome> {
    if (!isLearningOperation(request.operation)) {
      return unsupportedLearningOperation(request.operation);
    }
    return deliverLearningOperation(this, request);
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

async function deliverLearningOperation(
  client: Pick<LearningClient, 'createEmployee' | 'updateEmployee'>,
  request: DeliveryRequest,
  mockOutcome?: () => DeliveryOutcome | undefined,
): Promise<DeliveryOutcome> {
  if (
    request.operation === 'updateEmployee'
    && !request.targetId
  ) {
    return {
      status: 'terminal_failure',
      message: 'Learning employee update requires a resolved target identifier',
    };
  }
  const mocked = mockOutcome?.();
  if (mocked) {
    return mocked;
  }
  try {
    const response = request.operation === 'createEmployee'
      ? await client.createEmployee(request.payload, request.idempotencyKey)
      : await client.updateEmployee(
          request.targetId ?? '',
          request.payload,
          request.idempotencyKey,
        );
    return normalizeLearningResponse(response);
  } catch (error) {
    return {
      status: 'retryable_failure',
      ambiguous: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function normalizeLearningResponse(
  response: LearningDeliveryResponse,
): DeliveryOutcome {
  const transportMetadata = {
    transport: 'http',
    httpStatus: response.httpStatus,
    body: response.body,
  };
  if (isSuccessHttpStatus(response.httpStatus)) {
    return {
      status: 'success',
      ...(response.externalId ? { externalId: response.externalId } : {}),
      transportMetadata,
    };
  }

  return {
    status: response.httpStatus >= 500 && response.httpStatus <= 599
      ? 'retryable_failure'
      : 'terminal_failure',
    message: `target responded with HTTP ${response.httpStatus}`,
    transportMetadata,
  };
}

function isLearningOperation(
  operation: string,
): operation is 'createEmployee' | 'updateEmployee' {
  return operation === 'createEmployee' || operation === 'updateEmployee';
}

function unsupportedLearningOperation(operation: string): DeliveryOutcome {
  return {
    status: 'terminal_failure',
    message: `Unsupported Learning operation ${operation}`,
  };
}

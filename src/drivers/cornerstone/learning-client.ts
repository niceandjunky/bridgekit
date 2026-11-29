// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  ApiDriver,
  shouldMockApiOutbound,
  type ApiRequest,
  type ApiRetryHintPolicy,
  type ApiRetryHint,
} from '../api/api-driver.js';
import {
  staticBearerAuthentication,
  type ApiAuthentication,
} from '../api/authentication.js';
import type {
  ActionDeliveryDriver,
  DeliveryOutcome,
  DeliveryRequest,
} from '../../engine/contracts/action-delivery-driver.js';
import { classifyHttpStatus, isSuccessHttpStatus } from '../api/http-status.js';
import { unsupportedLearningOperation } from './learning-operation.js';

export interface LearningDeliveryResponse {
  httpStatus: number;
  body: unknown;
  externalId?: string;
  retryHint?: ApiRetryHint;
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
  deactivateEmployee(
    employeeId: string,
    idempotencyKey: string,
  ): Promise<LearningDeliveryResponse>;
}

export interface HttpLearningClientOptions {
  baseUrl: string;
  token?: string;
  authentication?: ApiAuthentication;
  timeoutMs?: number;
  mockOutbound?: boolean;
  fetch?: typeof globalThis.fetch;
  createEmployeePath?: string;
  updateEmployeePath?: (employeeId: string) => string;
  deactivateEmployeePath?: (employeeId: string) => string;
  extractExternalId?: (body: unknown) => string | undefined;
  decodeResponse?: (
    responseText: string,
    response: Response,
  ) => unknown | Promise<unknown>;
  prepareRequest?: (request: ApiRequest) => ApiRequest | Promise<ApiRequest>;
  retryHintPolicy?: ApiRetryHintPolicy;
}

const learningEmployeeResponseSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
}).passthrough();

export class LearningApiDriver implements LearningClient {
  private readonly baseUrl: string;
  private readonly api: ApiDriver;

  public constructor(private readonly options: HttpLearningClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    const authentication = options.authentication
      ?? (options.token
        ? staticBearerAuthentication(options.token)
        : undefined);
    if (!authentication && !this.shouldMockOutbound()) {
      throw new Error('Learning API Driver requires authentication');
    }
    this.api = new ApiDriver({
      baseUrl: this.baseUrl,
      authentication,
      mockOutbound: false,
      timeoutMs: options.timeoutMs,
      fetch: options.fetch,
      prepareRequest: options.prepareRequest,
      decodeResponse: options.decodeResponse,
      retryHintPolicy: options.retryHintPolicy,
    });
  }

  private shouldMockOutbound(): boolean {
    return shouldMockApiOutbound(
      this.baseUrl,
    this.options.mockOutbound ?? process.env.MOCK_OUTBOUND === 'true',
    );
  }

  public async deliver(request: DeliveryRequest): Promise<DeliveryOutcome> {
    const unsupported = unsupportedLearningOperation(request.operation);
    if (unsupported !== undefined) {
      return unsupported;
    }
    return deliverLearningOperation(this, request, () => {
      if (!this.shouldMockOutbound()) {
        return undefined;
      }
      const externalId = request.operation === 'learning.createEmployee'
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

    const response = await this.api.request({
      path: this.options.createEmployeePath ?? '/employees',
      method: 'POST',
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
      body: payload,
    });
    const externalId = isSuccessHttpStatus(response.httpStatus)
      ? this.options.extractExternalId?.(response.body)
        ?? parseEmployeeExternalId(response.body)
      : undefined;

    return {
      httpStatus: response.httpStatus,
      body: response.body,
      ...(externalId ? { externalId } : {}),
      ...(response.retryHint ? { retryHint: response.retryHint } : {}),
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

    const response = await this.api.request({
      path: this.options.updateEmployeePath?.(employeeId)
        ?? `/employees/${encodeURIComponent(employeeId)}`,
      method: 'PATCH',
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
      body: payload,
    });

    return {
      httpStatus: response.httpStatus,
      body: response.body,
      ...(response.retryHint ? { retryHint: response.retryHint } : {}),
    };
  }

  public async deactivateEmployee(
    employeeId: string,
    idempotencyKey: string,
  ): Promise<LearningDeliveryResponse> {
    if (this.shouldMockOutbound()) {
      return {
        httpStatus: 200,
        body: { id: employeeId, active: false, mock: true },
      };
    }

    const response = await this.api.request({
      path: this.options.deactivateEmployeePath?.(employeeId)
        ?? `/employees/${encodeURIComponent(employeeId)}`,
      method: 'PATCH',
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
      body: { active: false },
    });

    return {
      httpStatus: response.httpStatus,
      body: response.body,
      ...(response.retryHint ? { retryHint: response.retryHint } : {}),
    };
  }
}

export { LearningApiDriver as HttpLearningClient };

function parseEmployeeExternalId(body: unknown): string | undefined {
  const parsed = learningEmployeeResponseSchema.safeParse(body);
  return parsed.success ? parsed.data.id : undefined;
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
    const unsupported = unsupportedLearningOperation(request.operation);
    if (unsupported !== undefined) {
      return unsupported;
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

  public async deactivateEmployee(
    employeeId: string,
    idempotencyKey: string,
  ): Promise<LearningDeliveryResponse> {
    const request = {
      employeeId,
      payload: { active: false },
      idempotencyKey,
    };
    this.requests.push(request);
    return {
      httpStatus: 200,
      body: { id: employeeId, active: false },
    };
  }
}

async function deliverLearningOperation(
  client: Pick<
    LearningClient,
    'createEmployee' | 'updateEmployee' | 'deactivateEmployee'
  >,
  request: DeliveryRequest,
  mockOutcome?: () => DeliveryOutcome | undefined,
): Promise<DeliveryOutcome> {
  if (
    (
      request.operation === 'learning.updateEmployee'
      || request.operation === 'learning.deactivateEmployee'
    )
    && !request.targetId
  ) {
    return {
      status: 'terminal_failure',
      message: request.operation === 'learning.updateEmployee'
        ? 'Learning employee update requires a resolved target identifier'
        : 'Learning employee deactivation requires a resolved target identifier',
    };
  }
  const mocked = mockOutcome?.();
  if (mocked) {
    return mocked;
  }
  try {
    const response = request.operation === 'learning.createEmployee'
      ? await client.createEmployee(request.payload, request.idempotencyKey)
      : request.operation === 'learning.updateEmployee'
        ? await client.updateEmployee(
          request.targetId ?? '',
          request.payload,
          request.idempotencyKey,
        )
        : await client.deactivateEmployee(
          request.targetId ?? '',
          request.idempotencyKey,
        );
    return normalizeLearningResponse(response, request.operation);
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
  operation: string,
): DeliveryOutcome {
  const transportMetadata = {
    transport: 'http',
    httpStatus: response.httpStatus,
    body: response.body,
  };
  const classification = operation === 'learning.deactivateEmployee'
    && response.httpStatus === 404
    ? 'success'
    : classifyHttpStatus(response.httpStatus);
  if (classification === 'success') {
    return {
      status: 'success',
      ...(response.externalId ? { externalId: response.externalId } : {}),
      transportMetadata,
    };
  }

  return {
    status: classification,
    message: `target responded with HTTP ${response.httpStatus}`,
    ...(response.retryHint ? { retryHint: response.retryHint } : {}),
    transportMetadata,
  };
}

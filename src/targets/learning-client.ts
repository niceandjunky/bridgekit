import { z } from 'zod';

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
}

export interface HttpLearningClientOptions {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
}

const learningEmployeeResponseSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
}).passthrough();

export class HttpLearningClient implements LearningClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof globalThis.fetch | undefined;

  public constructor(private readonly options: HttpLearningClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetch;
  }

  public async createEmployee(
    payload: unknown,
    idempotencyKey: string,
  ): Promise<LearningDeliveryResponse> {
    if (!this.fetchImpl && process.env.MOCK_OUTBOUND === 'true') {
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
    const body: unknown = await response.json();
    const parsed = isSuccessStatus(response.status)
      ? learningEmployeeResponseSchema.safeParse(body)
      : undefined;

    if (isSuccessStatus(response.status) && !parsed?.success) {
      throw new Error('Learning employee response is missing a valid id');
    }

    return {
      httpStatus: response.status,
      body,
      ...(parsed?.success ? { externalId: parsed.data.id } : {}),
    };
  }
}

function isSuccessStatus(httpStatus: number): boolean {
  return httpStatus >= 200 && httpStatus < 300;
}

export class InMemoryLearningClient implements LearningClient {
  public readonly requests: Array<{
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
}

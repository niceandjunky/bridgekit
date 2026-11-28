// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type { AppPersistence } from '../db/database.js';
import type {
  MappingIntent,
} from '../adapters/registry.js';
import type { LearningClient } from '../targets/learning-client.js';
import { LearningSqliteDriver } from '../targets/learning-sqlite-driver.js';
import {
  ActionDeliveryDriverRegistry,
  type ActionDeliveryConnectionType,
  type DeliveryOutcome,
  type DeliveryRequest,
} from '../targets/action-delivery-driver.js';
import { config, type SystemConfigs } from '../env.js';
import { AppClientError, type AppClient } from './app-client.js';
import {
  TARLogger,
  type PendingAction,
} from './tar-logger.js';
import {
  type ActionOperationRegistry,
} from '../engine/contracts/action-operation.js';
import {
  createPersonEmployeeActionOperationRegistry,
} from '../systems/contracts/person-employee.registry.js';

export type { DeliveryRequest } from '../targets/action-delivery-driver.js';
export type DeliveryFn = (request: DeliveryRequest) => Promise<DeliveryOutcome>;

export class DeliveryError extends Error {
  public constructor(message: string, public readonly ambiguous: boolean) {
    super(message);
    this.name = 'DeliveryError';
  }
}

export interface ActionDeliveryOptions {
  appClient: AppClient;
  deliver?: DeliveryFn;
  learningClient?: LearningClient;
  connectionTypes?: Readonly<Record<string, ActionDeliveryConnectionType>>;
  systemConfigs?: SystemConfigs;
  driverRegistry?: ActionDeliveryDriverRegistry;
  tarLogger?: TARLogger;
  claimTimeoutMs?: number;
  batchSize?: number;
  maxAttempts?: number;
  mockOutbound?: boolean;
  now?: () => Date;
  operationRegistry?: ActionOperationRegistry;
}

const DEFAULT_CLAIM_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 25;
const mappingIntentSchema = z.object({
  entityId: z.string().min(1),
  internalId: z.string().min(1),
  targetSystem: z.string().min(1),
  externalId: z.string().min(1).optional(),
  sourceSystem: z.string().min(1).optional(),
  sourceExternalId: z.string().min(1).optional(),
}).refine(
  (intent) =>
    (intent.sourceSystem === undefined) === (intent.sourceExternalId === undefined),
  {
    message: 'source mapping system and external ID must be supplied together',
  },
);

export class ActionDelivery {
  private readonly tarLogger: TARLogger;
  private readonly deliver: DeliveryFn;
  private readonly claimTimeoutMs: number;
  private readonly batchSize: number;
  private readonly maxAttempts: number;
  private readonly now: () => Date;
  private readonly operationRegistry: ActionOperationRegistry;

  public constructor(
    private readonly db: AppPersistence,
    private readonly options: ActionDeliveryOptions,
  ) {
    this.tarLogger = options.tarLogger ?? new TARLogger();
    this.deliver = options.deliver ?? createDefaultDeliver(
      options.learningClient,
      options.connectionTypes,
      options.driverRegistry,
      options.systemConfigs,
    );
    this.claimTimeoutMs = options.claimTimeoutMs ?? DEFAULT_CLAIM_TIMEOUT_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.maxAttempts = options.maxAttempts
      ?? config.actionDeliveryMaxAttempts;
    this.now = options.now ?? (() => new Date());
    this.operationRegistry = options.operationRegistry
      ?? createPersonEmployeeActionOperationRegistry();
  }

  public async processPending(): Promise<number> {
    const staleBefore = formatSqlTimestamp(
      new Date(this.now().getTime() - this.claimTimeoutMs),
    );
    const candidates = this.tarLogger.listPendingActions(
      this.db,
      staleBefore,
      this.batchSize,
    );

    let completed = 0;
    for (const candidate of candidates) {
      if (candidate.status === 'PROCESSING') {
        this.recordStaleAttempt(candidate);
        completed += 1;
        continue;
      }
      if (candidate.delivery_attempts >= this.maxAttempts) {
        this.failExhausted(candidate);
        completed += 1;
        continue;
      }
      if (!this.tarLogger.claimAction(this.db, candidate.id, staleBefore)) {
        continue;
      }
      const action = this.tarLogger.loadAction(this.db, candidate.id);
      if (!action) {
        continue;
      }
      await this.attemptAction(action);
      completed += 1;
    }
    return completed;
  }

  private async attemptAction(action: PendingAction): Promise<void> {
    if (action.delivery_phase === 'MAPPING_PERSISTENCE') {
      await this.persistMapping(action);
      return;
    }
    await this.deliverAction(action);
  }

  private async deliverAction(action: PendingAction): Promise<void> {
    if (!action.operation) {
      this.recordTerminal(
        action,
        'CONTRACT: durable Action is missing its target operation',
      );
      return;
    }
    if (!action.idempotency_key) {
      this.recordTerminal(
        action,
        'AMBIGUOUS_DELIVERY: stable idempotency key is required before redelivery',
      );
      return;
    }
    if (action.operation === 'updateEmployee' && !action.target_id) {
      this.recordTerminal(
        action,
        'CONTRACT: updateEmployee requires a target identifier',
      );
      return;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(action.transformed_payload) as unknown;
    } catch (error) {
      this.recordTerminal(
        action,
        `CONTRACT: Action payload is invalid: ${errorMessage(error)}`,
      );
      return;
    }

    const idempotencyKey =
      `${action.transaction_id}#${action.action_index}`;
    const request: DeliveryRequest = {
      targetSystem: action.target_system,
      operation: action.operation,
      ...(action.target_id ? { targetId: action.target_id } : {}),
      payload,
      idempotencyKey,
    };
    try {
      this.operationRegistry.validateDriverInput(request);
    } catch (error) {
      this.recordTerminal(
        action,
        `CONTRACT: ${errorMessage(error)}`,
      );
      return;
    }
    let outcome: DeliveryOutcome;
    try {
      outcome = await this.deliver(request);
    } catch (error) {
      const ambiguous = !(error instanceof DeliveryError) || error.ambiguous;
      const retryable = ambiguous || !(error instanceof DeliveryError);
      const message = `${ambiguous ? 'AMBIGUOUS: ' : ''}${errorMessage(error)}`;
      this.recordOutcome(
        action,
        retryable,
        'DELIVERY: ' + message,
        null,
        null,
        'DELIVERY',
        ambiguous,
        idempotencyKey,
      );
      return;
    }

    const transport = parseTransportMetadata(outcome.transportMetadata);
    if (outcome.status !== 'success') {
      this.recordOutcome(
        action,
        outcome.status === 'retryable_failure',
        `DELIVERY: ${outcome.message}`,
        transport.httpStatus,
        transport.responsePayload,
        'DELIVERY',
        outcome.ambiguous ?? false,
        idempotencyKey,
      );
      return;
    }

    const completed = {
      at: formatSqlTimestamp(this.now()),
      httpStatus: transport.httpStatus,
      responsePayload: transport.responsePayload,
      ...(outcome.externalId ? { externalId: outcome.externalId } : {}),
    };
    let mappingIntent: MappingIntent | undefined;
    try {
      mappingIntent = parseMappingIntent(action.mapping_intent);
    } catch (error) {
      this.recordTerminal(
        action,
        `CONTRACT: durable mapping intent is invalid: ${errorMessage(error)}`,
        transport.httpStatus,
        transport.responsePayload,
        completed,
      );
      return;
    }
    if (!mappingIntent) {
      this.tarLogger.recordDeliveryAttempt(this.db, {
        ...attemptIdentity(action),
        status: 'SUCCESS',
        httpStatus: transport.httpStatus,
        responsePayload: transport.responsePayload,
        nextActionStatus: 'SUCCESS',
        idempotencyKey,
        deliveryCompleted: completed,
      });
      return;
    }

    const externalId = mappingIntent.externalId ?? outcome.externalId;
    if (!externalId) {
      this.recordTerminal(
        action,
        'DELIVERY: target response did not provide an external identifier',
        transport.httpStatus,
        transport.responsePayload,
        completed,
      );
      return;
    }

    try {
      await this.persistIntent(mappingIntent, externalId);
    } catch (error) {
      const retryable = error instanceof AppClientError
        && error.reason === 'DATABASE_UNAVAILABLE';
      this.recordOutcome(
        action,
        retryable,
        `MAPPING_PERSISTENCE: ${errorMessage(error)}`,
        transport.httpStatus,
        transport.responsePayload,
        'MAPPING_PERSISTENCE',
        false,
        idempotencyKey,
        completed,
        retryable
          ? {
              phase: 'MAPPING_PERSISTENCE',
              completedExternalId: externalId,
            }
          : undefined,
      );
      return;
    }

    this.tarLogger.recordDeliveryAttempt(this.db, {
      ...attemptIdentity(action),
      status: 'SUCCESS',
      httpStatus: transport.httpStatus,
      responsePayload: transport.responsePayload,
      nextActionStatus: 'SUCCESS',
      idempotencyKey,
      deliveryCompleted: {
        ...completed,
        externalId,
      },
    });
  }

  private async persistMapping(action: PendingAction): Promise<void> {
    let intent: MappingIntent | undefined;
    try {
      intent = parseMappingIntent(action.mapping_intent);
    } catch (error) {
      this.recordTerminal(
        action,
        `CONTRACT: durable mapping intent is invalid: ${errorMessage(error)}`,
        action.delivery_http_status,
        parseJson(action.delivery_response_payload),
      );
      return;
    }
    if (!intent || !action.delivery_external_id) {
      this.recordTerminal(
        action,
        'MAPPING_PERSISTENCE: durable mapping state is incomplete',
        action.delivery_http_status,
        parseJson(action.delivery_response_payload),
      );
      return;
    }

    try {
      await this.persistIntent(intent, action.delivery_external_id);
      this.tarLogger.recordDeliveryAttempt(this.db, {
        ...attemptIdentity(action),
        phase: 'MAPPING_PERSISTENCE',
        status: 'SUCCESS',
        httpStatus: action.delivery_http_status,
        responsePayload: parseJson(action.delivery_response_payload),
        nextActionStatus: 'SUCCESS',
      });
    } catch (error) {
      const retryable = error instanceof AppClientError
        && error.reason === 'DATABASE_UNAVAILABLE';
      this.recordOutcome(
        action,
        retryable,
        `MAPPING_PERSISTENCE: ${errorMessage(error)}`,
        action.delivery_http_status,
        parseJson(action.delivery_response_payload),
        'MAPPING_PERSISTENCE',
      );
    }
  }

  private async persistIntent(
    intent: MappingIntent,
    externalId: string,
  ): Promise<void> {
    await this.options.appClient.replaceMapping(
      intent.entityId,
      intent.internalId,
      intent.targetSystem,
      externalId,
    );
    if (intent.sourceSystem !== undefined && intent.sourceExternalId !== undefined) {
      await this.options.appClient.replaceMapping(
        intent.entityId,
        intent.internalId,
        intent.sourceSystem,
        intent.sourceExternalId,
      );
    }
  }

  private recordOutcome(
    action: PendingAction,
    retryable: boolean,
    message: string,
    httpStatus: number | null,
    responsePayload: unknown,
    phase: 'DELIVERY' | 'MAPPING_PERSISTENCE',
    ambiguous = false,
    idempotencyKey?: string,
    completed?: {
      at: string;
      httpStatus: number | null;
      responsePayload: unknown;
    },
    nextState?: {
      phase: 'MAPPING_PERSISTENCE';
      completedExternalId: string;
    },
  ): void {
    const exhausted = retryable
      && action.delivery_attempts >= this.maxAttempts;
    this.tarLogger.recordDeliveryAttempt(this.db, {
      ...attemptIdentity(action),
      phase,
      status: retryable && !exhausted ? 'RETRY_PENDING' : 'FAILED',
      ambiguous,
      httpStatus,
      responsePayload,
      message: exhausted
        ? `ACTION_DELIVERY_ATTEMPTS_EXHAUSTED: ${message}`
        : message,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      nextActionStatus: retryable && !exhausted ? 'PENDING' : 'FAILED',
      ...(nextState ? { nextPhase: nextState.phase } : {}),
      ...(completed
        ? {
            deliveryCompleted: {
              ...completed,
              ...(nextState
                ? { externalId: nextState.completedExternalId }
                : {}),
            },
          }
        : {}),
    });
  }

  private recordTerminal(
    action: PendingAction,
    message: string,
    httpStatus: number | null = null,
    responsePayload: unknown = null,
    completed?: {
      at: string;
      httpStatus: number | null;
      responsePayload: unknown;
    },
  ): void {
    this.recordOutcome(
      action,
      false,
      message,
      httpStatus,
      responsePayload,
      action.delivery_phase,
      false,
      undefined,
      completed,
    );
  }

  private failExhausted(action: PendingAction): void {
    this.tarLogger.markActionDeliveryExhausted(this.db, action);
  }

  private recordStaleAttempt(action: PendingAction): void {
    const exhausted = action.delivery_attempts >= this.maxAttempts;
    const ambiguous = action.delivery_phase === 'DELIVERY';
    const message = ambiguous
      ? 'AMBIGUOUS: Action Delivery was interrupted after claiming the Action'
      : 'MAPPING_PERSISTENCE: retry was interrupted before completion';
    this.tarLogger.recordDeliveryAttempt(this.db, {
      ...attemptIdentity(action),
      status: exhausted ? 'FAILED' : 'RETRY_PENDING',
      ambiguous,
      httpStatus: action.delivery_http_status,
      responsePayload: parseJson(action.delivery_response_payload),
      message: exhausted
        ? `ACTION_DELIVERY_ATTEMPTS_EXHAUSTED: ${message}`
        : message,
      nextActionStatus: exhausted ? 'FAILED' : 'PENDING',
    });
  }
}

function attemptIdentity(action: PendingAction) {
  return {
    actionId: action.id,
    transactionId: action.transaction_id,
    actionIndex: action.action_index,
    attemptNumber: action.delivery_attempts,
    phase: action.delivery_phase,
  } as const;
}

function parseMappingIntent(payload: string | null): MappingIntent | undefined {
  if (!payload) {
    return undefined;
  }
  const parsed = mappingIntentSchema.safeParse(JSON.parse(payload) as unknown);
  if (!parsed.success) {
    throw new Error(z.prettifyError(parsed.error));
  }
  return parsed.data;
}

function parseJson(payload: string | null): unknown {
  return payload === null ? null : (JSON.parse(payload) as unknown);
}

function formatSqlTimestamp(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createDefaultDeliver(
  learningClient?: LearningClient,
  connectionTypes: Readonly<Record<string, ActionDeliveryConnectionType>> = {},
  configuredRegistry?: ActionDeliveryDriverRegistry,
  configuredSystems: SystemConfigs = config.systemConfigs,
): DeliveryFn {
  return async ({ targetSystem, operation, targetId, payload, idempotencyKey }) => {
    const selectedType = connectionTypes[targetSystem];
    if (!selectedType) {
      throw new DeliveryError(
        `No System Connection configured for destination ${targetSystem}`,
        false,
      );
    }
    const registry = configuredRegistry ?? new ActionDeliveryDriverRegistry();
    if (
      targetSystem === 'learning'
      && learningClient
      && !configuredRegistry
    ) {
      registry.register('learning', 'api', learningClient);
    }
    if (
      targetSystem === 'learning'
      && selectedType === 'sqlite'
      && configuredSystems.learning?.type === 'sqlite'
      && !registry.has('learning', 'sqlite')
    ) {
      registry.register(
        'learning',
        'sqlite',
        new LearningSqliteDriver({
          connectionString: configuredSystems.learning.connectionString,
        }),
      );
    }

    let driver;
    try {
      driver = registry.resolve(targetSystem, selectedType);
    } catch (error) {
      throw new DeliveryError(errorMessage(error), false);
    }
    return driver.deliver({
      targetSystem,
      operation,
      ...(targetId ? { targetId } : {}),
      payload,
      idempotencyKey,
    });
  };
}

function parseTransportMetadata(
  metadata: Readonly<Record<string, unknown>> | undefined,
): {
  httpStatus: number | null;
  responsePayload: unknown;
} {
  return {
    httpStatus: typeof metadata?.httpStatus === 'number'
      ? metadata.httpStatus
      : null,
    responsePayload: metadata && 'body' in metadata ? metadata.body : null,
  };
}

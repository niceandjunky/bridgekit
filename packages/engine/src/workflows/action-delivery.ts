// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type {
  AppPersistence,
  AsyncAppPersistence,
} from '../persistence/app-persistence-contract.js';
import type {
  MappingIntent,
} from '../contracts/process-reaction.js';
import {
  ActionDeliveryDriverRegistry,
  type ActionDeliveryConnectionType,
  type DeliveryOutcome,
  type DeliveryRequest,
  type SystemConnectionAvailability,
} from '../contracts/action-delivery-driver.js';
import {
  AppClientError,
  isAppClientError,
  type AppClient,
} from './app-client.js';
import {
  type ActionOperationRegistry,
} from '../contracts/action-operation.js';
import type {
  ClaimedAction,
  EngineTar,
  RecordActionOutcomeInput,
} from '../persistence/index.js';
import { getEngineTar } from '../persistence/index.js';
import { calculateRetrySchedule } from '../retry-policy.js';

export type { DeliveryRequest } from '../contracts/action-delivery-driver.js';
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
  connectionTypes?: Readonly<Record<string, ActionDeliveryConnectionType>>;
  connectionAvailability?: SystemConnectionAvailability;
  driverRegistry?: ActionDeliveryDriverRegistry;
  tar?: EngineTar;
  claimTimeoutMs?: number;
  batchSize?: number;
  maxAttempts?: number;
  mockOutbound?: boolean;
  now?: () => Date;
  operationRegistry: ActionOperationRegistry;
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
  deliveredProjection: z.record(z.string(), z.unknown()).optional(),
  relationshipIntents: z.array(z.object({
    field: z.string().min(1),
    entityId: z.string().min(1),
    internalId: z.string().min(1),
  })).optional(),
}).refine(
  (intent) =>
    (intent.sourceSystem === undefined) === (intent.sourceExternalId === undefined),
  {
    message: 'source mapping system and external ID must be supplied together',
  },
);

export class ActionDelivery {
  private readonly tar: EngineTar;
  private readonly deliver: DeliveryFn;
  private readonly claimTimeoutMs: number;
  private readonly batchSize: number;
  private readonly maxAttempts: number;
  private readonly now: () => Date;
  private readonly operationRegistry: ActionOperationRegistry;

  public constructor(
    private readonly db: AppPersistence | AsyncAppPersistence,
    private readonly options: ActionDeliveryOptions,
  ) {
    this.tar = options.tar ?? getEngineTar(db);
    this.deliver = options.deliver ?? createDefaultDeliver(
      options.connectionTypes,
      options.driverRegistry,
      options.connectionAvailability,
    );
    this.claimTimeoutMs = options.claimTimeoutMs ?? DEFAULT_CLAIM_TIMEOUT_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.maxAttempts = options.maxAttempts
      ?? 3;
    this.now = options.now ?? (() => new Date());
    this.operationRegistry = options.operationRegistry;
  }

  public async processPending(): Promise<number> {
    const staleBefore = formatSqlTimestamp(
      new Date(this.now().getTime() - this.claimTimeoutMs),
    );
    const attemptedActionIds = new Set<string>();
    let completed = 0;
    let continueAfterSuccess = true;
    while (completed < this.batchSize && continueAfterSuccess) {
      const actions = await this.tar.claimActions({
        staleBefore,
        limit: this.batchSize - completed,
        maxAttempts: this.maxAttempts,
        excludeActionIds: [...attemptedActionIds],
        now: this.now().toISOString(),
      });
      completed += actions.settledCount;
      if (actions.length === 0) break;
      continueAfterSuccess = false;
      for (const action of actions) {
        attemptedActionIds.add(action.actionId);
        if (await this.attemptAction(action)) {
          continueAfterSuccess = true;
        }
        completed += 1;
      }
    }
    return completed;
  }

  private async attemptAction(action: ClaimedAction): Promise<boolean> {
    if (action.deliveryPhase === 'MAPPING_PERSISTENCE') {
      return this.persistMapping(action);
    }
    return this.deliverAction(action);
  }

  private async deliverAction(action: ClaimedAction): Promise<boolean> {
    if (!action.operation) {
      return this.recordTerminal(
        action,
        'CONTRACT: durable Action is missing its target operation',
      );
    }
    if (!action.idempotencyKey) {
      return this.recordTerminal(
        action,
        'AMBIGUOUS_DELIVERY: stable idempotency key is required before redelivery',
      );
    }
    if (action.transformedPayloadError !== undefined) {
      return this.recordTerminal(
        action,
        `CONTRACT: Action payload is invalid: ${action.transformedPayloadError}`,
      );
    }
    let payload = action.transformedPayload;
    const idempotencyKey = action.idempotencyKey;
    let mappingIntent: MappingIntent | undefined;
    try {
      mappingIntent = parseMappingIntent(action.mappingIntent);
      if (mappingIntent !== undefined) {
        const resolved = await this.resolveRelationshipIntents(mappingIntent);
        mappingIntent = resolved.intent;
        payload = resolved.apply(payload);
      }
    } catch (error) {
      return this.recordOutcome(
        action,
        isAppClientError(error) &&
          error.reason === 'DATABASE_UNAVAILABLE',
        `CONTRACT: ${errorMessage(error)}`,
        null,
        null,
        'DELIVERY',
      );
    }
    const request: DeliveryRequest = {
      targetSystem: action.targetSystem,
      operation: action.operation,
      ...(action.targetId ? { targetId: action.targetId } : {}),
      payload,
      idempotencyKey,
    };
    try {
      this.operationRegistry.validateDriverInput(request);
    } catch (error) {
      return this.recordTerminal(
        action,
        `CONTRACT: ${errorMessage(error)}`,
      );
    }
    let outcome: DeliveryOutcome;
    try {
      outcome = await this.deliver(request);
    } catch (error) {
      const ambiguous = !(error instanceof DeliveryError) || error.ambiguous;
      const retryable = ambiguous || !(error instanceof DeliveryError);
      const message = `${ambiguous ? 'AMBIGUOUS: ' : ''}${errorMessage(error)}`;
      return this.recordOutcome(
        action,
        retryable,
        'DELIVERY: ' + message,
        null,
        null,
        'DELIVERY',
        ambiguous,
        idempotencyKey,
      );
    }

    const transport = parseTransportMetadata(outcome.transportMetadata);
    if (outcome.status !== 'success') {
      return this.recordOutcome(
        action,
        outcome.status === 'retryable_failure',
        `DELIVERY: ${outcome.message}`,
        transport.httpStatus,
        null,
        'DELIVERY',
        outcome.ambiguous ?? false,
        idempotencyKey,
        undefined,
        undefined,
        outcome.retryHint,
      );
    }

    const completed = {
      at: formatSqlTimestamp(this.now()),
      httpStatus: transport.httpStatus,
      responsePayload: transport.responsePayload,
      ...(outcome.externalId ? { externalId: outcome.externalId } : {}),
    };
    if (!mappingIntent) {
      return this.recordActionOutcome(action, {
        outcome: 'SUCCESS',
        httpStatus: transport.httpStatus,
        responsePayload: transport.responsePayload,
        idempotencyKey,
        deliveryCompleted: completed,
      });
    }

    const externalId = mappingIntent.externalId ?? outcome.externalId;
    if (!externalId) {
      return this.recordTerminal(
        action,
        'DELIVERY: target response did not provide an external identifier',
        transport.httpStatus,
        null,
        {
          ...completed,
          responsePayload: null,
        },
      );
    }

    try {
      await this.persistIntent(action.operation, mappingIntent, externalId);
    } catch (error) {
      const retryable = isAppClientError(error)
        && error.reason === 'DATABASE_UNAVAILABLE';
      return this.recordOutcome(
        action,
        retryable,
        `MAPPING_PERSISTENCE: ${errorMessage(error)}`,
        transport.httpStatus,
        null,
        'MAPPING_PERSISTENCE',
        false,
        idempotencyKey,
        {
          ...completed,
          responsePayload: null,
        },
        retryable
          ? {
              phase: 'MAPPING_PERSISTENCE',
              completedExternalId: externalId,
            }
          : undefined,
      );
    }

    return this.recordActionOutcome(action, {
      outcome: 'SUCCESS',
      httpStatus: transport.httpStatus,
      responsePayload: transport.responsePayload,
      idempotencyKey,
      deliveryCompleted: {
        ...completed,
        externalId,
      },
    });
  }

  private async persistMapping(action: ClaimedAction): Promise<boolean> {
    let intent: MappingIntent | undefined;
    try {
      intent = parseMappingIntent(action.mappingIntent);
      if (intent !== undefined) {
        intent = (await this.resolveRelationshipIntents(intent)).intent;
      }
    } catch (error) {
      return this.recordTerminal(
        action,
        `CONTRACT: durable mapping intent is invalid: ${errorMessage(error)}`,
        action.deliveryHttpStatus,
        null,
      );
    }
    if (!intent || !action.deliveryExternalId) {
      return this.recordTerminal(
        action,
        'MAPPING_PERSISTENCE: durable mapping state is incomplete',
        action.deliveryHttpStatus,
        null,
      );
    }

    try {
      await this.persistIntent(
        action.operation ?? '',
        intent,
        action.deliveryExternalId,
      );
      return this.recordActionOutcome(action, {
        outcome: 'SUCCESS',
        httpStatus: action.deliveryHttpStatus,
        responsePayload: action.deliveryResponsePayload,
        nextPhase: 'MAPPING_PERSISTENCE',
      });
    } catch (error) {
      const retryable = isAppClientError(error)
        && error.reason === 'DATABASE_UNAVAILABLE';
      return this.recordOutcome(
        action,
        retryable,
        `MAPPING_PERSISTENCE: ${errorMessage(error)}`,
        action.deliveryHttpStatus,
        null,
        'MAPPING_PERSISTENCE',
      );
    }
  }

  private async persistIntent(
    operation: string,
    intent: MappingIntent,
    externalId: string,
  ): Promise<void> {
    if (this.options.appClient.persistDeliveryState !== undefined) {
      await this.options.appClient.persistDeliveryState(
        operation,
        intent,
        externalId,
        intent.deliveredProjection,
      );
      return;
    }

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
    if (intent.deliveredProjection !== undefined) {
      if (this.options.appClient.persistDeliveredProjection === undefined) {
        throw new Error(
          'APP_CLIENT: Delivered Projection persistence is unavailable',
        );
      }
      await this.options.appClient.persistDeliveredProjection(
        intent.entityId,
        intent.internalId,
        intent.targetSystem,
        intent.deliveredProjection,
      );
    }
  }

  private async resolveRelationshipIntents(intent: MappingIntent): Promise<{
    intent: MappingIntent;
    apply(payload: unknown): unknown;
  }> {
    const values: Record<string, string> = {};
    for (const relationship of intent.relationshipIntents ?? []) {
      const externalId = await this.options.appClient.resolveMapping(
        relationship.entityId,
        relationship.internalId,
        intent.targetSystem,
      );
      if (externalId === null) {
        throw new AppClientError(
          'resolveMapping',
          'MAPPING_NOT_FOUND',
          new Error(
            `No ${intent.targetSystem} mapping exists for ` +
              `${relationship.entityId}:${relationship.internalId}`,
          ),
        );
      }
      values[relationship.field] = String(externalId);
    }
    return {
      intent: intent.deliveredProjection === undefined
        ? intent
        : {
            ...intent,
            deliveredProjection: {
              ...intent.deliveredProjection,
              ...values,
            },
          },
      apply(payload) {
        if (Object.keys(values).length === 0) return payload;
        if (
          typeof payload !== 'object' ||
          payload === null ||
          Array.isArray(payload)
        ) {
          throw new Error(
            'Relationship resolution requires an object Action payload',
          );
        }
        return { ...payload, ...values };
      },
    };
  }

  private async recordOutcome(
    action: ClaimedAction,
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
    retryHint?: Readonly<{ retryAfterMs: number }>,
  ): Promise<boolean> {
    return this.recordActionOutcome(action, {
      phase,
      outcome: retryable ? 'RETRY_PENDING' : 'FAILED',
      ambiguous,
      httpStatus,
      responsePayload,
      message,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(nextState ? { nextPhase: nextState.phase } : {}),
      ...(retryHint === undefined ? {} : { retryHint }),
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

  private async recordTerminal(
    action: ClaimedAction,
    message: string,
    httpStatus: number | null = null,
    responsePayload: unknown = null,
    completed?: {
      at: string;
      httpStatus: number | null;
      responsePayload: unknown;
    },
  ): Promise<boolean> {
    return this.recordOutcome(
      action,
      false,
      message,
      httpStatus,
      responsePayload,
      action.deliveryPhase,
      false,
      undefined,
      completed,
    );
  }

  private async recordActionOutcome(
    action: ClaimedAction,
    outcome: Omit<RecordActionOutcomeInput, 'action' | 'maxAttempts'>,
  ): Promise<boolean> {
    const retry = outcome.outcome === 'RETRY_PENDING'
      ? calculateRetrySchedule({
          hint: {
            ...(outcome.retryHint === undefined
              ? {}
              : { retryHintMs: outcome.retryHint.retryAfterMs }),
          },
          attempt: action.deliveryAttempt,
          now: this.now(),
        })
      : undefined;
    const recorded = await this.tar.recordActionOutcome({
      ...outcome,
      action,
      maxAttempts: this.maxAttempts,
      clearDeliveryResponsePayload: outcome.outcome !== 'SUCCESS',
      ...(retry === undefined
        ? {}
        : {
            retryHintMs: retry.delayMs,
            delaySource: retry.delaySource,
            nextAttemptAt: retry.nextAttemptAt,
          }),
    });
    return recorded.status === 'SUCCESS';
  }
}

function parseMappingIntent(payload: unknown): MappingIntent | undefined {
  if (!payload) {
    return undefined;
  }
  const value = typeof payload === 'string'
    ? JSON.parse(payload) as unknown
    : payload;
  const parsed = mappingIntentSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(z.prettifyError(parsed.error));
  }
  return parsed.data;
}

function formatSqlTimestamp(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createDefaultDeliver(
  connectionTypes: Readonly<Record<string, ActionDeliveryConnectionType>> = {},
  configuredRegistry?: ActionDeliveryDriverRegistry,
  connectionAvailability: SystemConnectionAvailability = {},
): DeliveryFn {
  return async ({ targetSystem, operation, targetId, payload, idempotencyKey }) => {
    const availability = connectionAvailability[targetSystem];
    if (availability?.status === 'unavailable') {
      throw new DeliveryError(
        `System Connection ${targetSystem} is unavailable: ${availability.error}`,
        false,
      );
    }
    const selectedType = connectionTypes[targetSystem];
    if (!selectedType) {
      throw new DeliveryError(
        `No System Connection configured for destination ${targetSystem}`,
        false,
      );
    }
    const registry = configuredRegistry ?? new ActionDeliveryDriverRegistry();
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

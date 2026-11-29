// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type { AppPersistence } from '../persistence/database.js';
import type {
  MappingIntent,
} from '../contracts/process-reaction.js';
import {
  ActionDeliveryDriverRegistry,
  type ActionDeliveryConnectionType,
  type DeliveryOutcome,
  type DeliveryRequest,
} from '../contracts/action-delivery-driver.js';
import { config } from '../../env.js';
import { AppClientError, type AppClient } from './app-client.js';
import {
  TARLogger,
  type DeliveryAttemptRecord,
  type PendingAction,
} from './tar-logger.js';
import {
  type ActionOperationRegistry,
} from '../contracts/action-operation.js';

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
  driverRegistry?: ActionDeliveryDriverRegistry;
  tarLogger?: TARLogger;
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
      options.connectionTypes,
      options.driverRegistry,
    );
    this.claimTimeoutMs = options.claimTimeoutMs ?? DEFAULT_CLAIM_TIMEOUT_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.maxAttempts = options.maxAttempts
      ?? config.actionDeliveryMaxAttempts;
    this.now = options.now ?? (() => new Date());
    this.operationRegistry = options.operationRegistry;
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
    let mappingIntent: MappingIntent | undefined;
    try {
      mappingIntent = parseMappingIntent(action.mapping_intent);
      if (mappingIntent !== undefined) {
        const resolved = await this.resolveRelationshipIntents(mappingIntent);
        mappingIntent = resolved.intent;
        payload = resolved.apply(payload);
      }
    } catch (error) {
      this.recordOutcome(
        action,
        error instanceof AppClientError &&
          error.reason === 'DATABASE_UNAVAILABLE',
        `CONTRACT: ${errorMessage(error)}`,
        null,
        null,
        'DELIVERY',
      );
      return;
    }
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
    if (!mappingIntent) {
      this.recordDeliveryAttempt({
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
      await this.persistIntent(action.operation, mappingIntent, externalId);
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

    this.recordDeliveryAttempt({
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
      if (intent !== undefined) {
        intent = (await this.resolveRelationshipIntents(intent)).intent;
      }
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
      await this.persistIntent(
        action.operation ?? '',
        intent,
        action.delivery_external_id,
      );
      this.recordDeliveryAttempt({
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
    operation: string,
    intent: MappingIntent,
    externalId: string,
  ): Promise<void> {
    if (operation === 'learning.deactivateEmployee') {
      if (
        intent.sourceSystem === undefined ||
        intent.sourceExternalId === undefined
      ) {
        throw new Error(
          'APP_CLIENT: Deactivation requires source mapping identity',
        );
      }
      try {
        this.db.finalizeEmployeeAbsence({
          entityId: intent.entityId,
          internalId: intent.internalId,
          sourceSystem: intent.sourceSystem,
          sourceExternalId: intent.sourceExternalId,
          targetSystem: intent.targetSystem,
          targetExternalId: externalId,
        });
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        if (
          code === 'SQLITE_BUSY' ||
          code === 'SQLITE_LOCKED' ||
          code === 'SQLITE_BUSY_RECOVERY'
        ) {
          throw new AppClientError(
            'finalizeEmployeeAbsence',
            'DATABASE_UNAVAILABLE',
            error,
          );
        }
        throw error;
      }
      return;
    }
    if (this.options.appClient.persistDeliveryState !== undefined) {
      await this.options.appClient.persistDeliveryState(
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
    this.recordDeliveryAttempt({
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
    this.db.updateSyncBootstrapDeliveryStatus(action.transaction_id);
    this.db.updateSyncProcessDeliveryStatus(action.transaction_id);
  }

  private recordStaleAttempt(action: PendingAction): void {
    const exhausted = action.delivery_attempts >= this.maxAttempts;
    const ambiguous = action.delivery_phase === 'DELIVERY';
    const message = ambiguous
      ? 'AMBIGUOUS: Action Delivery was interrupted after claiming the Action'
      : 'MAPPING_PERSISTENCE: retry was interrupted before completion';
    this.recordDeliveryAttempt({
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

  private recordDeliveryAttempt(record: DeliveryAttemptRecord): void {
    this.tarLogger.recordDeliveryAttempt(this.db, record);
    this.db.updateSyncBootstrapDeliveryStatus(record.transactionId);
    this.db.updateSyncProcessDeliveryStatus(record.transactionId);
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
  connectionTypes: Readonly<Record<string, ActionDeliveryConnectionType>> = {},
  configuredRegistry?: ActionDeliveryDriverRegistry,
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

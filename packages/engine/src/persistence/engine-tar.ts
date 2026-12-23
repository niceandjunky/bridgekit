// SPDX-License-Identifier: Apache-2.0
import {
  TriggerLogError,
  WebhookDeduplicationCacheError,
  type AppPersistence,
  type AsyncAppPersistence,
  type AsyncAppPersistenceTransaction,
  type ActionDefinition,
  type PendingAction,
  type TarPersistenceEffects,
} from './app-persistence-contract.js';
import { validateActionDependencies } from '../contracts/action-dependency.js';
import type { ActionOperation } from '../contracts/action-operation.js';
import type { DesireActionIdentity } from '../contracts/desire-generation.js';
import type {
  CompleteSyncTriggerProcessingInput,
  RecordSyncBootstrapActivationInput,
} from '../contracts/sync-persistence.js';
import type {
  SyncStorageTarMaterializationCapabilities,
} from './sync-storage-capabilities.js';

const DEFAULT_WEBHOOK_DEDUPLICATION_TTL_MS = 60 * 60 * 1000;

export interface AcceptWebhookInput {
  readonly transactionId: string;
  readonly sourceSystem: string;
  readonly eventType: string;
  readonly sourceId: string;
  readonly rawPayload: unknown;
  readonly deduplicationTtlMs?: number;
}

export interface AcceptWebhookResult {
  readonly outcome: 'ACCEPTED' | 'DUPLICATE';
}

export interface ClaimTriggersInput {
  readonly staleBefore: string;
  readonly limit: number;
  readonly maxAttempts: number;
}

export interface ClaimedTrigger {
  readonly transactionId: string;
  readonly sourceSystem: string;
  readonly eventType: string;
  readonly rawPayload: unknown;
  readonly rawPayloadError?: string;
  readonly processingAttempt: number;
}

export type CompleteTriggerInput =
  | {
      readonly transactionId: string;
      readonly outcome: 'SUCCESS';
      readonly actions: readonly ActionDefinition[];
      readonly mappings?:
        CompleteSyncTriggerProcessingInput['mappings'];
      readonly desires?: CompleteSyncTriggerProcessingInput['desires'];
    }
  | {
      readonly transactionId: string;
      readonly outcome: 'RETRY' | 'FAILED';
      readonly error: string;
    };

export interface ClaimActionsInput {
  readonly staleBefore: string;
  readonly limit: number;
  readonly maxAttempts: number;
  readonly excludeActionIds?: readonly string[];
  readonly now?: string;
}

export interface ClaimedAction {
  readonly actionId: string;
  readonly transactionId: string;
  readonly actionIndex: number;
  readonly targetSystem: string;
  readonly transformedPayload: unknown;
  readonly transformedPayloadError?: string;
  readonly idempotencyKey: string;
  readonly operation: ActionOperation | null;
  readonly targetId: string | null;
  readonly mappingIntent: unknown;
  readonly dependencyActionIndexes: readonly number[];
  readonly deliveryAttempt: number;
  readonly deliveryPhase: 'DELIVERY' | 'MAPPING_PERSISTENCE';
  readonly deliveryHttpStatus: number | null;
  readonly deliveryExternalId: string | null;
  readonly deliveryResponsePayload: unknown;
}

export interface ClaimedActionBatch extends Array<ClaimedAction> {
  readonly settledCount: number;
}

export interface RecordActionOutcomeInput {
  readonly action: ClaimedAction;
  readonly maxAttempts?: number;
  readonly outcome: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING';
  readonly ambiguous?: boolean;
  readonly phase?: 'DELIVERY' | 'MAPPING_PERSISTENCE';
  readonly idempotencyKey?: string;
  readonly httpStatus: number | null;
  readonly responsePayload: unknown;
  readonly message?: string;
  readonly nextPhase?: 'DELIVERY' | 'MAPPING_PERSISTENCE';
  readonly deliveryCompleted?: {
    readonly at: string;
    readonly httpStatus: number | null;
    readonly responsePayload: unknown;
    readonly externalId?: string;
  };
  readonly retryHint?: Readonly<{ retryAfterMs: number }>;
  readonly nextAttemptAt?: string;
  readonly retryHintMs?: number;
  readonly delaySource?: 'server' | 'vendor' | 'fallback';
  readonly clearDeliveryResponsePayload?: boolean;
}

export interface RecordedActionOutcome {
  readonly actionId: string;
  readonly transactionId: string;
  readonly actionIndex: number;
  readonly attemptNumber: number;
  readonly status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING';
  readonly httpStatus: number | null;
  readonly responsePayload: unknown;
  readonly nextAttemptAt?: string;
}

export interface RecordWorkerFailureInput {
  readonly transactionId: string;
  readonly workerName: string;
  readonly message: string;
}

export interface SyncEngineTar {
  acceptWebhook(input: AcceptWebhookInput): AcceptWebhookResult;
  claimTriggers(input: ClaimTriggersInput): ClaimedTrigger[];
  completeTrigger(input: CompleteTriggerInput): void;
  claimActions(input: ClaimActionsInput): ClaimedActionBatch;
  recordActionOutcome(
    input: RecordActionOutcomeInput,
  ): RecordedActionOutcome;
  recordWorkerFailure(input: RecordWorkerFailureInput): void;
}

export interface AsyncEngineTar {
  acceptWebhook(input: AcceptWebhookInput): Promise<AcceptWebhookResult>;
  claimTriggers(input: ClaimTriggersInput): Promise<ClaimedTrigger[]>;
  completeTrigger(input: CompleteTriggerInput): Promise<void>;
  claimActions(input: ClaimActionsInput): Promise<ClaimedActionBatch>;
  recordActionOutcome(
    input: RecordActionOutcomeInput,
  ): Promise<RecordedActionOutcome>;
  recordWorkerFailure(input: RecordWorkerFailureInput): Promise<void>;
}

export type EngineTar = SyncEngineTar | AsyncEngineTar;

export interface WebhookEngineTar {
  acceptWebhook(
    input: AcceptWebhookInput,
  ): AcceptWebhookResult | Promise<AcceptWebhookResult>;
}

type MaybePromise<Result> = Result | Promise<Result>;
type MaybeAsyncMethod<Method> = Method extends
  (...parameters: infer Parameters) => infer Result
  ? (...parameters: Parameters) => MaybePromise<Awaited<Result>>
  : never;

type MaybeAsyncTarPersistenceEffects = {
  [Method in keyof TarPersistenceEffects]:
    MaybeAsyncMethod<TarPersistenceEffects[Method]>;
};

export interface TarActionPersistence {
  logAction(
    transactionId: string,
    actionIndex: number,
    targetSystem: string,
    transformedPayload: unknown,
    operation?: ActionOperation,
    targetId?: string,
    mappingIntent?: ActionDefinition['mappingIntent'],
    dependencyActionIndexes?: ActionDefinition['dependencyActionIndexes'],
  ): MaybePromise<string>;
}

export type EngineTarPersistenceEffects =
  & MaybeAsyncTarPersistenceEffects
  & {
    isActionEligibleForDelivery(actionId: string): MaybePromise<boolean>;
    updateDeliveryStatus(transactionId: string): MaybePromise<void>;
    completeTriggerProcessing(
      input: CompleteSyncTriggerProcessingInput,
    ): MaybePromise<void>;
    claimWebhookDeduplication(
      sourceSystem: string,
      sourceId: string,
      expiresBefore: string,
    ): MaybePromise<boolean>;
  };

type WebhookAcceptancePersistenceEffects = Pick<
  EngineTarPersistenceEffects,
  'claimWebhookDeduplication' | 'logTrigger'
>;

type TriggerClaimPersistenceEffects = Pick<
  EngineTarPersistenceEffects,
  'listPendingTriggers' | 'claimTrigger' | 'updateTriggerStatus'
>;

export type TriggerCompletionPersistenceEffects = Pick<
  EngineTarPersistenceEffects,
  'logAction' | 'updateTriggerStatus'
> & {
  replaceTriggerMapping(
    mapping: CompleteSyncTriggerProcessingInput['mappings'][number],
  ): MaybePromise<void>;
  linkActionToDesire(identity: DesireActionIdentity): MaybePromise<void>;
  linkActionToCurrentDesire(
    input: CurrentDesireActionLink,
  ): MaybePromise<void>;
  completeTriggerLifecycle(transactionId: string): MaybePromise<void>;
};

export interface CurrentDesireActionLink {
  readonly transactionId: string;
  readonly actionIndex: number;
  readonly entityId: string;
  readonly internalId: string;
  readonly targetSystemId: string;
}

export type EngineTarStorage = EngineTarPersistenceEffects;

export function createEngineTarPersistenceEffects(
  tar: MaybeAsyncTarPersistenceEffects,
  effects: Omit<
    EngineTarPersistenceEffects,
    keyof MaybeAsyncTarPersistenceEffects
  >,
): EngineTarPersistenceEffects {
  return {
    loadTriggerStatus: (transactionId) =>
      tar.loadTriggerStatus(transactionId),
    listPendingTriggers: (staleBefore, limit) =>
      tar.listPendingTriggers(staleBefore, limit),
    loadResult: (transactionId, actionIndex) =>
      tar.loadResult(transactionId, actionIndex),
    logTrigger: (
      transactionId,
      sourceSystem,
      eventType,
      sourceId,
      rawPayload,
    ) => tar.logTrigger(
      transactionId,
      sourceSystem,
      eventType,
      sourceId,
      rawPayload,
    ),
    logAction: (
      transactionId,
      actionIndex,
      targetSystem,
      transformedPayload,
      operation,
      targetId,
      mappingIntent,
      dependencyActionIndexes,
    ) => tar.logAction(
      transactionId,
      actionIndex,
      targetSystem,
      transformedPayload,
      operation,
      targetId,
      mappingIntent,
      dependencyActionIndexes,
    ),
    listPendingActions: (staleBefore, limit) =>
      tar.listPendingActions(staleBefore, limit),
    listActionStatuses: (transactionId) =>
      tar.listActionStatuses(transactionId),
    claimAction: (actionId) =>
      tar.claimAction(actionId),
    loadAction: (actionId) => tar.loadAction(actionId),
    recordDeliveryAttempt: (record) =>
      tar.recordDeliveryAttempt(record),
    logResult: (
      transactionId,
      actionIndex,
      httpStatus,
      responsePayload,
      status,
      message,
    ) => tar.logResult(
      transactionId,
      actionIndex,
      httpStatus,
      responsePayload,
      status,
      message,
    ),
    updateActionFromOutcome: (record) =>
      tar.updateActionFromOutcome(record),
    updateActionStatus: (
      transactionId,
      actionIndex,
      status,
      error,
    ) => tar.updateActionStatus(
      transactionId,
      actionIndex,
      status,
      error,
    ),
    claimTrigger: (transactionId, staleBefore) =>
      tar.claimTrigger(transactionId, staleBefore),
    updateTriggerStatus: (transactionId, status, error) =>
      tar.updateTriggerStatus(transactionId, status, error),
    ...effects,
  };
}

export interface SyncEngineTarAdapter {
  transaction<Result>(
    operation: (storage: EngineTarStorage) => Result,
  ): Result;
}

export interface AsyncEngineTarAdapter {
  transaction<Result>(
    operation: (storage: EngineTarStorage) => Promise<Result>,
  ): Promise<Result>;
}

export type EngineTarFailureCategory =
  | 'UNAVAILABLE'
  | 'CONFLICT'
  | 'INVALID_TRANSITION'
  | 'INTEGRITY'
  | 'UNKNOWN';

export class EngineTarPersistenceError extends Error {
  public constructor(
    public readonly category: EngineTarFailureCategory,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'EngineTarPersistenceError';
  }
}

const ENGINE_TAR_REGISTRATION = Symbol.for(
  '@niceandjunky/bridgekit/engine-tar-registration',
);

type EngineTarRegistration =
  | {
      readonly kind: 'sync';
      readonly adapter: SyncEngineTarAdapter;
    }
  | {
      readonly kind: 'async';
      readonly adapter: AsyncEngineTarAdapter;
    };

type EngineTarRegisteredHost = {
  [key: symbol]: EngineTarRegistration | undefined;
};

export function registerSyncEngineTar(
  host: object,
  adapter: SyncEngineTarAdapter,
): SyncEngineTar {
  registerEngineTar(host, { kind: 'sync', adapter });
  return createSyncEngineTar(adapter);
}

export function registerAsyncEngineTar(
  host: object,
  adapter: AsyncEngineTarAdapter,
): AsyncEngineTar {
  registerEngineTar(host, { kind: 'async', adapter });
  return createAsyncEngineTar(adapter);
}

export function getSyncEngineTar(host: object): SyncEngineTar {
  const registration = getEngineTarRegistration(host);
  if (registration?.kind !== 'sync') {
    throw new Error('Synchronous Engine TAR adapter is not registered');
  }
  return createSyncEngineTar(registration.adapter);
}

export function getAsyncEngineTar(host: object): AsyncEngineTar {
  const registration = getEngineTarRegistration(host);
  if (registration?.kind !== 'async') {
    throw new Error('Asynchronous Engine TAR adapter is not registered');
  }
  return createAsyncEngineTar(registration.adapter);
}

export function getEngineTar(host: AppPersistence): SyncEngineTar;
export function getEngineTar(host: AsyncAppPersistence): AsyncEngineTar;
export function getEngineTar(
  host: AsyncAppPersistenceTransaction,
): AsyncEngineTar;
export function getEngineTar(
  host:
    | AppPersistence
    | AsyncAppPersistence
    | AsyncAppPersistenceTransaction,
): SyncEngineTar | AsyncEngineTar;
export function getEngineTar(
  host: object,
): SyncEngineTar | AsyncEngineTar {
  const registration = getEngineTarRegistration(host);
  if (registration?.kind === 'sync') {
    return createSyncEngineTar(registration.adapter);
  }
  if (registration?.kind === 'async') {
    return createAsyncEngineTar(registration.adapter);
  }
  throw new Error('Engine TAR adapter is not registered');
}

function registerEngineTar(
  host: object,
  registration: EngineTarRegistration,
): void {
  Object.defineProperty(host, ENGINE_TAR_REGISTRATION, {
    configurable: true,
    value: registration,
  });
}

function getEngineTarRegistration(
  host: object,
): EngineTarRegistration | undefined {
  return (host as EngineTarRegisteredHost)[ENGINE_TAR_REGISTRATION];
}

export function createSyncEngineTar(
  adapter: SyncEngineTarAdapter,
): SyncEngineTar {
  return {
    acceptWebhook: (input) =>
      lifecycleSync(() => adapter.transaction((storage) =>
        syncResult(acceptWebhook(storage, input)))),
    claimTriggers: (input) =>
      lifecycleSync(() => adapter.transaction((storage) =>
        syncResult(claimTriggers(storage, input)))),
    completeTrigger: (input) =>
      lifecycleSync(() => adapter.transaction((storage) =>
        syncResult(completeTrigger(storage, input)))),
    claimActions: (input) =>
      lifecycleSync(() => adapter.transaction((storage) =>
        syncResult(claimActions(storage, input)))),
    recordActionOutcome: (input) =>
      lifecycleSync(() => adapter.transaction((storage) =>
        syncResult(recordActionOutcome(storage, input)))),
    recordWorkerFailure: (input) =>
      lifecycleSync(() => adapter.transaction((storage) =>
        syncResult(recordWorkerFailure(storage, input)))),
  };
}

export function createAsyncEngineTar(
  adapter: AsyncEngineTarAdapter,
): AsyncEngineTar {
  return {
    acceptWebhook: (input) =>
      lifecycleAsync(() => adapter.transaction((storage) =>
        Promise.resolve(acceptWebhook(storage, input)))),
    claimTriggers: (input) =>
      lifecycleAsync(() => adapter.transaction((storage) =>
        Promise.resolve(claimTriggers(storage, input)))),
    completeTrigger: (input) =>
      lifecycleAsync(() => adapter.transaction((storage) =>
        Promise.resolve(completeTrigger(storage, input)))),
    claimActions: (input) =>
      lifecycleAsync(() => adapter.transaction((storage) =>
        Promise.resolve(claimActions(storage, input)))),
    recordActionOutcome: (input) =>
      lifecycleAsync(() => adapter.transaction((storage) =>
        Promise.resolve(recordActionOutcome(storage, input)))),
    recordWorkerFailure: (input) =>
      lifecycleAsync(() => adapter.transaction((storage) =>
        Promise.resolve(recordWorkerFailure(storage, input)))),
  };
}

function acceptWebhook(
  storage: WebhookAcceptancePersistenceEffects,
  input: AcceptWebhookInput,
): MaybePromise<AcceptWebhookResult> {
  const expiresBefore = new Date(
    Date.now() - (
      input.deduplicationTtlMs ?? DEFAULT_WEBHOOK_DEDUPLICATION_TTL_MS
    ),
  ).toISOString();
  return chain(
    wrapDeduplication(() =>
      storage.claimWebhookDeduplication(
        input.sourceSystem,
        input.sourceId,
        expiresBefore,
      )),
    (claimed) => claimed
      ? chain(
          storage.logTrigger(
            input.transactionId,
            input.sourceSystem,
            input.eventType,
            input.sourceId,
            input.rawPayload,
          ),
          (inserted) => {
            if (!inserted) {
              throw new TriggerLogError(
                `Failed to log trigger: transaction ID ` +
                  `${input.transactionId} is already persisted`,
              );
            }
            return { outcome: 'ACCEPTED' as const };
          },
        )
      : { outcome: 'DUPLICATE' as const },
  );
}

function claimTriggers(
  storage: TriggerClaimPersistenceEffects,
  input: ClaimTriggersInput,
): MaybePromise<ClaimedTrigger[]> {
  const scannedTriggerIds = new Set<string>();
  const claimedTriggers: ClaimedTrigger[] = [];
  const scanCandidates = (
    candidates: Awaited<ReturnType<EngineTarStorage['listPendingTriggers']>>,
  ): MaybePromise<ClaimedTrigger[] | undefined> => {
    const unscanned = candidates.filter(
      (candidate) => !scannedTriggerIds.has(candidate.id),
    );
    if (unscanned.length === 0) return claimedTriggers;
    return chain(
      series(
        unscanned,
        (trigger) => {
          scannedTriggerIds.add(trigger.id);
          if (trigger.processing_attempts >= input.maxAttempts) {
            return chain(
              storage.updateTriggerStatus(
                trigger.id,
                'failed',
                'PROCESSING_ATTEMPTS_EXHAUSTED',
              ),
              () => undefined,
            );
          }
          return chain(
            storage.claimTrigger(trigger.id, input.staleBefore),
            (claimed) => {
              if (!claimed) return undefined;
              try {
                return {
                  transactionId: trigger.id,
                  sourceSystem: trigger.source_system,
                  eventType: trigger.event_type,
                  rawPayload: JSON.parse(trigger.raw_payload) as unknown,
                  processingAttempt: trigger.processing_attempts + 1,
                };
              } catch (error) {
                return {
                  transactionId: trigger.id,
                  sourceSystem: trigger.source_system,
                  eventType: trigger.event_type,
                  rawPayload: trigger.raw_payload,
                  rawPayloadError: error instanceof Error
                    ? error.message
                    : String(error),
                  processingAttempt: trigger.processing_attempts + 1,
                };
              }
            },
          );
        },
        (pageClaims) =>
          claimedTriggers.length + pageClaims.length >= input.limit,
      ),
      (pageClaims) => {
        claimedTriggers.push(...pageClaims);
        return claimedTriggers.length >= input.limit
          ? claimedTriggers
          : undefined;
      },
    );
  };
  const scan = (): MaybePromise<ClaimedTrigger[]> => {
    while (true) {
      const candidates = storage.listPendingTriggers(
        input.staleBefore,
        input.limit + scannedTriggerIds.size,
      );
      if (isPromiseLike(candidates)) {
        return candidates
          .then(scanCandidates)
          .then((claims) => claims ?? scan());
      }
      const claims = scanCandidates(candidates);
      if (isPromiseLike(claims)) {
        return claims.then((resolved) => resolved ?? scan());
      }
      if (claims !== undefined) return claims;
    }
  };
  return scan();
}

function completeTrigger(
  storage: EngineTarStorage,
  input: CompleteTriggerInput,
): MaybePromise<void> {
  return chain(
    storage.loadTriggerStatus(input.transactionId),
    (status) => {
      if (status !== 'processing') {
        throw invalidTransition(
          `Trigger ${input.transactionId} is ${status ?? 'missing'}, ` +
            'expected processing',
        );
      }
      if (input.outcome === 'SUCCESS') {
        return storage.completeTriggerProcessing({
          transactionId: input.transactionId,
          mappings: input.mappings ?? [],
          actions: input.actions,
          desires: input.desires ?? [],
        });
      }
      return storage.updateTriggerStatus(
        input.transactionId,
        input.outcome === 'RETRY' ? 'pending' : 'failed',
        input.error,
      );
    },
  );
}

export function completeProcessedTrigger(
  storage: TriggerCompletionPersistenceEffects,
  input: CompleteSyncTriggerProcessingInput,
): MaybePromise<void> {
  validateActionDependencies(input.actions);
  return chain(
    series(input.mappings, (mapping) =>
      storage.replaceTriggerMapping(mapping)),
    () => chain(
      persistActionSet(storage, input.transactionId, input.actions),
      () => chain(
        series(input.desires, (desire) => {
          if (desire.observed) {
            return storage.linkActionToDesire({
              ...desire.identity,
              transactionId: input.transactionId,
              actionIndex: desire.actionIndex,
            });
          }
          return storage.linkActionToCurrentDesire({
            transactionId: input.transactionId,
            actionIndex: desire.actionIndex,
            entityId: desire.entityId,
            internalId: desire.internalId,
            targetSystemId: desire.targetSystemId,
          });
        }),
        () => chain(
          storage.completeTriggerLifecycle(input.transactionId),
          () => storage.updateTriggerStatus(
            input.transactionId,
            'processed',
          ),
        ),
      ),
    ),
  );
}

function claimActions(
  storage: EngineTarStorage,
  input: ClaimActionsInput,
): MaybePromise<ClaimedActionBatch> {
  const scannedActionIds = new Set(input.excludeActionIds ?? []);
  let settledCount = 0;
  const claimedActions: ClaimedAction[] = [];
  const scanCandidates = (
    candidates: PendingAction[],
  ): MaybePromise<ClaimedActionBatch | undefined> => {
    const unscanned = candidates.filter(
      (candidate) => !scannedActionIds.has(candidate.id),
    );
    if (unscanned.length === 0) {
      return claimedActionBatch(claimedActions, settledCount);
    }
    return chain(
      series(
        unscanned,
        (candidate) => {
          scannedActionIds.add(candidate.id);
          return chain(
            actionDependenciesSatisfied(storage, candidate),
            (dependenciesSatisfied) =>
              dependenciesSatisfied
                ? chain(
                    storage.isActionEligibleForDelivery(candidate.id),
                    (eligible) => {
                      if (!eligible) return undefined;
                      if (
                        candidate.status === 'PENDING' &&
                        candidate.delivery_next_attempt_at !== null &&
                        Date.parse(candidate.delivery_next_attempt_at) >
                          Date.parse(input.now ?? new Date().toISOString())
                      ) {
                        return undefined;
                      }
                      if (candidate.status === 'PROCESSING') {
                        return chain(
                          settleStaleAction(
                            storage,
                            candidate,
                            input.maxAttempts,
                          ),
                          () => {
                            settledCount += 1;
                            return undefined;
                          },
                        );
                      }
                      if (candidate.delivery_attempts >= input.maxAttempts) {
                        return chain(
                          exhaustActionDelivery(storage, candidate),
                          () => chain(
                            storage.updateDeliveryStatus(
                              candidate.transaction_id,
                            ),
                            () => {
                              settledCount += 1;
                              return undefined;
                            },
                          ),
                        );
                      }
                      return chain(
                        storage.claimAction(candidate.id),
                        (claimed) => claimed
                          ? chain(
                              storage.loadAction(candidate.id),
                              (action) => action === undefined
                                ? undefined
                                : toClaimedAction(action),
                            )
                          : undefined,
                      );
                    },
                  )
                : undefined,
          );
        },
        (pageClaims) =>
          claimedActions.length + pageClaims.length + settledCount
            >= input.limit,
      ),
      (pageClaims) => {
        claimedActions.push(...pageClaims);
        return claimedActions.length + settledCount >= input.limit
          ? claimedActionBatch(claimedActions, settledCount)
          : undefined;
      },
    );
  };
  const scan = (): MaybePromise<ClaimedActionBatch> => {
    while (true) {
      const candidates = storage.listPendingActions(
        input.staleBefore,
        input.limit + scannedActionIds.size,
      );
      if (isPromiseLike(candidates)) {
        return candidates
          .then(scanCandidates)
          .then((batch) => batch ?? scan());
      }
      const batch = scanCandidates(candidates);
      if (isPromiseLike(batch)) {
        return batch.then((resolved) => resolved ?? scan());
      }
      if (batch !== undefined) return batch;
    }
  };
  return scan();
}

export function persistActionSet(
  tar: TarActionPersistence,
  transactionId: string,
  actions: readonly ActionDefinition[],
): MaybePromise<void> {
  validateActionDependencies(actions);
  return chain(
    series(actions, (action) => tar.logAction(
      transactionId,
      action.actionIndex,
      action.targetSystem,
      action.transformedPayload,
      action.operation,
      action.targetId,
      action.mappingIntent,
      action.dependencyActionIndexes,
    )),
    () => undefined,
  );
}

export function materializeSyncBootstrapActivationTar(
  storage: Pick<
    SyncStorageTarMaterializationCapabilities,
    'materializeTrigger' | 'materializeAction' | 'resetDeliveryError'
  >,
  input: RecordSyncBootstrapActivationInput,
): MaybePromise<void> {
  return chain(
    storage.materializeTrigger({
      transactionId: input.transactionId,
      sourceSystem: input.sourceSystem,
      eventType: input.eventType,
      sourceId: input.sourceId,
      rawPayload: input.payload,
      status: 'processed',
    }),
    () => chain(
      series(input.actions, (action) =>
        storage.materializeAction({
          transactionId: input.transactionId,
          actionIndex: action.actionIndex,
          action: {
            targetSystem: action.targetSystem,
            transformedPayload: action.transformedPayload,
            operation: action.operation,
            ...(action.targetId === undefined
              ? {}
              : { targetId: action.targetId }),
            ...(action.mappingIntent === undefined
              ? {}
              : { mappingIntent: action.mappingIntent }),
            ...(action.dependencyActionIndexes === undefined
              ? {}
              : {
                  dependencyActionIndexes: action.dependencyActionIndexes,
                }),
          },
        }),
      ),
      () => chain(
        storage.resetDeliveryError({
          transactionId: input.transactionId,
          deliveryStatus: input.actions.length === 0 ? 'SUCCESS' : 'PENDING',
        }),
        () => undefined,
      ),
    ),
  );
}

function exhaustActionDelivery(
  storage: EngineTarStorage,
  action: PendingAction,
): MaybePromise<void> {
  const message = 'ACTION_DELIVERY_ATTEMPTS_EXHAUSTED';
  return chain(
    storage.logResult(
      action.transaction_id,
      action.action_index,
      action.delivery_http_status,
      parseStoredJson(action.delivery_response_payload),
      'FAILED',
      message,
    ),
    () => storage.updateActionStatus(
      action.transaction_id,
      action.action_index,
      'FAILED',
      message,
    ),
  );
}

function recordWorkerFailure(
  storage: EngineTarStorage,
  input: RecordWorkerFailureInput,
): MaybePromise<void> {
  return chain(
    storage.logTrigger(
      input.transactionId,
      'bridgekit',
      `${input.workerName}-worker-failed`,
      input.transactionId,
      { message: input.message },
    ),
    (inserted) => {
      if (!inserted) {
        throw new TriggerLogError(
          `Failed to log trigger: transaction ID ` +
            `${input.transactionId} is already persisted`,
        );
      }
      return chain(
        storage.logAction(
          input.transactionId,
          0,
          'core-worker-status',
          null,
        ),
        () => chain(
          storage.logResult(
            input.transactionId,
            0,
            null,
            { error: input.message },
            'FAILED',
            `${input.workerName.toUpperCase()}_WORKER: FAILED`,
          ),
          () => chain(
            storage.updateActionStatus(
              input.transactionId,
              0,
              'FAILED',
            ),
            () => storage.updateTriggerStatus(
              input.transactionId,
              'processed',
            ),
          ),
        ),
      );
    },
  );
}

function recordActionOutcome(
  storage: EngineTarStorage,
  input: RecordActionOutcomeInput,
): MaybePromise<RecordedActionOutcome> {
  const exhausted = input.outcome === 'RETRY_PENDING'
    && input.maxAttempts !== undefined
    && input.action.deliveryAttempt >= input.maxAttempts;
  const outcome = exhausted ? 'FAILED' as const : input.outcome;
  const message = exhausted
    ? `ACTION_DELIVERY_ATTEMPTS_EXHAUSTED: ${input.message ?? 'retryable Action outcome'}`
    : input.message;
  return chain(
    storage.loadAction(input.action.actionId),
    (current) => {
      if (
        current === undefined
        || current.status !== 'PROCESSING'
        || current.delivery_attempts !== input.action.deliveryAttempt
        || current.transaction_id !== input.action.transactionId
        || current.action_index !== input.action.actionIndex
        || current.idempotency_key !== input.action.idempotencyKey
        || current.delivery_phase !== input.action.deliveryPhase
        || (
          input.idempotencyKey !== undefined
          && input.idempotencyKey !== current.idempotency_key
        )
      ) {
        throw invalidTransition(
          `Action ${input.action.actionId} is not the claimed ` +
            `attempt ${input.action.deliveryAttempt}`,
        );
      }
      const record = actionOutcomeRecord({
        ...input,
        action: toClaimedAction(current),
        outcome,
        message,
      });
      return chain(
        storage.recordDeliveryAttempt(record),
        () => chain(
          storage.logResult(
            record.transactionId,
            record.actionIndex,
            record.httpStatus,
            record.responsePayload,
            record.status,
            record.message,
          ),
          () => chain(
            storage.updateActionFromOutcome(record),
            () => chain(
              storage.updateDeliveryStatus(input.action.transactionId),
              () => chain(
                storage.loadResult(
                  input.action.transactionId,
                  input.action.actionIndex,
                ),
                (result) => recordedActionOutcome(input, result),
              ),
            ),
          ),
        ),
      );
    },
  );
}

function settleStaleAction(
  storage: EngineTarStorage,
  action: PendingAction,
  maxAttempts: number,
): MaybePromise<undefined> {
  const claimed = toClaimedAction(action);
  const ambiguous = claimed.deliveryPhase === 'DELIVERY';
  const message = ambiguous
    ? 'AMBIGUOUS: Action Delivery was interrupted after claiming the Action'
    : 'MAPPING_PERSISTENCE: retry was interrupted before completion';
  return chain(
    recordActionOutcome(storage, {
      action: claimed,
      maxAttempts,
      outcome: 'RETRY_PENDING',
      ambiguous,
      httpStatus: claimed.deliveryHttpStatus,
      message,
      responsePayload: null,
      clearDeliveryResponsePayload: true,
    }),
    () => undefined,
  );
}

function actionOutcomeRecord(
  input: RecordActionOutcomeInput,
) {
  return {
    actionId: input.action.actionId,
    transactionId: input.action.transactionId,
    actionIndex: input.action.actionIndex,
    attemptNumber: input.action.deliveryAttempt,
    phase: input.phase ?? input.action.deliveryPhase,
    status: input.outcome,
    ambiguous: input.ambiguous,
    httpStatus: input.httpStatus,
    responsePayload: input.clearDeliveryResponsePayload === true
      ? null
      : input.responsePayload,
    message: input.message,
    idempotencyKey: input.idempotencyKey ?? input.action.idempotencyKey,
    nextActionStatus: input.outcome === 'SUCCESS'
      ? 'SUCCESS' as const
      : input.outcome === 'FAILED'
        ? 'FAILED' as const
        : 'PENDING' as const,
    nextPhase: input.nextPhase,
    deliveryCompleted: input.deliveryCompleted,
    clearDeliveryResponsePayload: input.clearDeliveryResponsePayload,
    nextAttemptAt: input.outcome === 'RETRY_PENDING'
      ? input.nextAttemptAt
      : undefined,
    retryHintMs: input.retryHintMs,
    delaySource: input.delaySource,
  };
}

function recordedActionOutcome(
  input: RecordActionOutcomeInput,
  result: Awaited<ReturnType<TarPersistenceEffects['loadResult']>>,
): RecordedActionOutcome {
  if (result === undefined) {
    throw new Error('Action outcome did not persist a Result');
  }
  return {
    actionId: input.action.actionId,
    transactionId: input.action.transactionId,
    actionIndex: input.action.actionIndex,
    attemptNumber: input.action.deliveryAttempt,
    status: result.status as RecordedActionOutcome['status'],
    httpStatus: result.http_status,
    responsePayload: parseStoredJson(result.response_payload),
    ...(input.nextAttemptAt === undefined
      ? {}
      : { nextAttemptAt: input.nextAttemptAt }),
  };
}

function toClaimedAction(action: PendingAction): ClaimedAction {
  const transformedPayload = parseClaimedJson(action.transformed_payload);
  return {
    actionId: action.id,
    transactionId: action.transaction_id,
    actionIndex: action.action_index,
    targetSystem: action.target_system,
    transformedPayload: transformedPayload.value,
    ...(transformedPayload.error
      ? { transformedPayloadError: transformedPayload.error }
      : {}),
    idempotencyKey: action.idempotency_key,
    operation: action.operation ?? null,
    targetId: action.target_id,
    mappingIntent: parseClaimedJson(action.mapping_intent).value,
    dependencyActionIndexes: parseDependencyIndexes(
      action.dependency_action_indexes,
    ),
    deliveryAttempt: action.delivery_attempts,
    deliveryPhase: action.delivery_phase,
    deliveryHttpStatus: action.delivery_http_status,
    deliveryExternalId: action.delivery_external_id,
    deliveryResponsePayload: parseClaimedJson(
      action.delivery_response_payload,
    ).value,
  };
}

function actionDependenciesSatisfied(
  storage: EngineTarStorage,
  action: PendingAction,
): MaybePromise<boolean> {
  const dependencyIndexes = parseDependencyIndexes(
    action.dependency_action_indexes,
  );
  if (dependencyIndexes.length === 0) return true;
  return chain(
    storage.listActionStatuses(action.transaction_id),
    (statuses) => {
      const statusByIndex = new Map(
        statuses.map(({ action_index, status }) => [action_index, status]),
      );
      return dependencyIndexes.every(
        (index) => statusByIndex.get(index) === 'SUCCESS',
      );
    },
  );
}

function series<Item, Result>(
  items: readonly Item[],
  operation: (item: Item) => MaybePromise<Result | undefined>,
  shouldStop: (results: readonly Result[]) => boolean = () => false,
): MaybePromise<Result[]> {
  const results: Result[] = [];
  let index = 0;
  const next = (): MaybePromise<Result[]> => {
    while (index < items.length && !shouldStop(results)) {
      const item = items[index];
      index += 1;
      const result = operation(item);
      if (isPromiseLike(result)) {
        return result.then((resolved) => {
          if (resolved !== undefined) results.push(resolved);
          return next();
        });
      }
      if (result !== undefined) results.push(result);
    }
    return results;
  };
  return next();
}

function claimedActionBatch(
  actions: ClaimedAction[],
  settledCount: number,
): ClaimedActionBatch {
  Object.defineProperty(actions, 'settledCount', {
    value: settledCount,
    enumerable: false,
  });
  return actions as ClaimedActionBatch;
}

function chain<Input, Output>(
  input: MaybePromise<Input>,
  operation: (value: Input) => MaybePromise<Output>,
): MaybePromise<Output> {
  return isPromiseLike(input) ? input.then(operation) : operation(input);
}

function syncResult<Result>(result: MaybePromise<Result>): Result {
  if (isPromiseLike(result)) {
    throw new Error('Synchronous Engine TAR adapter returned a Promise');
  }
  return result;
}

function isPromiseLike<Result>(
  value: MaybePromise<Result>,
): value is Promise<Result> {
  return value !== null
    && (typeof value === 'object' || typeof value === 'function')
    && typeof (value as Promise<Result>).then === 'function';
}

function parseStoredJson(value: string | null): unknown {
  return value === null ? null : JSON.parse(value) as unknown;
}

function parseClaimedJson(value: string | null): {
  value: unknown;
  error?: string;
} {
  if (value === null) return { value: null };
  try {
    return { value: JSON.parse(value) as unknown };
  } catch (error) {
    return {
      value,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function parseDependencyIndexes(value: string | null): readonly number[] {
  if (value === null) return [];
  return JSON.parse(value) as number[];
}

function wrapDeduplication<Result>(
  operation: () => MaybePromise<Result>,
): MaybePromise<Result> {
  try {
    const result = operation();
    return isPromiseLike(result)
      ? result.catch((error: unknown) => {
          throw wrapDeduplicationError(error);
        })
      : result;
  } catch (error) {
    throw wrapDeduplicationError(error);
  }
}

function wrapDeduplicationError(error: unknown): WebhookDeduplicationCacheError {
  return new WebhookDeduplicationCacheError(
    error instanceof Error ? error.message : String(error),
    { cause: error },
  );
}

function invalidTransition(message: string): EngineTarPersistenceError {
  return new EngineTarPersistenceError(
    'INVALID_TRANSITION',
    message,
  );
}

function lifecycleSync<Result>(operation: () => Result): Result {
  try {
    return operation();
  } catch (error) {
    throw classifyLifecycleError(error);
  }
}

async function lifecycleAsync<Result>(
  operation: () => Promise<Result>,
): Promise<Result> {
  try {
    return await operation();
  } catch (error) {
    throw classifyLifecycleError(error);
  }
}

function classifyLifecycleError(error: unknown): Error {
  if (error instanceof EngineTarPersistenceError) return error;
  if (error instanceof WebhookDeduplicationCacheError) return error;
  const classified = error instanceof Error ? error : new Error(String(error));
  const message = classified.message.toLowerCase();
  const kind = errorKind(error);
  let category: EngineTarFailureCategory = 'UNKNOWN';
  if (
    kind === 'open'
    || kind === 'authentication'
    || kind === 'tls'
    || kind === 'timeout'
    || kind === 'connection_lost'
    || kind === 'schema'
    || /not open|closed|unavailable|connection/u.test(message)
  ) {
    category = 'UNAVAILABLE';
  } else if (/already persisted|duplicate/u.test(message)) {
    category = 'CONFLICT';
  } else if (
    kind === 'constraint'
    || /constraint|unique|foreign key|integrity|bigint/iu
      .test(message)
    || /action (?:index|dependency)/iu.test(message)
  ) {
    category = 'INTEGRITY';
  }
  return new EngineTarPersistenceError(
    category,
    classified.message,
    { cause: classified },
  );
}

function errorKind(error: unknown): string | undefined {
  if (
    error !== null
    && typeof error === 'object'
    && 'kind' in error
    && typeof error.kind === 'string'
  ) {
    return error.kind;
  }
  return undefined;
}

// SPDX-License-Identifier: Apache-2.0
import {
  WebhookDeduplicationCacheError,
  type AcceptWebhookInput,
  type AcceptWebhookResult,
  type AsyncPersistenceModule,
  type AsyncEngineTar,
  type ClaimActionsInput,
  type ClaimTriggersInput,
  type ClaimedAction,
  type ClaimedTrigger,
  type CompleteTriggerInput,
  type PendingAction,
  type RecordActionOutcomeInput,
  type RecordedActionOutcome,
  type SyncEngineTar,
  type TarPersistence,
} from './app-persistence-contract.js';

export interface SyncEngineTarStorage {
  readonly tar: Pick<
    TarPersistence,
    | 'claimAction'
    | 'claimTrigger'
    | 'listPendingTriggers'
    | 'listPendingActions'
    | 'loadAction'
    | 'loadResult'
    | 'markActionDeliveryExhausted'
    | 'logActionSet'
    | 'logTrigger'
    | 'recordDeliveryAttempt'
    | 'updateTriggerStatus'
  >;
  cacheEvent(sourceSystem: string, sourceId: string): void;
}

export interface AsyncEngineTarStorage {
  readonly tar: Pick<
    AsyncPersistenceModule<TarPersistence>,
    | 'claimAction'
    | 'claimTrigger'
    | 'listPendingTriggers'
    | 'listPendingActions'
    | 'loadAction'
    | 'loadResult'
    | 'markActionDeliveryExhausted'
    | 'logActionSet'
    | 'logTrigger'
    | 'recordDeliveryAttempt'
    | 'updateTriggerStatus'
  >;
  cacheEvent(sourceSystem: string, sourceId: string): Promise<void>;
}

export interface SyncEngineTarAdapter {
  transaction<Result>(
    operation: (storage: SyncEngineTarStorage) => Result,
  ): Result;
}

export interface AsyncEngineTarAdapter {
  transaction<Result>(
    operation: (storage: AsyncEngineTarStorage) => Promise<Result>,
  ): Promise<Result>;
}

export type {
  AcceptWebhookInput,
  AcceptWebhookResult,
  AsyncEngineTar,
  ClaimActionsInput,
  ClaimTriggersInput,
  ClaimedAction,
  ClaimedTrigger,
  CompleteTriggerInput,
  RecordActionOutcomeInput,
  RecordedActionOutcome,
  SyncEngineTar,
} from './app-persistence-contract.js';

export function createSyncEngineTar(
  adapter: SyncEngineTarAdapter,
): SyncEngineTar {
  return {
    acceptWebhook: (input) => adapter.transaction((storage) =>
      acceptWebhookSync(storage, input)),
    claimTriggers: (input) => adapter.transaction((storage) =>
      claimTriggersSync(storage, input)),
    completeTrigger: (input) => adapter.transaction((storage) =>
      completeTriggerSync(storage, input)),
    claimActions: (input) => adapter.transaction((storage) =>
      claimActionsSync(storage, input)),
    recordActionOutcome: (input) => adapter.transaction((storage) =>
      recordActionOutcomeSync(storage, input)),
  };
}

export function createAsyncEngineTar(
  adapter: AsyncEngineTarAdapter,
): AsyncEngineTar {
  return {
    acceptWebhook: (input) => adapter.transaction((storage) =>
      acceptWebhookAsync(storage, input)),
    claimTriggers: (input) => adapter.transaction((storage) =>
      claimTriggersAsync(storage, input)),
    completeTrigger: (input) => adapter.transaction((storage) =>
      completeTriggerAsync(storage, input)),
    claimActions: (input) => adapter.transaction((storage) =>
      claimActionsAsync(storage, input)),
    recordActionOutcome: (input) => adapter.transaction((storage) =>
      recordActionOutcomeAsync(storage, input)),
  };
}

function acceptWebhookSync(
  storage: SyncEngineTarStorage,
  input: AcceptWebhookInput,
): AcceptWebhookResult {
  const accepted = storage.tar.logTrigger(
    input.transactionId,
    input.sourceSystem,
    input.eventType,
    input.sourceId,
    input.rawPayload,
  );
  if (!accepted) return { outcome: 'DUPLICATE' };

  try {
    storage.cacheEvent(input.sourceSystem, input.sourceId);
  } catch (error) {
    throw wrapDeduplicationError(error);
  }
  return { outcome: 'ACCEPTED' };
}

async function acceptWebhookAsync(
  storage: AsyncEngineTarStorage,
  input: AcceptWebhookInput,
): Promise<AcceptWebhookResult> {
  const accepted = await storage.tar.logTrigger(
    input.transactionId,
    input.sourceSystem,
    input.eventType,
    input.sourceId,
    input.rawPayload,
  );
  if (!accepted) return { outcome: 'DUPLICATE' };

  try {
    await storage.cacheEvent(input.sourceSystem, input.sourceId);
  } catch (error) {
    throw wrapDeduplicationError(error);
  }
  return { outcome: 'ACCEPTED' };
}

function claimTriggersSync(
  storage: SyncEngineTarStorage,
  input: ClaimTriggersInput,
): ClaimedTrigger[] {
  const claimed: ClaimedTrigger[] = [];
  for (const trigger of storage.tar.listPendingTriggers(
    input.staleBefore,
    input.limit,
  )) {
    if (trigger.processing_attempts >= input.maxAttempts) {
      storage.tar.updateTriggerStatus(
        trigger.id,
        'failed',
        'TRIGGER_PROCESSING_ATTEMPTS_EXHAUSTED',
      );
      continue;
    }
    if (!storage.tar.claimTrigger(trigger.id, input.staleBefore)) continue;
    claimed.push({
      transactionId: trigger.id,
      sourceSystem: trigger.source_system,
      eventType: trigger.event_type,
      rawPayload: JSON.parse(trigger.raw_payload) as unknown,
      processingAttempt: trigger.processing_attempts + 1,
    });
  }
  return claimed;
}

async function claimTriggersAsync(
  storage: AsyncEngineTarStorage,
  input: ClaimTriggersInput,
): Promise<ClaimedTrigger[]> {
  const claimed: ClaimedTrigger[] = [];
  const triggers = await storage.tar.listPendingTriggers(
    input.staleBefore,
    input.limit,
  );
  for (const trigger of triggers) {
    if (trigger.processing_attempts >= input.maxAttempts) {
      await storage.tar.updateTriggerStatus(
        trigger.id,
        'failed',
        'TRIGGER_PROCESSING_ATTEMPTS_EXHAUSTED',
      );
      continue;
    }
    if (!await storage.tar.claimTrigger(trigger.id, input.staleBefore)) {
      continue;
    }
    claimed.push({
      transactionId: trigger.id,
      sourceSystem: trigger.source_system,
      eventType: trigger.event_type,
      rawPayload: JSON.parse(trigger.raw_payload) as unknown,
      processingAttempt: trigger.processing_attempts + 1,
    });
  }
  return claimed;
}

function completeTriggerSync(
  storage: SyncEngineTarStorage,
  input: CompleteTriggerInput,
): void {
  if (input.outcome === 'SUCCESS') {
    storage.tar.logActionSet(input.transactionId, input.actions);
    storage.tar.updateTriggerStatus(input.transactionId, 'processed');
    return;
  }
  storage.tar.updateTriggerStatus(
    input.transactionId,
    input.outcome === 'RETRY' ? 'pending' : 'failed',
    input.error,
  );
}

async function completeTriggerAsync(
  storage: AsyncEngineTarStorage,
  input: CompleteTriggerInput,
): Promise<void> {
  if (input.outcome === 'SUCCESS') {
    await storage.tar.logActionSet(input.transactionId, input.actions);
    await storage.tar.updateTriggerStatus(input.transactionId, 'processed');
    return;
  }
  await storage.tar.updateTriggerStatus(
    input.transactionId,
    input.outcome === 'RETRY' ? 'pending' : 'failed',
    input.error,
  );
}

function claimActionsSync(
  storage: SyncEngineTarStorage,
  input: ClaimActionsInput,
): ClaimedAction[] {
  const claimed: ClaimedAction[] = [];
  for (const candidate of storage.tar.listPendingActions(
    input.staleBefore,
    input.limit,
  )) {
    if (candidate.delivery_attempts >= input.maxAttempts) {
      storage.tar.markActionDeliveryExhausted(candidate);
      continue;
    }
    if (!storage.tar.claimAction(candidate.id, input.staleBefore)) continue;
    const action = storage.tar.loadAction(candidate.id);
    if (action !== undefined) claimed.push(toClaimedAction(action));
  }
  return claimed;
}

async function claimActionsAsync(
  storage: AsyncEngineTarStorage,
  input: ClaimActionsInput,
): Promise<ClaimedAction[]> {
  const claimed: ClaimedAction[] = [];
  const candidates = await storage.tar.listPendingActions(
    input.staleBefore,
    input.limit,
  );
  for (const candidate of candidates) {
    if (candidate.delivery_attempts >= input.maxAttempts) {
      await storage.tar.markActionDeliveryExhausted(candidate);
      continue;
    }
    if (!await storage.tar.claimAction(candidate.id, input.staleBefore)) {
      continue;
    }
    const action = await storage.tar.loadAction(candidate.id);
    if (action !== undefined) claimed.push(toClaimedAction(action));
  }
  return claimed;
}

function recordActionOutcomeSync(
  storage: SyncEngineTarStorage,
  input: RecordActionOutcomeInput,
): RecordedActionOutcome {
  storage.tar.recordDeliveryAttempt({
    ...actionOutcomeRecord(input),
  });
  return recordedActionOutcome(
    input,
    storage.tar.loadResult(
      input.action.transactionId,
      input.action.actionIndex,
    ),
  );
}

async function recordActionOutcomeAsync(
  storage: AsyncEngineTarStorage,
  input: RecordActionOutcomeInput,
): Promise<RecordedActionOutcome> {
  await storage.tar.recordDeliveryAttempt(actionOutcomeRecord(input));
  return recordedActionOutcome(
    input,
    await storage.tar.loadResult(
      input.action.transactionId,
      input.action.actionIndex,
    ),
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
    phase: input.action.deliveryPhase,
    status: input.outcome,
    ambiguous: input.ambiguous,
    httpStatus: input.httpStatus,
    responsePayload: input.responsePayload,
    message: input.message,
    idempotencyKey: input.action.idempotencyKey,
    nextActionStatus: input.outcome === 'SUCCESS'
      ? 'SUCCESS' as const
      : input.outcome === 'FAILED'
        ? 'FAILED' as const
        : 'PENDING' as const,
    nextPhase: input.nextPhase,
    deliveryCompleted: input.deliveryCompleted,
  };
}

function recordedActionOutcome(
  input: RecordActionOutcomeInput,
  result: Awaited<ReturnType<TarPersistence['loadResult']>>,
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
  };
}

function toClaimedAction(
  action: PendingAction | undefined,
): ClaimedAction {
  if (action === undefined) {
    throw new Error('Claimed Action no longer exists');
  }
  return {
    actionId: action.id,
    transactionId: action.transaction_id,
    actionIndex: action.action_index,
    targetSystem: action.target_system,
    transformedPayload: parseStoredJson(action.transformed_payload),
    idempotencyKey: action.idempotency_key,
    operation: action.operation ?? null,
    targetId: action.target_id,
    mappingIntent: parseStoredJson(action.mapping_intent),
    dependencyActionIndexes: parseDependencyIndexes(
      action.dependency_action_indexes,
    ),
    deliveryAttempt: action.delivery_attempts,
    deliveryPhase: action.delivery_phase,
  };
}

function parseStoredJson(value: string | null): unknown {
  return value === null ? null : JSON.parse(value) as unknown;
}

function parseDependencyIndexes(value: string | null): readonly number[] {
  if (value === null) return [];
  return JSON.parse(value) as number[];
}

function wrapDeduplicationError(error: unknown): WebhookDeduplicationCacheError {
  return new WebhookDeduplicationCacheError(
    error instanceof Error ? error.message : String(error),
    { cause: error },
  );
}

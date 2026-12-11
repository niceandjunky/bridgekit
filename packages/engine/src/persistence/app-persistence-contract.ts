// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceContribution,
  AsyncEntityPersistenceDatabase,
} from '../contracts/entity-persistence.js';
import type {
  CompleteReconciliationCommand,
  SyncPersistenceContributions,
  SyncPersistenceContributionsFactory,
  SyncPersistenceModule,
  SyncPersistenceOccurrenceResult,
} from '../contracts/sync-persistence.js';
import type {
  DatabaseConnectionType,
  DatabaseSystemConnection,
} from '../contracts/action-delivery-driver.js';
import type { ActionOperation } from '../contracts/action-operation.js';
import type { MappingIntent } from '../contracts/process-reaction.js';

export class TriggerLogError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'TriggerLogError';
  }
}

export class WebhookDeduplicationCacheError extends Error {
  public constructor(
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'WebhookDeduplicationCacheError';
  }
}

export function checkAppPersistenceHealth(
  persistence: Pick<AppPersistence, 'checkHealth'>,
): void {
  persistence.checkHealth();
}

export type DatabaseDialect = DatabaseConnectionType;

export interface PendingTrigger {
  id: string;
  source_system: string;
  event_type: string;
  raw_payload: string;
  processing_attempts: number;
}

export interface StoredResult {
  status: string;
  http_status: number | null;
  response_payload: string | null;
}

export interface ActionDefinition {
  actionIndex: number;
  targetSystem: string;
  transformedPayload: unknown;
  operation: ActionOperation;
  targetId?: string;
  mappingIntent?: MappingIntent;
  dependencyActionIndexes?: readonly number[];
}

export interface PendingAction {
  id: string;
  transaction_id: string;
  action_index: number;
  target_system: string;
  transformed_payload: string;
  status: 'PENDING' | 'PROCESSING';
  idempotency_key: string;
  operation: ActionOperation;
  target_id: string | null;
  mapping_intent: string | null;
  dependency_action_indexes: string | null;
  delivery_attempts: number;
  delivery_phase: 'DELIVERY' | 'MAPPING_PERSISTENCE';
  delivery_completed_at: string | null;
  delivery_http_status: number | null;
  delivery_external_id: string | null;
  delivery_response_payload: string | null;
}

export interface DeliveryAttemptRecord {
  actionId: string;
  transactionId: string;
  actionIndex: number;
  attemptNumber: number;
  phase: 'DELIVERY' | 'MAPPING_PERSISTENCE';
  status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING';
  ambiguous?: boolean;
  httpStatus: number | null;
  responsePayload: unknown;
  message?: string;
  idempotencyKey?: string;
  nextActionStatus: 'PENDING' | 'SUCCESS' | 'FAILED';
  nextPhase?: 'DELIVERY' | 'MAPPING_PERSISTENCE';
  deliveryCompleted?: {
    at: string;
    httpStatus: number | null;
    responsePayload: unknown;
    externalId?: string;
  };
}

export interface TarPersistence {
  listPendingTriggers(
    staleBefore: string,
    limit: number,
  ): PendingTrigger[];
  loadResult(
    transactionId: string,
    actionIndex: number,
  ): StoredResult | undefined;
  logActionSet(
    transactionId: string,
    actions: readonly ActionDefinition[],
  ): void;
  logTrigger(
    transactionId: string,
    sourceSystem: string,
    eventType: string,
    sourceId: string,
    rawPayload: unknown,
  ): boolean;
  logAction(
    transactionId: string,
    actionIndex: number,
    targetSystem: string,
    transformedPayload: unknown,
    operation?: ActionOperation,
    targetId?: string,
    mappingIntent?: MappingIntent,
    dependencyActionIndexes?: readonly number[],
  ): string;
  listPendingActions(staleBefore: string, limit: number): PendingAction[];
  claimAction(actionId: string, staleBefore?: string): boolean;
  loadAction(actionId: string): PendingAction | undefined;
  recordDeliveryAttempt(record: DeliveryAttemptRecord): void;
  markActionDeliveryExhausted(action: PendingAction): void;
  logResult(
    transactionId: string,
    actionIndex: number,
    httpStatus: number | null,
    responsePayload: unknown,
    status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING',
    message?: string | null,
  ): void;
  updateActionStatus(
    transactionId: string,
    actionIndex: number,
    status: 'PENDING' | 'FAILED' | 'PROCESSING' | 'SUCCESS',
  ): void;
  claimTrigger(transactionId: string, staleBefore?: string): boolean;
  updateTriggerStatus(
    transactionId: string,
    status: 'pending' | 'processing' | 'processed' | 'failed',
    error?: string,
  ): void;
}

export interface AcceptWebhookInput {
  readonly transactionId: string;
  readonly sourceSystem: string;
  readonly eventType: string;
  readonly sourceId: string;
  readonly rawPayload: unknown;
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
  readonly processingAttempt: number;
}

export type CompleteTriggerInput =
  | {
      readonly transactionId: string;
      readonly outcome: 'SUCCESS';
      readonly actions: readonly ActionDefinition[];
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
}

export interface ClaimedAction {
  readonly actionId: string;
  readonly transactionId: string;
  readonly actionIndex: number;
  readonly targetSystem: string;
  readonly transformedPayload: unknown;
  readonly idempotencyKey: string;
  readonly operation: ActionOperation | null;
  readonly targetId: string | null;
  readonly mappingIntent: unknown;
  readonly dependencyActionIndexes: readonly number[];
  readonly deliveryAttempt: number;
  readonly deliveryPhase: 'DELIVERY' | 'MAPPING_PERSISTENCE';
}

export interface RecordActionOutcomeInput {
  readonly action: ClaimedAction;
  readonly outcome: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING';
  readonly ambiguous?: boolean;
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
}

export interface RecordedActionOutcome {
  readonly actionId: string;
  readonly transactionId: string;
  readonly actionIndex: number;
  readonly attemptNumber: number;
  readonly status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING';
  readonly httpStatus: number | null;
  readonly responsePayload: unknown;
}

export interface SyncEngineTar {
  acceptWebhook(input: AcceptWebhookInput): AcceptWebhookResult;
  claimTriggers(input: ClaimTriggersInput): ClaimedTrigger[];
  completeTrigger(input: CompleteTriggerInput): void;
  claimActions(input: ClaimActionsInput): ClaimedAction[];
  recordActionOutcome(
    input: RecordActionOutcomeInput,
  ): RecordedActionOutcome;
}

export interface AsyncEngineTar {
  acceptWebhook(input: AcceptWebhookInput): Promise<AcceptWebhookResult>;
  claimTriggers(input: ClaimTriggersInput): Promise<ClaimedTrigger[]>;
  completeTrigger(input: CompleteTriggerInput): Promise<void>;
  claimActions(input: ClaimActionsInput): Promise<ClaimedAction[]>;
  recordActionOutcome(
    input: RecordActionOutcomeInput,
  ): Promise<RecordedActionOutcome>;
}

export interface PersistenceRunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface PersistenceStatement {
  run(...parameters: unknown[]): PersistenceRunResult;
  get<Row = unknown>(...parameters: unknown[]): Row | undefined;
  all<Row = unknown>(...parameters: unknown[]): Row[];
}

export interface SyncObservability {
  schedules: Array<{
    processName: string;
    enabled: boolean;
    nextDueAt: string;
    activeRunId: string | null;
    leaseOwner: string | null;
    leaseExpiresAt: string | null;
  }>;
  activeRuns: Array<{
    id: string;
    processName: string;
    phase: string;
    attempts: number;
    leaseOwner: string | null;
    leaseExpiresAt: string | null;
    updatedAt: string;
  }>;
  snapshots: {
    success: number;
    incomplete: number;
    records: number;
  };
  actions: {
    pending: number;
    processing: number;
    success: number;
    failed: number;
    retryPending: number;
    ambiguous: number;
    superseded: number;
  };
  oldestReviewCase: {
    id: string;
    syncRunId: string;
    source: 'NORMAL_SYNC' | 'BOOTSTRAP';
    reason: string;
    createdAt: string;
  } | null;
}

export interface SetSyncProcessPhaseCommand {
  kind: 'SET_SYNC_PROCESS_PHASE';
  syncRunId: string;
  leaseOwner: string;
  leaseFenceAt?: string;
  phase: 'POLLING' | 'RECONCILING' | 'ACTIONS_READY';
  pollingRunId?: string;
  reconciliationRunId?: string;
}

export interface CompleteSyncClaimCommand {
  kind: 'COMPLETE_SYNC_CLAIM';
  syncRunId: string;
  leaseOwner: string;
  leaseFenceAt?: string;
  pollingRunId: string;
  reconciliationRunId: string;
  sourceSystemId: string;
  targetSystemId: string;
  entityId: string;
  result: CompleteReconciliationCommand['result'];
}

export interface InternalSyncSchedulePersistence {
  lockSyncSchedule(processName: string): void;
  advanceSyncProcess(
    input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult;
  completeSyncClaim(
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult;
}

type AsyncPersistenceMethod<Method> = Method extends
  (...parameters: infer Parameters) => infer Result
  ? (...parameters: Parameters) => Promise<Awaited<Result>>
  : Method;

export type AsyncPersistenceModule<Module extends object> = {
  [Method in keyof Module]: AsyncPersistenceMethod<Module[Method]>;
};

export interface AppPersistence {
  readonly driver: 'sqlite';
  readonly open: boolean;
  readonly engineTar: SyncEngineTar;
  readonly tar: TarPersistence;
  readonly sync: SyncPersistenceModule & InternalSyncSchedulePersistence;
  transaction<T>(operation: () => T): () => T;
  resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): string | undefined;
  resolveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): string | undefined;
  getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): {
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined;
  replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): void;
  updateDeliveredProjection(
    entityId: string,
    internalId: string,
    targetSystem: string,
    projection: Readonly<Record<string, unknown>>,
  ): void;
  archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): void;
  archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): void;
  isDuplicate(sourceSystem: string, sourceId: string, ttlMs: number): boolean;
  cacheEvent(sourceSystem: string, sourceId: string): void;
  acceptWebhookTrigger(
    transactionId: string,
    sourceSystem: string,
    eventType: string,
    sourceId: string,
    rawPayload: unknown,
  ): boolean;
  deleteExpiredRecords(retentionDays: number): number;
  deleteExpiredSyncRecords(retentionDays: number): number;
  getSyncObservability(): SyncObservability;
  checkHealth(): void;
  close(): void;
}

export interface AsyncAppPersistenceSession
  extends AsyncEntityPersistenceDatabase {
  readonly dialect: DatabaseDialect;
  transaction<Result>(
    operation: (
      transaction: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result>;
  readonlyTransaction?<Result>(
    operation: (
      transaction: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result>;
  health(): Promise<{
    dialect: DatabaseDialect;
    healthy: true;
  }>;
  close(): Promise<void>;
}

export interface AsyncAppPersistenceTransaction {
  readonly engineTar: AsyncEngineTar;
  readonly tar: AsyncPersistenceModule<TarPersistence>;
  readonly sync: AsyncPersistenceModule<
    SyncPersistenceModule & InternalSyncSchedulePersistence
  >;
  execute<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    parameters?: readonly unknown[],
  ): Promise<{ rows: Row[]; affectedRows: number }>;
  resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): Promise<string | undefined>;
  resolveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<string | undefined>;
  getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<{
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined>;
  replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void>;
  updateDeliveredProjection(
    entityId: string,
    internalId: string,
    targetSystem: string,
    projection: Readonly<Record<string, unknown>>,
  ): Promise<void>;
  archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<void>;
  archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void>;
  isDuplicate(
    sourceSystem: string,
    sourceId: string,
    ttlMs: number,
  ): Promise<boolean>;
  cacheEvent(sourceSystem: string, sourceId: string): Promise<void>;
  acceptWebhookTrigger(
    transactionId: string,
    sourceSystem: string,
    eventType: string,
    sourceId: string,
    rawPayload: unknown,
  ): Promise<boolean>;
  deleteExpiredRecords(retentionDays: number): Promise<number>;
  deleteExpiredSyncRecords(retentionDays: number): Promise<number>;
  getSyncObservability(): Promise<SyncObservability>;
}

export interface AsyncAppPersistence
  extends AsyncAppPersistenceTransaction, AsyncEntityPersistenceDatabase {
  readonly driver: AsyncAppPersistenceSession['dialect'];
  readonly open: boolean;
  transaction<Result>(
    operation: (
      transaction: AsyncAppPersistenceTransaction,
    ) => Promise<Result>,
  ): Promise<Result>;
  migrate(
    contribution: AsyncEntityPersistenceContribution,
    registry?: unknown,
  ): Promise<void>;
  checkHealth(): Promise<{
    dialect: AsyncAppPersistenceSession['dialect'];
    healthy: true;
  }>;
  close(): Promise<void>;
}

export type SyncPersistenceContributionsProvider =
  | SyncPersistenceContributions
  | SyncPersistenceContributionsFactory;

export type AsyncAppPersistenceSessionFactory = (
  connection: DatabaseSystemConnection,
) => Promise<AsyncAppPersistenceSession>;

export interface AppPersistenceOptions {
  driver: DatabaseDialect;
  connection: string;
  entityPersistence?: AsyncEntityPersistenceContribution;
  syncContributions?: SyncPersistenceContributionsProvider;
  session?: AsyncAppPersistenceSession;
  databaseConfiguration?: DatabaseSystemConnection;
  sessionFactory?: AsyncAppPersistenceSessionFactory;
  sessionModule?: string;
}

export type OpenedSyncPersistence =
  | (SyncPersistenceModule & { close(): Promise<void> })
  | (AsyncPersistenceModule<SyncPersistenceModule> & {
      readonly asynchronous: true;
      close(): Promise<void>;
    });

export interface OpenSyncPersistenceOptions {
  driver: DatabaseDialect;
  connection: string;
  entityPersistence?: AsyncEntityPersistenceContribution;
  readonly?: boolean;
  session?: AsyncAppPersistenceSession;
  databaseConfiguration?: DatabaseSystemConnection;
  sessionFactory?: AsyncAppPersistenceSessionFactory;
  sessionModule?: string;
}

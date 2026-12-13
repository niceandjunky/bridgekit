// SPDX-License-Identifier: Apache-2.0
import type {
  ArchiveMappingByExternalIdInput,
  ArchiveMappingInput,
  RecordDeliveredProjectionInput,
  ReplaceMappingInput,
  ResolveCanonicalIdentityInput,
  UpdateDesiredProjectionInput,
} from './engine-identity-state.js';
import type {
  DesireActionIdentity,
  DesireObservation,
  DesireObservationResult,
} from '../contracts/desire-generation.js';
import type {
  PersistedSyncLog,
  PollingEntityRegistration,
  PollingRecord,
  PollingSystemRegistration,
  ReconciliationDesiredProjection,
  ReconciliationMappingUpdate,
  ReconciliationState,
} from '../contracts/sync-persistence.js';
import type {
  ActionDefinition,
} from './app-persistence-contract.js';

export type SyncStorageDialect =
  | 'sqlite'
  | 'postgres'
  | 'mysql'
  | 'mariadb';

export type SyncStorageCapabilityName =
  | 'schedule'
  | 'syncOccurrence'
  | 'pollingReconciliation'
  | 'bootstrap'
  | 'identityDesiredState'
  | 'syncTarMaterialization';

export interface SyncStorageOperation {
  readonly dialect: SyncStorageDialect;
  readonly capability: SyncStorageCapabilityName;
  readonly name: string;
}

export type SyncStorageSnapshot<Snapshot> =
  | {
      readonly kind: 'FOUND';
      readonly value: Snapshot;
    }
  | {
      readonly kind: 'MISSING';
    };

export type SyncStorageMutationOutcome =
  | {
      readonly kind: 'APPLIED' | 'CLAIMED';
      readonly affectedRows: number;
    }
  | {
      readonly kind: 'NO_CHANGE' | 'CONFLICT';
      readonly affectedRows: 0;
    };

export class SyncStorageOperationError extends Error {
  public readonly operation: string;
  public readonly dialect: SyncStorageDialect;

  public constructor(
    operation: SyncStorageOperation,
    cause: unknown,
  ) {
    const operationName = `${operation.capability}.${operation.name}`;
    super(
      `Sync storage operation ${operationName} failed on ` +
        `${operation.dialect}: ` +
        errorMessage(cause),
      { cause },
    );
    this.name = 'SyncStorageOperationError';
    this.operation = operationName;
    this.dialect = operation.dialect;
  }
}

export type SyncStorageMaybePromise<Result> = Result | Promise<Result>;

export interface SyncScheduleStorageSnapshot {
  readonly processName: string;
  readonly sourceSystem: string;
  readonly eventType: string;
  readonly bootstrapPolicy: 'none' | 'required-once';
  readonly recurrence: Readonly<Record<string, unknown>>;
  readonly timeZone: string;
  readonly enabled: boolean;
  readonly nextDueAt: string;
  readonly lastOccurrenceAt: string | null;
  readonly activeRunId: string | null;
  readonly bootstrapWasEnabled: boolean | null;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: string | null;
  readonly revision: number;
}

export interface UpdateSyncScheduleStorageEffect {
  readonly processName: string;
  readonly recurrence: Readonly<Record<string, unknown>>;
  readonly timeZone: string;
  readonly nextDueAt: string;
  readonly expectedRevision: number;
}

export interface RegisterSyncScheduleStorageEffect {
  readonly processName: string;
  readonly sourceSystem: string;
  readonly eventType: string;
  readonly bootstrapPolicy: 'none' | 'required-once';
  readonly recurrence: Readonly<Record<string, unknown>>;
  readonly timeZone: string;
  readonly enabled: boolean;
  readonly nextDueAt: string;
}

export interface ApplySyncScheduleBootstrapGateStorageEffect {
  readonly processName: string;
  readonly required: boolean;
}

export interface ApplySyncScheduleIntentStorageEffect {
  readonly processName: string;
  readonly bootstrapWasEnabled: boolean | null;
  readonly enabled: boolean;
  readonly revisionIncrement: 0 | 1;
  readonly nextDueAt?: string;
}

export interface AttachSyncScheduleOccurrenceStorageEffect {
  readonly processName: string;
  readonly scheduledOccurrenceAt: string;
  readonly syncRunId: string;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: string | null;
  readonly nextDueAt?: string;
}

export interface PreserveSyncScheduleOccurrenceStorageEffect {
  readonly processName: string;
  readonly nextDueAt: string;
}

export interface UpdateSyncScheduleLeaseStorageEffect {
  readonly processName: string;
  readonly syncRunId: string;
  readonly leaseOwner: string;
  readonly leaseExpiresAt: string;
}

export interface ReleaseSyncScheduleLeaseStorageEffect {
  readonly processName: string;
  readonly syncRunId: string;
  readonly leaseOwner: string;
}

export interface SyncOccurrenceStorageSnapshot {
  readonly syncRunId: string;
  readonly processName: string;
  readonly scheduledOccurrenceAt: string;
  readonly triggerId: string;
  readonly phase: string;
  readonly attempts: number;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: string | null;
  readonly completedAt: string | null;
  readonly errorMessage: string | null;
}

export interface CreateSyncOccurrenceStorageEffect {
  readonly syncRunId: string;
  readonly triggerId: string;
  readonly processName: string;
  readonly scheduledOccurrenceAt: string;
  readonly sourceSystem: string;
  readonly eventType: string;
  readonly sourceId: string;
  readonly rawPayload: Readonly<Record<string, unknown>>;
  readonly idempotencyKey: string;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: string | null;
}

export interface ClaimSyncOccurrenceStorageEffect {
  readonly syncRunId: string;
  readonly leaseOwner: string;
  readonly leaseExpiresAt: string;
  readonly now: string;
}

export interface RenewSyncOccurrenceStorageEffect {
  readonly syncRunId: string;
  readonly leaseOwner: string;
  readonly leaseExpiresAt: string;
  readonly now: string;
}

export interface ReleaseSyncOccurrenceStorageEffect {
  readonly syncRunId: string;
  readonly leaseOwner: string;
  readonly now?: string;
  readonly errorMessage: string;
}

export interface FinalizeSyncOccurrenceStorageEffect {
  readonly syncRunId: string;
  readonly phase: 'COMPLETE' | 'PARTIAL';
}

export interface SyncOccurrenceFinalizationStorageSnapshot {
  readonly syncRunId: string;
  readonly processName: string;
  readonly leaseOwner: string | null;
  readonly completedAt: string | null;
  readonly hasPendingManualReview: boolean;
  readonly hasIncompleteAction: boolean;
}

export interface SyncPollingStorageSnapshot {
  readonly pollingRunId: string;
  readonly status: string;
  readonly recordCount: number;
  readonly completedAt: string | null;
  readonly errorMessage: string | null;
  readonly syncRunId?: string | null;
  readonly systemId?: string;
  readonly entityId?: string;
}

export interface FailSyncPollingStorageEffect {
  readonly pollingRunId: string;
  readonly errorMessage: string;
}

export interface SyncPollingCompletedStorageSnapshot {
  readonly pollingRunId: string;
  readonly recordCount: number;
}

export interface SyncPollingEvidenceStorageSnapshot {
  readonly id: string;
  readonly systemId: string;
  readonly entityId: string;
  readonly externalId: string;
  readonly syncRunId: string;
  readonly pollingRunId: string;
}

export interface PublishSyncPollingStorageEffect {
  readonly pollingRunId: string;
  readonly systemId: string;
  readonly entityId: string;
  readonly syncRunId: string;
  readonly records: readonly PollingRecord[];
  readonly preserveMappings?: boolean;
}

export interface SyncPollingPublicationStorageSnapshot {
  readonly pollingRunId: string;
  readonly evidence: readonly SyncPollingEvidenceStorageSnapshot[];
}

export interface LoadSyncPollingPrerequisiteStorageInput {
  readonly pollingRunId?: string;
  readonly syncRunId?: string;
  readonly systemId: string;
  readonly entityId: string;
}

export interface SyncPollingPrerequisiteStorageSnapshot {
  readonly polling: SyncPollingStorageSnapshot;
  readonly evidence: readonly SyncPollingEvidenceStorageSnapshot[];
}

export interface LoadSyncPollingHandoffStorageInput {
  readonly pollingRunId: string;
  readonly syncRunId: string;
  readonly systemId: string;
  readonly entityId: string;
}

export interface SyncPollingHandoffStorageSnapshot {
  readonly currentPollingRunId: string | undefined;
  readonly polling: SyncPollingStorageSnapshot | undefined;
  readonly evidence: readonly SyncPollingEvidenceStorageSnapshot[];
}

export interface SyncReconciliationStorageSnapshot {
  readonly reconciliationRunId: string;
  readonly status: string;
  readonly completedAt: string | null;
  readonly matchedCount: number;
  readonly unmappedCount: number;
  readonly pendingManualReviewCount: number;
  readonly policySatisfied: boolean;
  readonly statusMessage: string | null;
}

export interface BeginSyncReconciliationStorageEffect {
  readonly reconciliationRunId: string;
  readonly sourceSystemId: string;
  readonly targetSystemId: string;
  readonly entityId: string;
}

export interface CompleteSyncReconciliationStorageEffect {
  readonly reconciliationRunId: string;
  readonly result: {
    readonly matchedCount: number;
    readonly unmappedCount: number;
    readonly pendingManualReviewCount: number;
    readonly status: 'SUCCESS' | 'PARTIAL';
    readonly policySatisfied: boolean;
  };
}

export interface FailSyncReconciliationStorageEffect {
  readonly reconciliationRunId: string;
  readonly sourceSystemId?: string;
  readonly targetSystemId?: string;
  readonly entityId?: string;
  readonly message: string;
}

export interface MarkSyncLogsStorageEffect {
  readonly logs: readonly PersistedSyncLog[];
  readonly state: ReconciliationState;
}

export interface SyncBootstrapStorageSnapshot {
  readonly bootstrapRunId: string;
  readonly processName: string;
  readonly status: string;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly errorMessage: string | null;
}

export interface FailSyncBootstrapStorageEffect {
  readonly bootstrapRunId: string;
  readonly errorMessage: string;
}

export interface SyncDesiredProjectionStorageSnapshot {
  readonly entityId: string;
  readonly internalId: string;
  readonly targetSystemId: string;
  readonly deliveredProjection: Readonly<Record<string, unknown>> | null;
  readonly deliveredAt: string | null;
}

export interface SyncCanonicalIdentityStorageSnapshot {
  readonly internalId: string;
}

export interface SyncMappedTargetStorageSnapshot {
  readonly externalId: string;
  readonly deliveredProjection: Record<string, unknown> | undefined;
}
export interface LoadSyncMappedTargetStorageInput {
  readonly entityId: string;
  readonly internalId: string;
  readonly targetSystemId: string;
}

export interface FindSyncReconciliationIdentityStorageInput {
  readonly entityId: string;
  readonly log: PersistedSyncLog;
  readonly state: ReconciliationState | 'ACTIVE' | 'ARCHIVED';
}

export interface FinalizeSyncDesiredAbsenceStorageEffect {
  readonly entityId: string;
  readonly internalId: string;
  readonly sourceSystemId: string;
  readonly sourceExternalId: string;
  readonly targetSystemId: string;
  readonly targetExternalId: string;
}

export interface MarkSyncDesiredProjectionsAbsentStorageEffect {
  readonly entityId: string;
  readonly sourceSystemId: string;
  readonly targetSystemId: string;
  readonly pollingRunId: string;
  readonly presentExternalIds: readonly string[];
}

export interface SyncDesiredAbsenceStorageSnapshot {
  readonly internalId: string;
  readonly sourceExternalId: string;
  readonly targetExternalId?: string;
}

export interface UpsertSyncReconciliationMappingStorageEffect {
  readonly entityId: string;
  readonly mapping: ReconciliationMappingUpdate;
}

export interface ArchiveSyncSupersededMappingsStorageEffect {
  readonly entityId: string;
  readonly logs: readonly PersistedSyncLog[];
  readonly desiredMappings: ReadonlyMap<
    string,
    readonly ReconciliationMappingUpdate[]
  >;
  readonly outcomes: ReadonlyMap<
    string,
    ReconciliationState
  >;
}

export interface MaterializeSyncTriggerStorageEffect {
  readonly transactionId: string;
  readonly sourceSystem: string;
  readonly eventType: string;
  readonly sourceId: string;
  readonly rawPayload: unknown;
  readonly status: 'pending' | 'processed';
}

export interface MaterializeSyncActionStorageEffect {
  readonly transactionId: string;
  readonly actionIndex: number;
  readonly action: ActionDefinition;
}

export interface UpdateSyncTriggerPayloadStorageEffect {
  readonly transactionId: string;
  readonly rawPayload: unknown;
}

export interface LinkSyncActionToCurrentDesireStorageEffect {
  readonly transactionId: string;
  readonly actionIndex: number;
  readonly entityId: string;
  readonly internalId: string;
  readonly targetSystemId: string;
}

export interface ResetSyncDeliveryErrorStorageEffect {
  readonly transactionId: string;
  readonly deliveryStatus: 'PENDING' | 'SUCCESS';
}

export interface LoadSyncDesiredProjectionStorageInput {
  readonly entityId: string;
  readonly internalId: string;
  readonly sourceSystemId: string;
  readonly sourceExternalId: string;
  readonly targetSystemId: string;
}

export type ClearSyncDesiredProjectionStorageEffect =
  LoadSyncDesiredProjectionStorageInput;

export interface SyncTarMaterializationStorageSnapshot {
  readonly transactionId: string;
  readonly status: string;
  readonly rawPayload: Readonly<Record<string, unknown>>;
}

export interface CompleteSyncTarMaterializationStorageEffect {
  readonly transactionId: string;
}

export interface SyncStorageScheduleCapabilities {
  register(
    effect: RegisterSyncScheduleStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  load(input: {
    readonly processName: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncScheduleStorageSnapshot>
  >;
  lock(input: {
    readonly processName: string;
  }): SyncStorageMaybePromise<void>;
  applyBootstrapGate(
    effect: ApplySyncScheduleBootstrapGateStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  applyIntent(
    effect: ApplySyncScheduleIntentStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  updateRecurrence(
    effect: UpdateSyncScheduleStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  attachOccurrence(
    effect: AttachSyncScheduleOccurrenceStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  preserveOccurrence(
    effect: PreserveSyncScheduleOccurrenceStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  claimLease(
    effect: UpdateSyncScheduleLeaseStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  renewLease(
    effect: UpdateSyncScheduleLeaseStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  releaseLease(
    effect: ReleaseSyncScheduleLeaseStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  completeOccurrence(effect: {
    readonly processName: string;
    readonly syncRunId: string;
  }): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
}

export interface SyncStorageOccurrenceCapabilities {
  lock(input: {
    readonly syncRunId: string;
  }): SyncStorageMaybePromise<void>;
  load(input: {
    readonly syncRunId: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncOccurrenceStorageSnapshot>
  >;
  loadForOccurrence(input: {
    readonly processName: string;
    readonly scheduledOccurrenceAt: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncOccurrenceStorageSnapshot>
  >;
  loadFinalization(input: {
    readonly triggerId: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncOccurrenceFinalizationStorageSnapshot>
  >;
  create(
    effect: CreateSyncOccurrenceStorageEffect,
  ): SyncStorageMaybePromise<SyncOccurrenceStorageSnapshot>;
  claim(
    effect: ClaimSyncOccurrenceStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  renewLease(
    effect: RenewSyncOccurrenceStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  release(
    effect: ReleaseSyncOccurrenceStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  claimPhase(
    effect: {
      readonly syncRunId: string;
      readonly leaseOwner: string;
      readonly leaseFenceAt: string | null;
      readonly phase: 'POLLING' | 'RECONCILING' | 'ACTIONS_READY';
    },
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  finalize(
    effect: FinalizeSyncOccurrenceStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  updateFinalPhase(
    effect: FinalizeSyncOccurrenceStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
}

export interface SyncStoragePollingReconciliationCapabilities {
  load(input: {
    readonly pollingRunId: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncPollingStorageSnapshot>
  >;
  loadCompleted(input: {
    readonly systemId: string;
    readonly entityId: string;
    readonly syncRunId: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncPollingCompletedStorageSnapshot>
  >;
  loadLatestComplete(input: {
    readonly systemId: string;
    readonly entityId: string;
  }): SyncStorageMaybePromise<SyncStorageSnapshot<{ pollingRunId: string }>>;
  listEvidence(input: {
    readonly pollingRunId: string;
    readonly lock?: boolean;
  }): SyncStorageMaybePromise<readonly SyncPollingEvidenceStorageSnapshot[]>;
  listLatestLogs(input: {
    readonly systemId: string;
    readonly entityId: string;
  }): SyncStorageMaybePromise<readonly PersistedSyncLog[]>;
  listLogs(input: {
    readonly pollingRunId: string;
    readonly systemId: string;
    readonly entityId: string;
  }): SyncStorageMaybePromise<readonly PersistedSyncLog[]>;
  ensureEntities(input: {
    readonly system: PollingSystemRegistration;
    readonly entity: PollingEntityRegistration;
  }): SyncStorageMaybePromise<void>;
  begin(
    effect: {
      readonly pollingRunId: string;
      readonly systemId: string;
      readonly entityId: string;
    },
  ): SyncStorageMaybePromise<void>;
  publish(
    effect: PublishSyncPollingStorageEffect,
  ): SyncStorageMaybePromise<SyncPollingPublicationStorageSnapshot>;
  fail(
    effect: FailSyncPollingStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  loadPrerequisite(
    input: LoadSyncPollingPrerequisiteStorageInput,
  ): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncPollingPrerequisiteStorageSnapshot>
  >;
  loadHandoff(
    input: LoadSyncPollingHandoffStorageInput,
  ): SyncStorageMaybePromise<SyncPollingHandoffStorageSnapshot>;
  isCompleteForPhase(input: {
    readonly pollingRunId: string;
    readonly syncRunId: string;
  }): SyncStorageMaybePromise<boolean>;
  isReconciliationCompleteForPhase(input: {
    readonly pollingRunId: string;
    readonly syncRunId: string;
    readonly reconciliationRunId: string;
  }): SyncStorageMaybePromise<boolean>;
  loadReconciliation(input: {
    readonly reconciliationRunId: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncReconciliationStorageSnapshot>
  >;
  beginReconciliation(
    effect: BeginSyncReconciliationStorageEffect,
  ): SyncStorageMaybePromise<void>;
  completeReconciliation(
    effect: CompleteSyncReconciliationStorageEffect,
  ): SyncStorageMaybePromise<void>;
  failReconciliation(
    effect: FailSyncReconciliationStorageEffect,
  ): SyncStorageMaybePromise<void>;
  markLogsState(
    effect: MarkSyncLogsStorageEffect,
  ): SyncStorageMaybePromise<void>;
}

export interface SyncStorageBootstrapCapabilities {
  load(input: {
    readonly bootstrapRunId: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncBootstrapStorageSnapshot>
  >;
  fail(
    effect: FailSyncBootstrapStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
}

export interface SyncStorageIdentityDesiredStateCapabilities {
  findReconciliationIdentity(
    input: FindSyncReconciliationIdentityStorageInput,
  ): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncCanonicalIdentityStorageSnapshot>
  >;
  resolveCanonicalIdentity(
    input: ResolveCanonicalIdentityInput,
  ): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncCanonicalIdentityStorageSnapshot>
  >;
  loadMappedTarget(
    input: LoadSyncMappedTargetStorageInput,
  ): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncMappedTargetStorageSnapshot>
  >;
  replaceMapping(
    input: ReplaceMappingInput,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  archiveMapping(
    input: ArchiveMappingInput,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  archiveMappingByExternalId(
    input: ArchiveMappingByExternalIdInput,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  recordDeliveredProjection(
    input: RecordDeliveredProjectionInput,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  updateDesiredProjection(
    input: UpdateDesiredProjectionInput,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  upsertDesiredProjection(input: {
    readonly entityId: string;
    readonly desired: ReconciliationDesiredProjection;
  }): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  recordDesireObservation(
    observation: DesireObservation,
  ): SyncStorageMaybePromise<DesireObservationResult>;
  finalizeDesiredAbsence(
    effect: FinalizeSyncDesiredAbsenceStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageSnapshot<{
    readonly hasActiveMappings: boolean;
  }>>;
  markDesiredProjectionsAbsent(
    effect: MarkSyncDesiredProjectionsAbsentStorageEffect,
  ): SyncStorageMaybePromise<readonly SyncDesiredAbsenceStorageSnapshot[]>;
  upsertReconciliationMapping(
    effect: UpsertSyncReconciliationMappingStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  archiveSupersededMappings(
    effect: ArchiveSyncSupersededMappingsStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  load(
    input: LoadSyncDesiredProjectionStorageInput,
  ): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncDesiredProjectionStorageSnapshot>
  >;
  clearDeliveredProjection(
    effect: ClearSyncDesiredProjectionStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
}

export interface SyncStorageTarMaterializationCapabilities {
  load(input: {
    readonly transactionId: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncTarMaterializationStorageSnapshot>
  >;
  complete(
    effect: CompleteSyncTarMaterializationStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  materializeTrigger(
    effect: MaterializeSyncTriggerStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  updateTriggerPayload(
    effect: UpdateSyncTriggerPayloadStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  materializeAction(
    effect: MaterializeSyncActionStorageEffect,
  ): SyncStorageMaybePromise<string>;
  linkActionToDesire(
    identity: DesireActionIdentity,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  linkActionToCurrentDesire(
    effect: LinkSyncActionToCurrentDesireStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  resetDeliveryError(
    effect: ResetSyncDeliveryErrorStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
}

export interface SyncStorageCapabilities {
  readonly schedule: SyncStorageScheduleCapabilities;
  readonly syncOccurrence: SyncStorageOccurrenceCapabilities;
  readonly pollingReconciliation:
    SyncStoragePollingReconciliationCapabilities;
  readonly bootstrap: SyncStorageBootstrapCapabilities;
  readonly identityDesiredState: SyncStorageIdentityDesiredStateCapabilities;
  readonly syncTarMaterialization: SyncStorageTarMaterializationCapabilities;
}

const selectedCapabilities = new WeakMap<object, SyncStorageCapabilities>();

export function registerSelectedSyncStorageCapabilities(
  adapter: object,
  capabilities: SyncStorageCapabilities,
): void {
  if (selectedCapabilities.has(adapter)) {
    throw new Error('APP Persistence Adapter already selected Sync storage');
  }
  selectedCapabilities.set(adapter, capabilities);
}

export function getSelectedSyncStorageCapabilities(
  adapter: object,
): SyncStorageCapabilities {
  const capabilities = selectedCapabilities.get(adapter);
  if (capabilities === undefined) {
    throw new Error(
      'APP Persistence Adapter has no selected Sync storage capabilities',
    );
  }
  return capabilities;
}

export function hasSelectedSyncStorageCapabilities(
  adapter: object,
): boolean {
  return selectedCapabilities.has(adapter);
}

export function syncStorageSnapshot<Snapshot>(
  value: Snapshot | null | undefined,
): SyncStorageSnapshot<Snapshot> {
  return value === null || value === undefined
    ? { kind: 'MISSING' }
    : { kind: 'FOUND', value };
}

export function syncStorageMutationOutcome(input: {
  readonly operation: SyncStorageOperation;
  readonly affectedRows: number;
  readonly expectedRows: number;
  readonly success?: 'APPLIED' | 'CLAIMED';
  readonly zero?: 'NO_CHANGE' | 'CONFLICT';
}): SyncStorageMutationOutcome {
  if (
    !Number.isInteger(input.affectedRows) ||
    input.affectedRows < 0 ||
    !Number.isInteger(input.expectedRows) ||
    input.expectedRows < 1
  ) {
    throw new SyncStorageOperationError(
      input.operation,
      new Error(
        `Invalid affected-row values ${input.affectedRows}/${input.expectedRows}`,
      ),
    );
  }
  if (input.affectedRows === 0) {
    return {
      kind: input.zero ?? 'NO_CHANGE',
      affectedRows: 0,
    };
  }
  if (input.affectedRows === input.expectedRows) {
    return {
      kind: input.success ?? 'APPLIED',
      affectedRows: input.affectedRows,
    };
  }
  throw new SyncStorageOperationError(
    input.operation,
    new Error(
      `Expected ${input.expectedRows} affected row(s), received ` +
        String(input.affectedRows),
    ),
  );
}

export function runSyncStorageOperation<Result>(input: {
  readonly operation: SyncStorageOperation;
  readonly conflictOnKnownDuplicate?: false;
  readonly execute: (
    operation: SyncStorageOperation,
  ) => Result | Promise<Result>;
}): Result | Promise<Result>;
export function runSyncStorageOperation<Result>(input: {
  readonly operation: SyncStorageOperation;
  readonly conflictOnKnownDuplicate: true;
  readonly execute: (
    operation: SyncStorageOperation,
  ) => Result | Promise<Result>;
}): Result | Promise<Result | SyncStorageMutationOutcome>;
export function runSyncStorageOperation<Result>(input: {
  readonly operation: SyncStorageOperation;
  readonly conflictOnKnownDuplicate?: boolean;
  readonly execute: (
    operation: SyncStorageOperation,
  ) => Result | Promise<Result>;
}): Result | Promise<Result | SyncStorageMutationOutcome> {
  try {
    const result = input.execute(input.operation);
    if (!isPromiseLike(result)) return result;
    return Promise.resolve<Result>(result).catch<SyncStorageMutationOutcome>(
      (error: unknown) =>
      storageFailure(
        input.operation,
        error,
        input.conflictOnKnownDuplicate === true,
      ));
  } catch (error) {
    return storageFailure(
      input.operation,
      error,
      input.conflictOnKnownDuplicate === true,
    ) as never;
  }
}

export function normalizeSyncStorageBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
}

export function normalizeSyncStorageNumber(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new Error(`Expected a finite number, received ${String(value)}`);
  }
  return number;
}

export function parseSyncStorageJsonObject(
  value: unknown,
  description: string,
): Readonly<Record<string, unknown>> {
  const parsed = typeof value === 'string'
    ? JSON.parse(value) as unknown
    : value;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${description} is not a JSON object`);
  }
  return parsed as Readonly<Record<string, unknown>>;
}

export function normalizeSyncStorageTimestamp(
  value: unknown,
): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== 'string') {
    throw new Error(`Expected a timestamp, received ${String(value)}`);
  }
  const mysqlUtc =
    /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d+))?$/u.exec(value);
  if (mysqlUtc === null) return value;
  const fraction = (mysqlUtc[3] ?? '').padEnd(3, '0').slice(0, 3);
  return `${mysqlUtc[1]}T${mysqlUtc[2]}.${fraction}Z`;
}

function storageFailure(
  operation: SyncStorageOperation,
  error: unknown,
  conflictOnKnownDuplicate: boolean,
): never | SyncStorageMutationOutcome {
  if (conflictOnKnownDuplicate && isKnownDuplicateError(error)) {
    return { kind: 'CONFLICT', affectedRows: 0 };
  }
  if (error instanceof SyncStorageOperationError) throw error;
  throw new SyncStorageOperationError(operation, error);
}

function isKnownDuplicateError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  return error.code === '23505'
    || error.code === 'ER_DUP_ENTRY'
    || error.code === 'SQLITE_CONSTRAINT_UNIQUE'
    || error.code === 'SQLITE_CONSTRAINT_PRIMARYKEY';
}

function isPromiseLike<Result>(
  value: Result | Promise<Result>,
): value is Promise<Result> {
  return typeof (value as Promise<Result>)?.then === 'function';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

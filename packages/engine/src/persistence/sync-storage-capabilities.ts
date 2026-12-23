// SPDX-License-Identifier: Apache-2.0
import type {
  ArchiveMappingByExternalIdInput,
  ArchiveMappingInput,
  RecordDeliveredProjectionInput,
  ReplaceMappingInput,
  ResolveCanonicalIdentityInput,
  UpdateDesiredProjectionInput,
} from './engine-identity-state.js';
import {
  SyncPersistenceCommandError,
} from '../contracts/sync-persistence.js';
import {
  DesireActionIdentity,
  DesireObservation,
  DesireObservationResult,
} from '../contracts/desire-generation.js';
import type {
  PersistedSyncLog,
  NormalizedPollingDiagnostic,
  PollingEntityRegistration,
  PollingRecord,
  PollingSystemRegistration,
  ReconciliationDesiredProjection,
  ReconciliationMappingUpdate,
  ReconciliationState,
  SyncBootstrapInspectionRun,
  SyncBootstrapOutcome,
  SyncBootstrapReviewDecision,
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

export class SyncStorageCorruptStateError
  extends SyncPersistenceCommandError {
  public constructor(message: string, options?: ErrorOptions) {
    super('CORRUPT_STATE', message, options);
    this.name = 'SyncStorageCorruptStateError';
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

export interface FailSyncOccurrenceStorageEffect {
  readonly syncRunId: string;
  readonly leaseOwner: string;
  readonly now: string;
  readonly errorMessage: string;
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
  readonly syncRunId: string | null;
  readonly systemId: string;
  readonly entityId: string;
}

export interface SyncPollingProgressStorageSnapshot {
  readonly checkpoint: unknown;
  readonly records: readonly PollingRecord[];
  readonly nextPageIndex: number;
  readonly terminal: boolean;
  readonly attemptCount: number;
  readonly diagnostic?: NormalizedPollingDiagnostic;
  readonly nextAttemptAt?: string;
}

export interface FailSyncPollingStorageEffect {
  readonly pollingRunId: string;
  readonly errorMessage: string;
}

export interface RetrySyncPollingStorageEffect {
  readonly pollingRunId: string;
  readonly diagnostic: NormalizedPollingDiagnostic;
  readonly errorMessage: string;
  readonly nextAttemptAt: string | null;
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

export interface PublishSyncPollingStorageEffect
  extends SyncPollingStorageReference {
  readonly records: readonly PollingRecord[];
  readonly preserveMappings?: boolean;
}

export interface SyncPollingPublicationStorageSnapshot {
  readonly pollingRunId: string;
  readonly evidence: readonly SyncPollingEvidenceStorageSnapshot[];
}

export interface SyncPollingStorageReference {
  readonly pollingRunId: string;
  readonly syncRunId: string;
  readonly systemId: string;
  readonly entityId: string;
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

export type LoadSyncPollingHandoffStorageInput =
  SyncPollingStorageReference;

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

export interface SyncBootstrapStorageRun {
  readonly bootstrapRunId: string;
  readonly processName: string;
  readonly status: SyncBootstrapInspectionRun['status'];
  readonly syncRunId: string;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly errorMessage: string | null;
  readonly sourceSystemId: string;
  readonly targetSystemId: string | null;
  readonly entityId: string | null;
  readonly sourcePollingRunId: string | null;
  readonly targetPollingRunId: string | null;
  readonly scheduleWasEnabled: boolean | null;
  readonly deliveryStatus: 'PENDING' | 'SUCCESS' | 'FAILED' | null;
  readonly report: Readonly<Record<string, unknown>> | null;
}

export type SyncBootstrapReviewState = 'OPEN' | 'RESOLVED';
export type SyncBootstrapReviewSnapshotStatus = 'CURRENT' | 'STALE';

export interface SyncBootstrapRecordIdentity {
  readonly systemId: string;
  readonly externalId: string;
}

export interface SyncBootstrapInspectionReviewStorageSnapshot {
  readonly id: string;
  readonly bootstrapRunId: string;
  readonly systemId: string;
  readonly externalId: string;
  readonly reason: string;
  readonly outcome: string | null;
  readonly state: SyncBootstrapReviewState;
  readonly candidateRecordIds: readonly string[];
  readonly snapshotStatus: SyncBootstrapReviewSnapshotStatus;
  readonly proposal: Readonly<Record<string, unknown>>;
  readonly updatedAt: string | null;
}

export interface SyncBootstrapInspectionStorageSnapshot {
  readonly run: SyncBootstrapStorageRun;
  readonly reviewCases: readonly SyncBootstrapInspectionReviewStorageSnapshot[];
  readonly schedule: {
    readonly enabled: boolean;
    readonly nextDueAt: string;
  } | undefined;
  readonly activation: {
    readonly triggerId: string;
    readonly actionCount: number;
    readonly pendingCount: number;
    readonly processingCount: number;
    readonly successCount: number;
    readonly failedCount: number;
  } | undefined;
}

export interface SyncBootstrapProposalEvidenceStorageSnapshot {
  readonly reviewCaseId: string;
  readonly identity: SyncBootstrapRecordIdentity;
  readonly outcome: SyncBootstrapOutcome | null;
  readonly reason: string;
  readonly candidateRecordIds: readonly string[];
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly proposal: Readonly<Record<string, unknown>>;
  readonly state: SyncBootstrapReviewState;
  readonly operatorDecision: {
    readonly decision: SyncBootstrapReviewDecision;
    readonly reason: string | null;
    readonly reviewer: string | null;
    readonly decidedAt: string | null;
    readonly sourcePollingRunId: string | null;
    readonly targetPollingRunId: string | null;
    readonly approvalValid: boolean;
  } | undefined;
}

export interface SyncBootstrapProposalOutcomeStorageSnapshot {
  readonly identity: SyncBootstrapRecordIdentity;
  readonly outcome: SyncBootstrapOutcome;
  readonly reason: string;
  readonly candidateRecordIds: readonly string[];
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly proposal: Readonly<Record<string, unknown>>;
}

export interface SyncBootstrapProposalEvidence {
  readonly outcomes: readonly SyncBootstrapProposalOutcomeStorageSnapshot[];
  readonly reviewCases: readonly SyncBootstrapProposalEvidenceStorageSnapshot[];
}

export interface PersistSyncBootstrapOutcomeProposalEffect {
  readonly bootstrapRunId: string;
  readonly identity: SyncBootstrapRecordIdentity;
  readonly proposal: Readonly<Record<string, unknown>>;
}

export interface PersistSyncBootstrapReviewDecisionEffect {
  readonly reviewCaseId: string;
  readonly state: SyncBootstrapReviewState;
  readonly decision: SyncBootstrapReviewDecision;
  readonly reason: string;
  readonly reviewer: string;
  readonly reviewedAt: string;
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
  readonly approvalValid: boolean;
  readonly proposal: Readonly<Record<string, unknown>>;
}

export interface PersistAcceptedSyncBootstrapReviewCaseEffect {
  readonly reviewCaseId?: string;
  readonly bootstrapRunId: string;
  readonly identity: SyncBootstrapRecordIdentity;
  readonly reason: string;
  readonly candidateRecordIds: readonly string[];
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly proposal: Readonly<Record<string, unknown>>;
  readonly outcome: SyncBootstrapOutcome;
  readonly requiredForActivation: boolean;
  readonly decision: SyncBootstrapReviewDecision;
  readonly decisionReason: string;
  readonly reviewer: string;
  readonly decidedAt: string;
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
}

export interface FailSyncBootstrapStorageEffect {
  readonly bootstrapRunId: string;
  readonly errorMessage: string;
}

export interface CreateSyncBootstrapStorageEffect {
  readonly bootstrapRunId: string;
  readonly processName: string;
  readonly sourceSystemId: string;
  readonly targetSystemId: string | null;
  readonly entityId: string | null;
  readonly syncRunId: string;
  readonly scheduleWasEnabled: boolean | null;
}

export interface SyncBootstrapRequirementStorageSnapshot {
  readonly policy: 'none' | 'required-once' | undefined;
  readonly latestStatus: SyncBootstrapInspectionRun['status'] | undefined;
  readonly hasSuccessfulRun: boolean;
}

export interface SyncBootstrapReviewRetentionStorageSnapshot {
  readonly identity: SyncBootstrapRecordIdentity;
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly proposal: Readonly<Record<string, unknown>>;
  readonly decision: SyncBootstrapReviewDecision | null;
  readonly decisionReason: string | null;
  readonly reviewer: string | null;
  readonly decidedAt: string | null;
  readonly sourcePollingRunId: string | null;
  readonly targetPollingRunId: string | null;
  readonly approvalValid: boolean;
}

export interface SyncBootstrapEvidenceLogStorageSnapshot {
  readonly id: string;
  readonly systemId: string;
  readonly externalId: string;
  readonly identityProjection: Readonly<Record<string, unknown>>;
  readonly transferProjection: Readonly<Record<string, unknown>>;
  readonly pollingRunId: string;
}

export interface SyncBootstrapRefreshEvidenceStorageSnapshot {
  readonly priorReviews: readonly SyncBootstrapReviewRetentionStorageSnapshot[];
  readonly logs: readonly SyncBootstrapEvidenceLogStorageSnapshot[];
}

export interface SyncBootstrapActivationReviewStorageSnapshot {
  readonly outcome: SyncBootstrapOutcome | null;
  readonly state: SyncBootstrapReviewState;
  readonly snapshotStatus: SyncBootstrapReviewSnapshotStatus;
  readonly decision: SyncBootstrapReviewDecision | null;
  readonly approvalValid: boolean;
  readonly sourcePollingRunId: string | null;
  readonly targetPollingRunId: string | null;
}

export interface SyncBootstrapActivationEvidenceStorageSnapshot {
  readonly sourceSystemId: string;
  readonly targetSystemId: string;
  readonly entityId: string;
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
  readonly sourceRecordCount: number | null;
  readonly targetRecordCount: number | null;
  readonly sourceRecords: readonly {
    readonly externalId: string;
    readonly payload: Readonly<Record<string, unknown>>;
    readonly transferProjection: Readonly<Record<string, unknown>>;
  }[];
  readonly targetRecords: readonly {
    readonly externalId: string;
    readonly transferProjection: Readonly<Record<string, unknown>>;
  }[];
  readonly outcomes: readonly {
    readonly identity: SyncBootstrapRecordIdentity;
    readonly outcome: SyncBootstrapOutcome;
    readonly proposal: Readonly<Record<string, unknown>>;
  }[];
}

export interface PersistSyncBootstrapRefreshOutcomeEffect {
  readonly bootstrapRunId: string;
  readonly identity: SyncBootstrapRecordIdentity;
  readonly outcome: SyncBootstrapOutcome;
  readonly reason: string;
  readonly candidateRecordIds: readonly string[];
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly proposal: Readonly<Record<string, unknown>>;
}

export interface PersistSyncBootstrapRefreshReviewCaseEffect {
  readonly reviewCaseId: string;
  readonly bootstrapRunId: string;
  readonly identity: SyncBootstrapRecordIdentity;
  readonly reason: string;
  readonly candidateRecordIds: readonly string[];
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly proposal: Readonly<Record<string, unknown>>;
  readonly outcome: SyncBootstrapOutcome;
  readonly requiredForActivation: boolean;
  readonly state: SyncBootstrapReviewState;
  readonly decision: SyncBootstrapReviewDecision | null;
  readonly decisionReason: string | null;
  readonly reviewer: string | null;
  readonly decidedAt: string | null;
  readonly sourcePollingRunId: string | null;
  readonly targetPollingRunId: string | null;
  readonly approvalValid: boolean;
}

export interface PersistSyncBootstrapRefreshEffect {
  readonly bootstrapRunId: string;
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
  readonly status: 'AWAITING_REVIEW' | 'AWAITING_ACTIVATION';
  readonly report: Readonly<Record<string, unknown>>;
  readonly outcomes: readonly PersistSyncBootstrapRefreshOutcomeEffect[];
  readonly reviewCases: readonly PersistSyncBootstrapRefreshReviewCaseEffect[];
}

export interface CompleteSyncBootstrapActivationStorageEffect {
  readonly bootstrapRunId: string;
  readonly reviewer: string;
  readonly reason: string;
  readonly sourcePollingRunId: string;
  readonly targetPollingRunId: string;
  readonly maximumSnapshotAgeMs: number;
  readonly activatedAt: string;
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

export interface SyncDeliveryStorageSnapshot {
  readonly actionCount: number;
  readonly successCount: number;
  readonly failedCount: number;
  readonly triggerStatus: string | undefined;
  readonly pendingCount: number;
  readonly deliveryError: string | null | undefined;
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
  fail(
    effect: FailSyncOccurrenceStorageEffect,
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
  retry(
    effect: RetrySyncPollingStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  loadProgress?(input: {
    readonly pollingRunId: string;
  }): SyncStorageMaybePromise<SyncPollingProgressStorageSnapshot>;
  stagePage?(effect: {
    readonly pollingRunId: string;
    readonly pageIndex: number;
    readonly checkpointBefore: unknown;
    readonly checkpointAfter: unknown;
    readonly records: readonly PollingRecord[];
  }): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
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
  inspect(input: {
    readonly processName: string;
    readonly bootstrapRunId?: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncBootstrapInspectionStorageSnapshot>
  >;
  load(input: {
    readonly bootstrapRunId: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncBootstrapStorageSnapshot>
  >;
  loadLatest(input: {
    readonly processName: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncBootstrapStorageRun>
  >;
  loadLatestForUpdate(input: {
    readonly processName: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncBootstrapStorageRun>
  >;
  loadForUpdate(input: {
    readonly bootstrapRunId: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncBootstrapStorageRun>
  >;
  loadSnapshots(input: {
    readonly bootstrapRunId: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<{
      readonly sourcePollingRunId: string;
      readonly targetPollingRunId: string;
    }>
  >;
  loadRequirement(input: {
    readonly processName: string;
  }): SyncStorageMaybePromise<SyncBootstrapRequirementStorageSnapshot>;
  beginPolling(effect: CreateSyncBootstrapStorageEffect):
    SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  admitForStart(effect: CreateSyncBootstrapStorageEffect):
    SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  start(input: {
    readonly bootstrapRunId: string;
  }): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  loadProposalEvidence(input: {
    readonly bootstrapRunId: string;
    readonly requiredForActivationOnly: boolean;
  }): SyncStorageMaybePromise<SyncBootstrapProposalEvidence>;
  persistOutcomeProposal(
    effect: PersistSyncBootstrapOutcomeProposalEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  persistReviewDecision(
    effect: PersistSyncBootstrapReviewDecisionEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  insertAcceptedReviewCase(
    effect: PersistAcceptedSyncBootstrapReviewCaseEffect & {
      readonly reviewCaseId: string;
    },
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  updateAcceptedReviewCase(
    effect: PersistAcceptedSyncBootstrapReviewCaseEffect & {
      readonly reviewCaseId: string;
    },
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  classifyTargetOnly(
    effect: PersistSyncBootstrapReviewDecisionEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  loadRefreshEvidence(input: {
    readonly bootstrapRunId: string;
    readonly sourcePollingRunId: string;
    readonly targetPollingRunId: string;
  }): SyncStorageMaybePromise<SyncBootstrapRefreshEvidenceStorageSnapshot>;
  loadActivationReviewState(input: {
    readonly bootstrapRunId: string;
  }): SyncStorageMaybePromise<
    readonly SyncBootstrapActivationReviewStorageSnapshot[]
  >;
  loadActivationEvidence(input: {
    readonly bootstrapRunId: string;
  }): SyncStorageMaybePromise<
    SyncStorageSnapshot<SyncBootstrapActivationEvidenceStorageSnapshot>
  >;
  completeActivation(
    effect: CompleteSyncBootstrapActivationStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  updateDeliveryStatus(effect: {
    readonly bootstrapRunId: string;
    readonly status: 'PENDING' | 'SUCCESS' | 'FAILED';
    readonly clearError?: boolean;
    readonly deliveryError?: string | null;
  }): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  persistRefresh(
    effect: PersistSyncBootstrapRefreshEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  setPhase(effect: {
    readonly bootstrapRunId: string;
    readonly phase: 'AWAITING_REVIEW' | 'AWAITING_ACTIVATION';
  }): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
  fail(
    effect: FailSyncBootstrapStorageEffect,
  ): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
}

export interface SyncStorageIdentityDesiredStateCapabilities {
  countExclusiveMappingViolations(input: {
    readonly entityId: string;
  }): SyncStorageMaybePromise<number>;
  hasOtherMappedExternalRecord(input: {
    readonly entityId: string;
    readonly log: PersistedSyncLog;
    readonly internalId: string;
  }): SyncStorageMaybePromise<boolean>;
  hasActiveMapping(input: {
    readonly entityId: string;
    readonly internalId: string;
  }): SyncStorageMaybePromise<boolean>;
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
  isActionEligibleForDelivery(input: {
    readonly actionId: string;
  }): SyncStorageMaybePromise<boolean>;
  loadDelivery(input: {
    readonly transactionId: string;
  }): SyncStorageMaybePromise<SyncDeliveryStorageSnapshot>;
  updateTriggerDeliveryStatus(input: {
    readonly transactionId: string;
    readonly status: string;
  }): SyncStorageMaybePromise<SyncStorageMutationOutcome>;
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

export function parseSyncStorageJsonStringArray(
  value: unknown,
  description: string,
): readonly string[] {
  const parsed = typeof value === 'string'
    ? JSON.parse(value) as unknown
    : value;
  if (
    !Array.isArray(parsed) ||
    !parsed.every((item) => typeof item === 'string')
  ) {
    throw new Error(`${description} is not a JSON string array`);
  }
  return parsed;
}

export function normalizeSyncBootstrapInspectionReview(input: {
  readonly id: string;
  readonly bootstrapRunId: string;
  readonly identity: SyncBootstrapRecordIdentity;
  readonly reason: string;
  readonly outcome: string | null;
  readonly state: SyncBootstrapReviewState;
  readonly candidateRecordIds: unknown;
  readonly snapshotStatus: SyncBootstrapReviewSnapshotStatus;
  readonly proposal: unknown;
  readonly updatedAt: unknown;
}): SyncBootstrapInspectionReviewStorageSnapshot {
  try {
    return {
      id: input.id,
      bootstrapRunId: input.bootstrapRunId,
      systemId: input.identity.systemId,
      externalId: input.identity.externalId,
      reason: input.reason,
      outcome: input.outcome,
      state: input.state,
      candidateRecordIds: parseSyncStorageJsonStringArray(
        input.candidateRecordIds,
        `Bootstrap review case ${input.id} candidates`,
      ),
      snapshotStatus: input.snapshotStatus,
      proposal: parseSyncStorageJsonObject(
        input.proposal,
        `Bootstrap review case ${input.id} proposal`,
      ),
      updatedAt: normalizeSyncStorageTimestamp(input.updatedAt),
    };
  } catch (error) {
    throw new SyncStorageCorruptStateError(
      `Sync Bootstrap Review case ${input.id} contains malformed data`,
      { cause: error },
    );
  }
}

export function normalizeSyncBootstrapProposalOutcome(input: {
  readonly identity: SyncBootstrapRecordIdentity;
  readonly outcome: SyncBootstrapOutcome;
  readonly reason: string;
  readonly candidateRecordIds: unknown;
  readonly evidence: unknown;
  readonly proposal: unknown;
}): SyncBootstrapProposalOutcomeStorageSnapshot {
  const description =
    `${input.identity.systemId}:${input.identity.externalId}`;
  try {
    return {
      identity: input.identity,
      outcome: input.outcome,
      reason: input.reason,
      candidateRecordIds: parseSyncStorageJsonStringArray(
        input.candidateRecordIds,
        `Bootstrap outcome ${description} candidates`,
      ),
      evidence: parseSyncStorageJsonObject(
        input.evidence,
        `Bootstrap outcome ${description} evidence`,
      ),
      proposal: parseSyncStorageJsonObject(
        input.proposal,
        `Bootstrap outcome ${description} proposal`,
      ),
    };
  } catch (error) {
    throw new SyncStorageCorruptStateError(
      `Bootstrap outcome ${description} contains malformed data`,
      { cause: error },
    );
  }
}

export function normalizeSyncBootstrapProposalReview(input: {
  readonly reviewCaseId: string;
  readonly identity: SyncBootstrapRecordIdentity;
  readonly outcome: SyncBootstrapOutcome | null;
  readonly reason: string;
  readonly candidateRecordIds: unknown;
  readonly evidence: unknown;
  readonly proposal: unknown;
  readonly state: SyncBootstrapReviewState;
  readonly decision: SyncBootstrapReviewDecision | null;
  readonly decisionReason: string | null;
  readonly reviewer: string | null;
  readonly decidedAt: unknown;
  readonly sourcePollingRunId: string | null;
  readonly targetPollingRunId: string | null;
  readonly approvalValid: unknown;
}): SyncBootstrapProposalEvidenceStorageSnapshot {
  try {
    return {
      reviewCaseId: input.reviewCaseId,
      identity: input.identity,
      outcome: input.outcome,
      reason: input.reason,
      candidateRecordIds: parseSyncStorageJsonStringArray(
        input.candidateRecordIds,
        `Bootstrap review case ${input.reviewCaseId} candidates`,
      ),
      evidence: parseSyncStorageJsonObject(
        input.evidence,
        `Bootstrap review case ${input.reviewCaseId} evidence`,
      ),
      proposal: parseSyncStorageJsonObject(
        input.proposal,
        `Bootstrap review case ${input.reviewCaseId} proposal`,
      ),
      state: input.state,
      operatorDecision: input.decision === null
        ? undefined
        : {
            decision: input.decision,
            reason: input.decisionReason,
            reviewer: input.reviewer,
            decidedAt: normalizeSyncStorageTimestamp(input.decidedAt),
            sourcePollingRunId: input.sourcePollingRunId,
            targetPollingRunId: input.targetPollingRunId,
            approvalValid: normalizeSyncStorageBoolean(input.approvalValid),
          },
    };
  } catch (error) {
    throw new SyncStorageCorruptStateError(
      `Bootstrap review case ${input.reviewCaseId} contains malformed data`,
      { cause: error },
    );
  }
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
  if (error instanceof SyncStorageCorruptStateError) throw error;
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

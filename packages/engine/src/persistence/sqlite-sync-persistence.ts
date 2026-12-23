// SPDX-License-Identifier: Apache-2.0
import {
  createHash,
  randomUUID
} from 'crypto';
import {
  z
} from 'zod';
import {
  type DesireObservation
} from '../contracts/desire-generation.js';
import {
  bootstrapProposalRecordKey
} from '../domain/sync-transitions.js';
import {
  BeginSyncBootstrapCommand,
  FailSyncBootstrapCommand,
  SyncBootstrapReport,
  PersistedSyncLog,
  PersistedSyncBootstrapRun,
  PersistedSyncBootstrapSnapshots,
  CompleteSyncBootstrapCommand,
  InspectSyncBootstrapInput,
  SyncPersistenceBootstrapInspection,
  SyncPersistenceBootstrapRefreshInspection,
  SyncBootstrapOperatorPersistenceResult,
  ResolvedSyncBootstrapOperatorCommand,
  SyncPersistenceCommand,
  SyncPersistenceContributionRegistration,
  SyncPersistenceContributionOutcome,
  SyncPersistenceContributionEffect,
  SyncPersistenceContributions,
  SyncPersistenceModule,
  SyncRunInspection,
  RefreshSyncBootstrapCommand,
  SyncPersistenceLifecycleCommand,
  SyncPersistenceOccurrenceResult,
  SyncPersistenceDesireObservationResult,
  SyncPersistencePollingResult,
  SyncPersistenceAbsentProjectionsResult,
  SyncPersistenceFinalizedAbsenceResult,
  SyncPersistenceContributionCommandResult,
  MarkDesiredProjectionsAbsentCommand,
  FinalizeDesiredAbsenceCommand,
  RecordDesireObservationCommand,
  ImmediateSyncBootstrapCommand,
  AcquirePollingInput,
  ApplySyncContributionCommand,
  SyncPersistenceContributionKind,
  ReconciliationContributionEvidence,
  SyncProcessContributionEvidence,
  CompleteSyncTriggerProcessingInput,
  CompleteSyncRunInput,
  RequestManualSyncRunInput,
  ManualSyncRunRequest,
  InspectSyncScheduleInput,
  SyncScheduleInspection,
  EnableSyncScheduleInput,
  FailSyncRunInput,
  DisableSyncScheduleInput,
  ClaimSyncScheduleInput,
  LockSyncRunInput,
  RegisterSyncScheduleInput,
  RenewSyncRunLeaseInput,
  RetrySyncRunInput,
  UpdateSyncScheduleRecurrenceInput,
  type ReconciliationState
} from '../contracts/sync-persistence.js';
import {
  isSyncPersistenceContributionRegistration,
  SyncPersistenceCommandError,
  SyncPersistenceOperationError,
  updateSyncScheduleRecurrenceInputSchema
} from '../contracts/sync-persistence.js';
import {
  EntityPersistenceRegistry,
  type AsyncEntityPersistenceContribution
} from '../contracts/entity-persistence.js';
import {
  buildBootstrapEvidence,
  buildBootstrapProposal,
} from './sqlite-bootstrap-storage.js';
import {
  SyncRunClaim,
  SyncScheduleDefinition,
  SyncScheduleRegistration
} from '../contracts/sync-schedule.js';
import {
  syncScheduleDefinitionSchema
} from '../contracts/sync-schedule.js';
import {
  claimSyncSchedule,
  nextOccurrence,
  type SyncScheduleClaimAdapter
} from '../domain/sync-transitions.js';
import {
  CompleteSyncClaimCommand,
  SetSyncProcessPhaseCommand,
  SyncPersistenceContributionsProvider
} from './app-persistence-contract.js';
import {
  completeProcessedTrigger,
  materializeSyncBootstrapActivationTar
} from './engine-tar.js';
import {
  assertEngineReconciliationContributionEvidence,
  assertEngineSyncOccurrenceTransition,
  assertEngineSyncRunLease,
  assertEngineSyncProcessContributionEvidence,
  planEngineSyncOccurrenceFinalization
} from './engine-sync-occurrence-transition.js';
import {
  acquireEnginePolling,
  assertEnginePersistedPollingEvidence
} from './engine-sync-polling-transition.js';
import {
  getSelectedSyncStorageCapabilities,
  SyncStorageOperationError,
  type SyncStorageMaybePromise,
  type SyncStorageSnapshot,
  type SyncOccurrenceStorageSnapshot,
  type SyncScheduleStorageSnapshot,
  type SyncStorageCapabilities,
  type SyncTarMaterializationStorageSnapshot,
  type PersistSyncBootstrapRefreshOutcomeEffect,
  type PersistSyncBootstrapRefreshReviewCaseEffect,
} from './sync-storage-capabilities.js';
import {
  engineSyncReconciliationPollingEvidenceRevision,
  executeEngineSyncReconciliationTransition,
  type EngineSyncReconciliationHandoffSnapshot
} from './engine-sync-reconciliation-transition.js';
import {
  executeEngineSyncBootstrapActivationCommand,
  executeEngineSyncBootstrapActivationTransition,
  planEngineSyncBootstrapActivationEvidence
} from './engine-sync-bootstrap-activation-transition.js';
import {
  assertEngineSyncBootstrapPhase,
  assertEngineSyncBootstrapReport,
  assertEngineSyncBootstrapRevision,
  bootstrapRefreshInspection,
  executeEngineSyncBootstrapPairingReviewTransition,
  executeEngineSyncBootstrapProposalAcceptanceTransition,
  executeEngineSyncBootstrapRefreshTransition,
  executeEngineSyncBootstrapStartTransition,
  executeEngineSyncBootstrapTargetClassificationTransition,
  planEngineSyncBootstrapReviewHandoff,
  resolveEngineSyncBootstrapReviewPhase,
  resolveEngineSyncBootstrapOperatorCommand
} from './engine-sync-bootstrap-review-transition.js';
import {
  engineSyncScheduleRegistrationFromStorage,
  engineSyncBootstrapRequired,
  executeSyncEngineSyncManualRunAdmissionTransition,
  executeSyncEngineSyncScheduleBootstrapTransition,
  executeSyncEngineSyncScheduleIntentTransition,
  planEngineSyncOccurrenceIdentity,
  resolveEngineSyncBootstrapScheduleRestoration,
  type EngineSyncOccurrenceIdentity
} from './engine-sync-schedule-transition.js';
import {
  sqliteSyncStorageResult
} from './sqlite-shared.js';
import {
  SqliteOperation
} from './sqlite-shared.js';
import {
  asAsyncPersistenceModule,
  SqliteAsyncAppPersistenceSession,
  type SqliteAsyncSessionPersistence,
} from './sqlite-session.js';


type InternalSyncPersistenceLifecycleCommand =
  | SyncPersistenceLifecycleCommand
  | SetSyncProcessPhaseCommand
  | CompleteSyncClaimCommand;

type InternalSyncPersistenceCommand =
  | SyncPersistenceCommand
  | InternalSyncPersistenceLifecycleCommand;

export interface SqliteSyncPersistenceHost
  extends SqliteAsyncSessionPersistence {
  checkpointSyncBootstrapActivation<Result>(
    operation: () => Result | Promise<Result>,
  ): Promise<
    | { readonly kind: 'COMPLETED'; readonly value: Result }
    | { readonly kind: 'ROLLED_BACK'; readonly error: unknown }
  >;
}

function syncStorageFailureMessage(error: unknown): string {
  if (error instanceof SyncStorageOperationError) {
    return error.cause instanceof Error
      ? error.cause.message
      : String(error.cause ?? error);
  }
  return inspectionErrorMessage(error);
}

function inspectionErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}


function isSyncPersistenceContributionEffect(
  value: unknown,
): value is SyncPersistenceContributionEffect {
  if (typeof value !== 'object' || value === null) return false;
  switch ((value as { effect?: unknown }).effect) {
    case 'observeDesire':
    case 'markDesiredProjectionsAbsent':
    case 'upsertDesiredProjection':
    case 'upsertReconciliationMapping':
    case 'replaceReconciliationMapping':
    case 'archiveSupersededReconciliationMappings':
    case 'markSyncLogsState':
    case 'replaceMapping':
      return true;
    default:
      return false;
  }
}

function commandForSyncPersistenceContributionEffect(
  effect: SyncPersistenceContributionEffect,
): SyncPersistenceLifecycleCommand {
  switch (effect.effect) {
    case 'observeDesire':
      return { kind: 'RECORD_DESIRE_OBSERVATION', ...effect };
    case 'markDesiredProjectionsAbsent':
      return { kind: 'MARK_DESIRED_PROJECTIONS_ABSENT', ...effect };
    case 'upsertDesiredProjection':
      return { kind: 'UPSERT_DESIRED_PROJECTION', ...effect };
    case 'upsertReconciliationMapping':
      return { kind: 'UPSERT_RECONCILIATION_MAPPING', ...effect };
    case 'replaceReconciliationMapping':
      return { kind: 'REPLACE_RECONCILIATION_MAPPING', ...effect };
    case 'archiveSupersededReconciliationMappings':
      return {
        kind: 'ARCHIVE_SUPERSEDED_RECONCILIATION_MAPPINGS',
        ...effect,
      };
    case 'markSyncLogsState':
      return { kind: 'MARK_SYNC_LOGS_STATE', ...effect };
    case 'replaceMapping':
      return { kind: 'REPLACE_MAPPING', ...effect };
  }
}

export class SqliteSyncPersistenceModule implements SyncPersistenceModule {
  readonly #persistence: SqliteSyncPersistenceHost;
  private readonly contributions: SyncPersistenceContributions;
  private readonly entitySession: SqliteAsyncAppPersistenceSession;
  private readonly domainContributions = new Map<
    string,
    SyncPersistenceContributionRegistration
  >();

  public constructor(
    persistence: SqliteSyncPersistenceHost,
    entityPersistence: AsyncEntityPersistenceContribution,
    contributionsProvider: SyncPersistenceContributionsProvider,
  ) {
    this.#persistence = persistence;
    this.entitySession = new SqliteAsyncAppPersistenceSession(persistence);
    Object.assign(this.entitySession, {
      sync: asAsyncPersistenceModule(this),
    });
    const contributions = typeof contributionsProvider === 'function'
      ? contributionsProvider({
          sync: this,
          entities: new EntityPersistenceRegistry(entityPersistence).bind(
            this.entitySession,
          ),
        })
      : contributionsProvider;
    this.contributions = contributions;
    for (const contribution of contributions.contributions ?? []) {
      this.#registerContribution(contribution);
    }
  }

  public requestManualSyncRun(
    input: RequestManualSyncRunInput,
  ): ManualSyncRunRequest {
    return this.requestManualScheduleRun(
      input.processName,
      input.requestedAt,
    );
  }

  public registerSyncSchedule(
    input: RegisterSyncScheduleInput,
  ): SyncScheduleRegistration {
    return runSyncPersistenceOperation(
      'REGISTER_SYNC_SCHEDULE',
      () => {
        const { now, ...definition } = input;
        return this.registerSchedule(
          definition,
          now,
        );
      },
    );
  }

  public inspectSyncRun(syncRunId: string): SyncRunInspection | undefined {
    return runSyncPersistenceOperation('INSPECT_SYNC_RUN', () => {
      const loaded = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).syncOccurrence.load({ syncRunId });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      return loaded.kind === 'MISSING'
        ? undefined
        : sqliteSyncRunInspection(loaded.value);
    });
  }

  public lockSyncRun(input: LockSyncRunInput): SyncRunClaim {
    return runSyncPersistenceOperation('LOCK_SYNC_RUN', () =>
      this.#persistence.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const loaded = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (loaded.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'NOT_FOUND',
          `Sync Run ${input.syncRunId} was not found`,
        );
      }
      const claimed = storage.syncOccurrence.claim({
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: input.leaseExpiresAt,
        now: (input.now ?? new Date()).toISOString(),
      });
      if (claimed instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (claimed.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} has no claimable lease`,
        );
      }
      const attached = storage.schedule.claimLease({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: input.leaseExpiresAt,
      });
      if (attached instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      if (attached.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} rejected its lease`,
        );
      }
      const refreshed = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (refreshed instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (refreshed.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Run ${input.syncRunId} disappeared after claim`,
        );
      }
      return sqliteSyncRunClaim(refreshed.value);
      })());
  }

  public renewSyncRunLease(input: RenewSyncRunLeaseInput): SyncRunClaim {
    return runSyncPersistenceOperation('RENEW_SYNC_RUN_LEASE', () =>
      this.#persistence.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const loaded = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (loaded.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'NOT_FOUND',
          `Sync Run ${input.syncRunId} was not found`,
        );
      }
      const now = (input.now ?? new Date()).toISOString();
      const renewed = storage.syncOccurrence.renewLease({
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: input.leaseExpiresAt,
        now,
      });
      if (renewed instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (renewed.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} lease is no longer active`,
        );
      }
      const scheduleRenewal = storage.schedule.renewLease({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: input.leaseExpiresAt,
      });
      if (scheduleRenewal instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      if (scheduleRenewal.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} did not renew its lease`,
        );
      }
      const refreshed = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (refreshed instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (refreshed.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Run ${input.syncRunId} disappeared after lease renewal`,
        );
      }
      return sqliteSyncRunClaim(refreshed.value);
      })());
  }

  public retrySyncRun(
    input: RetrySyncRunInput,
  ): SyncPersistenceOccurrenceResult {
    return runSyncPersistenceOperation('RETRY_SYNC_RUN', () =>
      this.#persistence.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const loaded = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (loaded.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'NOT_FOUND',
          `Sync Run ${input.syncRunId} was not found`,
        );
      }
      const released = storage.syncOccurrence.release({
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        errorMessage: input.errorMessage,
        ...(input.now === undefined ? {} : { now: input.now.toISOString() }),
      });
      if (released instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (released.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} lease is no longer active`,
        );
      }
      const scheduleRelease = storage.schedule.releaseLease({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
      });
      if (scheduleRelease instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      if (scheduleRelease.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} did not release its lease`,
        );
      }
      return this.syncRunResult('RETRY_SYNC_RUN', input.syncRunId);
      })());
  }

  public completeSyncRun(
    input: CompleteSyncRunInput,
  ): SyncPersistenceOccurrenceResult {
    return runSyncPersistenceOperation('COMPLETE_SYNC_RUN', () =>
      this.#persistence.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const loaded = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (loaded.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'NOT_FOUND',
          `Sync Run ${input.syncRunId} was not found`,
        );
      }
      assertEngineSyncRunLease({
        syncRunId: input.syncRunId,
        phase: loaded.value.phase,
        leaseOwner: loaded.value.leaseOwner,
        leaseExpiresAt: loaded.value.leaseExpiresAt,
        completedAt: loaded.value.completedAt,
        expectedLeaseOwner: input.leaseOwner,
        ...(input.now === undefined
          ? {}
          : { leaseFenceAt: input.now.toISOString() }),
      });
      const finalization = storage.syncOccurrence.loadFinalization({
        triggerId: loaded.value.triggerId,
      });
      if (finalization instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (finalization.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Run ${input.syncRunId} finalization evidence was not found`,
        );
      }
      const finalized = storage.syncOccurrence.finalize({
        syncRunId: input.syncRunId,
        phase: planEngineSyncOccurrenceFinalization({
          hasPendingManualReview:
            finalization.value.hasPendingManualReview,
          hasIncompleteAction: finalization.value.hasIncompleteAction,
        }),
      });
      if (finalized instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (finalized.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} could not be completed`,
        );
      }
      const released = storage.schedule.completeOccurrence({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
      });
      if (released instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      if (released.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} did not release its run`,
        );
      }
      return this.syncRunResult('COMPLETE_SYNC_RUN', input.syncRunId);
      })());
  }

  public failSyncRun(
    input: FailSyncRunInput,
  ): SyncPersistenceOccurrenceResult {
    return runSyncPersistenceOperation('FAIL_SYNC_RUN', () =>
      this.#persistence.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const loaded = storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (loaded.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'NOT_FOUND',
          `Sync Run ${input.syncRunId} was not found`,
        );
      }
      const now = (input.now ?? new Date()).toISOString();
      assertEngineSyncRunLease({
        syncRunId: input.syncRunId,
        phase: loaded.value.phase,
        leaseOwner: loaded.value.leaseOwner,
        leaseExpiresAt: loaded.value.leaseExpiresAt,
        completedAt: loaded.value.completedAt,
        expectedLeaseOwner: input.leaseOwner,
        leaseFenceAt: now,
      });
      const failed = storage.syncOccurrence.fail({
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        errorMessage: input.errorMessage,
        now,
      });
      if (failed instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (failed.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} could not be failed`,
        );
      }
      const released = storage.schedule.completeOccurrence({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
      });
      if (released instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      if (released.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} did not release its run`,
        );
      }
      return this.syncRunResult('FAIL_SYNC_RUN', input.syncRunId);
      })());
  }

  public inspectSyncSchedule(
    input: InspectSyncScheduleInput,
  ): SyncScheduleInspection {
    return this.inspectSchedule(
      input.processName,
      input.now,
    );
  }

  public enableSyncSchedule(
    input: EnableSyncScheduleInput,
  ): SyncScheduleRegistration {
    return this.enableSchedule(
      input.processName,
      input.now,
    );
  }

  public disableSyncSchedule(
    input: DisableSyncScheduleInput,
  ): SyncScheduleRegistration {
    return this.disableSchedule(
      input.processName,
    );
  }

  public updateSyncScheduleRecurrence(
    input: UpdateSyncScheduleRecurrenceInput,
  ): SyncScheduleInspection {
    return this.updateScheduleRecurrence(input);
  }

  public async applyReconciliationContribution<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    contribution: string,
    occurrenceId: string,
    input: Input,
  ): Promise<SyncPersistenceContributionCommandResult<Invariant>> {
    return this.#applyContribution(
      'APPLY_SYNC_RECONCILIATION_CONTRIBUTION',
      contribution,
      occurrenceId,
      input,
    );
  }

  public async applyProcessContribution<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    contribution: string,
    occurrenceId: string,
    input: Input,
  ): Promise<SyncPersistenceContributionCommandResult<Invariant>> {
    return this.#applyContribution(
      'APPLY_SYNC_PROCESS_CONTRIBUTION',
      contribution,
      occurrenceId,
      input,
    );
  }

  public async applyFinalizationContribution<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    contribution: string,
    occurrenceId: string,
    input: Input,
  ): Promise<SyncPersistenceContributionCommandResult<Invariant>> {
    return this.#applyContribution(
      'APPLY_SYNC_FINALIZATION_CONTRIBUTION',
      contribution,
      occurrenceId,
      input,
    );
  }

  async #applyContribution<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    kind: SyncPersistenceContributionKind,
    contribution: string,
    occurrenceId: string,
    input: Input,
  ): Promise<SyncPersistenceContributionCommandResult<Invariant>> {
    const registration = this.domainContributions.get(
      `${kind}:${contribution}`,
    );
    if (registration === undefined) {
      throw new SyncPersistenceCommandError(
        'MISSING_CONTRIBUTION',
        `No ${kind} contribution is registered as ${contribution}`,
      );
    }

    const plan = registration.plan(input);
    const reconciliation = plan.beginReconciliation;
    if (
      kind === 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION' &&
      reconciliation === undefined
    ) {
      throw new SyncPersistenceCommandError(
        'CONTRIBUTION_FAILED',
        `Sync contribution ${contribution} did not declare ` +
          'a reconciliation lifecycle plan',
      );
    }
    if (
      kind === 'APPLY_SYNC_FINALIZATION_CONTRIBUTION' &&
      plan.finalizeDesiredAbsence === undefined
    ) {
      throw new SyncPersistenceCommandError(
        'CONTRIBUTION_FAILED',
        `Sync contribution ${contribution} did not declare ` +
          'a finalization lifecycle plan',
      );
    }
    if (reconciliation !== undefined) {
      this.#execute({
        kind: 'BEGIN_RECONCILIATION',
        ...reconciliation,
      });
    }
    try {
      return await this.entitySession.transaction(async () => {
        if (plan.finalizeDesiredAbsence !== undefined) {
          this.#execute({
            kind: 'FINALIZE_DESIRED_ABSENCE',
            ...plan.finalizeDesiredAbsence,
          });
        }
        const result = await this.#execute({
          kind,
          contribution,
          occurrenceId,
          input,
        }) as SyncPersistenceContributionCommandResult<Invariant>;
        return result;
      });
    } catch (error) {
      if (reconciliation !== undefined) {
        this.#execute({
          kind: 'FAIL_RECONCILIATION',
          reconciliationRunId: reconciliation.reconciliationRunId,
          message: syncStorageFailureMessage(error),
        });
      }
      throw error;
    }
  }

  public observeDesire(
    observation: DesireObservation,
  ): SyncPersistenceDesireObservationResult {
    return this.#execute({
      kind: 'RECORD_DESIRE_OBSERVATION',
      observation,
    });
  }

  public completeTriggerProcessing(
    input: CompleteSyncTriggerProcessingInput,
  ): void {
    this.#persistence.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const completion = completeProcessedTrigger({
        logAction: (
          transactionId,
          actionIndex,
          targetSystem,
          transformedPayload,
          operation,
          targetId,
          mappingIntent,
          dependencyActionIndexes,
        ) => {
          const materialized =
            storage.syncTarMaterialization.materializeAction({
              transactionId,
              actionIndex,
              action: {
                actionIndex,
                targetSystem,
                transformedPayload,
                ...(operation === undefined ? {} : { operation }),
                ...(targetId === undefined ? {} : { targetId }),
                ...(mappingIntent === undefined ? {} : { mappingIntent }),
                ...(dependencyActionIndexes === undefined
                  ? {}
                  : { dependencyActionIndexes }),
              },
            });
          if (materialized instanceof Promise) {
            throw new Error(
              'Synchronous SQLite Action materialization returned a Promise',
            );
          }
          return materialized;
        },
        replaceTriggerMapping: (mapping) => {
          const replaced =
            storage.identityDesiredState.replaceMapping(mapping);
          if (replaced instanceof Promise) {
            throw new Error(
              'Synchronous SQLite Mapping replacement returned a Promise',
            );
          }
        },
        linkActionToDesire: (identity) => {
          const linked =
            storage.syncTarMaterialization.linkActionToDesire(identity);
          if (linked instanceof Promise) {
            throw new Error(
              'Synchronous SQLite Action linkage returned a Promise',
            );
          }
        },
        linkActionToCurrentDesire: (link) => {
          const linked =
            storage.syncTarMaterialization.linkActionToCurrentDesire(link);
          if (linked instanceof Promise) {
            throw new Error(
              'Synchronous SQLite Action linkage returned a Promise',
            );
          }
        },
        completeTriggerLifecycle: (transactionId) =>
          this.completeTriggerLifecycle(transactionId),
        updateTriggerStatus: (transactionId) => {
          const completed =
            storage.syncTarMaterialization.complete({ transactionId });
          if (completed instanceof Promise) {
            throw new Error(
              'Synchronous SQLite Trigger completion returned a Promise',
            );
          }
        },
      }, input);
      if (completion !== undefined) {
        throw new Error(
          'Synchronous SQLite Trigger completion returned a Promise',
        );
      }
    })();
  }

  private completeTriggerLifecycle(transactionId: string): void {
    this.#execute({
      kind: 'COMPLETE_SYNC_PROCESS',
      transactionId,
    });
  }

  #registerContribution(
    contribution: SyncPersistenceContributionRegistration,
  ): void {
    if (!isSyncPersistenceContributionRegistration(contribution)) {
      throw new SyncPersistenceCommandError(
        'MISSING_CONTRIBUTION',
        'Sync contribution was not created by the contribution factory',
      );
    }
    const key = `${contribution.kind}:${contribution.name}`;
    if (this.domainContributions.has(key)) {
      throw new SyncPersistenceCommandError(
        'MISSING_CONTRIBUTION',
        `Sync contribution ${contribution.name} is already registered for ` +
          contribution.kind,
      );
    }
    this.domainContributions.set(key, contribution);
  }

  public getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): {
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined {
    const stored = getSelectedSyncStorageCapabilities(
      this.#persistence,
    ).identityDesiredState.loadMappedTarget({
      entityId,
      internalId,
      targetSystemId,
    });
    if (stored instanceof Promise) {
      throw new Error(
        'Synchronous SQLite Mapping storage returned a Promise',
      );
    }
    return stored.kind === 'FOUND'
      ? {
          externalId: stored.value.externalId,
          deliveredProjection: stored.value.deliveredProjection,
        }
      : undefined;
  }

  public resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): string | undefined {
    const stored = getSelectedSyncStorageCapabilities(
      this.#persistence,
    ).identityDesiredState.resolveCanonicalIdentity({
      entityId,
      systemId,
      externalId,
    });
    if (stored instanceof Promise) {
      throw new Error(
        'Synchronous SQLite Identity storage returned a Promise',
      );
    }
    return stored.kind === 'FOUND' ? stored.value.internalId : undefined;
  }

  public hasActiveSyncMapping(
    entityId: string,
    internalId: string,
  ): boolean {
    const stored = getSelectedSyncStorageCapabilities(this.#persistence)
      .identityDesiredState.hasActiveMapping({ entityId, internalId });
    if (stored instanceof Promise) {
      throw new Error('Synchronous SQLite Mapping storage returned a Promise');
    }
    return stored;
  }

  public getSyncProcessContributionEvidence(
    transactionId: string,
  ): SyncProcessContributionEvidence {
    let stored: SyncStorageMaybePromise<
      SyncStorageSnapshot<SyncTarMaterializationStorageSnapshot>
    >;
    try {
      stored = getSelectedSyncStorageCapabilities(this.#persistence)
        .syncTarMaterialization.load({ transactionId });
    } catch (error) {
      if (
        error instanceof SyncStorageOperationError &&
        error.cause instanceof SyntaxError
      ) {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Process occurrence ${transactionId} has invalid payload`,
          { cause: error.cause },
        );
      }
      throw error;
    }
    if (stored instanceof Promise) {
      throw new Error('Synchronous SQLite TAR storage returned a Promise');
    }
    if (stored.kind === 'MISSING') {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Process occurrence ${transactionId} was not found`,
      );
    }
    const parsed = z.object({
      processName: z.string(),
      syncRunId: z.string(),
      status: z.enum(['COMPLETE', 'PARTIAL']),
      recordCount: z.number().int().nonnegative(),
      reviewCount: z.number().int().nonnegative(),
    }).passthrough().safeParse(stored.value.rawPayload);
    if (!parsed.success) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Process occurrence ${transactionId} lacks contribution ` +
          'evidence',
        { cause: parsed.error },
      );
    }
    return {
      transactionId,
      processName: parsed.data.processName,
      syncRunId: parsed.data.syncRunId,
      state: parsed.data.status,
      recordCount: parsed.data.recordCount,
      reviewCount: parsed.data.reviewCount,
    };
  }
  public getReconciliationContributionEvidence(
    reconciliationRunId: string,
  ): ReconciliationContributionEvidence {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.loadReconciliation({ reconciliationRunId });
    if (loaded instanceof Promise) {
      throw new Error(
        'Synchronous SQLite Reconciliation storage returned a Promise',
      );
    }
    if (
      loaded.kind === 'MISSING' ||
      (loaded.value.status !== 'SUCCESS' &&
        loaded.value.status !== 'PARTIAL')
    ) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Reconciliation occurrence ${reconciliationRunId} was not complete`,
      );
    }
    return {
      reconciliationRunId,
      state: loaded.value.status,
      matchedCount: loaded.value.matchedCount,
      unmappedCount: loaded.value.unmappedCount,
      pendingManualReviewCount: loaded.value.pendingManualReviewCount,
      policySatisfied: loaded.value.policySatisfied,
    };
  }

  public async acquirePolling(
    input: AcquirePollingInput,
  ): Promise<SyncPersistencePollingResult> {
    const storage = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation;
    return acquireEnginePolling(input, {
      getCompletedPollingRun: (systemId, entityId, syncRunId) => {
        const completed = storage.loadCompleted({
          systemId,
          entityId,
          syncRunId,
        });
        if (completed instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
        return completed.kind === 'FOUND' ? completed.value : undefined;
      },
      listPollingEvidence: (pollingRunId) => {
        const evidence = storage.listEvidence({ pollingRunId });
        if (evidence instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
        return evidence;
      },
      ensurePollingEntities: (system, entity) => {
        const ensured = storage.ensureEntities({ system, entity });
        if (ensured instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
      },
      beginPollingRun: (pollingRunId, systemId, entityId) => {
        const begun = storage.begin({ pollingRunId, systemId, entityId });
        if (begun instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
      },
      getPollingProgress: (pollingRunId) => {
        const progress = storage.loadProgress?.({ pollingRunId });
        if (progress === undefined) {
          throw new Error('Synchronous Polling storage has no progress adapter');
        }
        if (progress instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
        return progress;
      },
      stagePollingPage: (
        pollingRunId,
        pageIndex,
        checkpointBefore,
        checkpointAfter,
        records,
      ) => {
        const staged = storage.stagePage?.({
          pollingRunId,
          pageIndex,
          checkpointBefore,
          checkpointAfter,
          records,
        });
        if (staged === undefined) {
          throw new Error('Synchronous Polling storage has no page adapter');
        }
        if (staged instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
      },
      completePollingRun: (
        pollingRunId,
        systemId,
        entityId,
        syncRunId,
        records,
        options,
        verifyPublication,
      ) => {
        return this.#persistence.transaction(() => {
          const published = storage.publish({
            pollingRunId,
            systemId,
            entityId,
            syncRunId,
            records,
            ...(options === undefined ? {} : options),
          });
          if (published instanceof Promise) {
            throw new Error('Synchronous Polling storage returned a Promise');
          }
          verifyPublication?.(published);
          return published;
        })();
      },
      failPollingRun: (pollingRunId, message) => {
        const failed = storage.fail({
          pollingRunId,
          errorMessage: message,
        });
        if (failed instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
      },
      retryPollingRun: (
        pollingRunId,
        diagnostic,
        message,
        nextAttemptAt,
      ) => {
        const retried = storage.retry({
          pollingRunId,
          diagnostic,
          errorMessage: message,
          nextAttemptAt,
        });
        if (retried instanceof Promise) {
          throw new Error('Synchronous Polling storage returned a Promise');
        }
      },
      pollingResult: (kind, pollingRunId) =>
        this.pollingResult(kind, pollingRunId),
    });
  }

  public getLatestBootstrapRun(
    processName: string,
  ): PersistedSyncBootstrapRun | undefined {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .bootstrap.loadLatest({ processName });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    return loaded.kind === 'MISSING'
      ? undefined
      : {
          id: loaded.value.bootstrapRunId,
          syncRunId: loaded.value.syncRunId,
          status: loaded.value.status,
        };
  }

  public getBootstrapSnapshots(
    bootstrapRunId: string,
  ): PersistedSyncBootstrapSnapshots | undefined {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .bootstrap.loadSnapshots({ bootstrapRunId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    return loaded.kind === 'MISSING' ? undefined : { ...loaded.value };
  }

  public isBootstrapRequired(processName: string): boolean {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .bootstrap.loadRequirement({ processName });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    return engineSyncBootstrapRequired({
      policy: loaded.policy,
      latestStatus: loaded.latestStatus,
      hasActiveRun: loaded.latestStatus !== undefined &&
        ['BOOTSTRAPPING', 'AWAITING_REVIEW', 'AWAITING_ACTIVATION']
          .includes(loaded.latestStatus),
      hasSuccessfulRun: loaded.hasSuccessfulRun,
    });
  }

  public getCompletedPollingRun(
    systemId: string,
    entityId: string,
    syncRunId: string,
  ): { pollingRunId: string; recordCount: number } | undefined {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.loadCompleted({ systemId, entityId, syncRunId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Polling storage returned a Promise');
    }
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  public getLatestCompletePollingRunId(
    systemId: string,
    entityId: string,
  ): string | undefined {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.loadLatestComplete({ systemId, entityId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Polling storage returned a Promise');
    }
    return loaded.kind === 'FOUND' ? loaded.value.pollingRunId : undefined;
  }

  public listLatestSyncLogs(
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[] {
    const logs = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.listLatestLogs({ systemId, entityId });
    if (logs instanceof Promise) {
      throw new Error('Synchronous Polling storage returned a Promise');
    }
    return [...logs];
  }

  public listSyncLogsForPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[] {
    const logs = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.listLogs({
        pollingRunId,
        systemId,
        entityId,
      });
    if (logs instanceof Promise) {
      throw new Error('Synchronous Polling storage returned a Promise');
    }
    return [...logs];
  }

  public findReconciliationIdentity(
    entityId: string,
    log: PersistedSyncLog,
    state: ReconciliationState | 'ACTIVE' | 'ARCHIVED',
  ): string | undefined {
    const stored = getSelectedSyncStorageCapabilities(
      this.#persistence,
    ).identityDesiredState.findReconciliationIdentity({
      entityId,
      log,
      state,
    });
    if (stored instanceof Promise) {
      throw new Error(
        'Synchronous SQLite Reconciliation Identity storage returned a Promise',
      );
    }
    return stored.kind === 'FOUND' ? stored.value.internalId : undefined;
  }

  public countExclusiveMappingViolations(entityId: string): number {
    const stored = getSelectedSyncStorageCapabilities(this.#persistence)
      .identityDesiredState.countExclusiveMappingViolations({ entityId });
    if (stored instanceof Promise) {
      throw new Error('Synchronous SQLite Mapping storage returned a Promise');
    }
    return stored;
  }

  public hasOtherMappedExternalRecord(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): boolean {
    const stored = getSelectedSyncStorageCapabilities(this.#persistence)
      .identityDesiredState.hasOtherMappedExternalRecord({
        entityId,
        log,
        internalId,
      });
    if (stored instanceof Promise) {
      throw new Error('Synchronous SQLite Mapping storage returned a Promise');
    }
    return stored;
  }

  public isActionEligibleForDelivery(actionId: string): boolean {
    const stored = getSelectedSyncStorageCapabilities(this.#persistence)
      .syncTarMaterialization.isActionEligibleForDelivery({ actionId });
    if (stored instanceof Promise) {
      throw new Error('Synchronous SQLite TAR storage returned a Promise');
    }
    return stored;
  }

  public updateDeliveryStatus(transactionId: string): void {
    this.#persistence.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this.#persistence);
      const delivery = storage.syncTarMaterialization.loadDelivery({
        transactionId,
      });
      if (delivery instanceof Promise) {
        throw new Error('Synchronous SQLite TAR storage returned a Promise');
      }
      const status = delivery.failedCount > 0
        ? 'FAILED'
        : delivery.pendingCount > 0
          ? 'PENDING'
          : 'SUCCESS';
      const update = storage.bootstrap.updateDeliveryStatus({
        bootstrapRunId: transactionId,
        status,
        deliveryError: delivery.deliveryError,
      });
      if (update instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Bootstrap storage returned a Promise',
        );
      }
      const occurrence = storage.syncOccurrence.loadFinalization({
        triggerId: transactionId,
      });
      if (occurrence instanceof Promise) {
        throw new Error(
          'Synchronous SQLite occurrence storage returned a Promise',
        );
      }
      if (occurrence.kind === 'FOUND') {
        const update = storage.syncOccurrence.updateFinalPhase({
          syncRunId: occurrence.value.syncRunId,
          phase: planEngineSyncOccurrenceFinalization({
            hasPendingManualReview:
              occurrence.value.hasPendingManualReview,
            hasIncompleteAction: occurrence.value.hasIncompleteAction,
          }),
        });
        if (update instanceof Promise) {
          throw new Error(
            'Synchronous SQLite occurrence storage returned a Promise',
          );
        }
      }
    })();
  }

  public inspectBootstrap(
    input: InspectSyncBootstrapInput,
  ): SyncPersistenceBootstrapInspection {
    const stored = getSelectedSyncStorageCapabilities(this.#persistence)
      .bootstrap.inspect(input);
    if (stored instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    if (stored.kind === 'MISSING') {
      throw new Error(
        input.bootstrapRunId === undefined
          ? `No ${input.processName} Sync Bootstrap run exists`
          : `Sync Bootstrap run ${input.bootstrapRunId} was not found`,
      );
    }
    const { run, reviewCases, schedule, activation } = stored.value;
    if (run.processName !== input.processName) {
      throw new Error(
        `Sync Bootstrap run ${run.bootstrapRunId} belongs to ` +
          `${run.processName}, ` +
          `not ${input.processName}`,
      );
    }

    const cases = reviewCases.flatMap((review) => {
      if (review.snapshotStatus !== 'CURRENT') return [];
      if (
        typeof review.proposal.kind !== 'string'
      ) {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Bootstrap review case ${review.id} has malformed proposal data`,
        );
      }
      return [{
        caseId: review.id,
        bootstrapRunId: review.bootstrapRunId,
        systemId: review.systemId,
        externalId: review.externalId,
        reason: review.reason,
        outcome: review.outcome ?? undefined,
        state: review.state,
        candidateRecordIds: [...review.candidateRecordIds],
        snapshotStatus: 'CURRENT' as const,
        proposalKind: review.proposal.kind,
      }];
    });
    const revision = createHash('sha256')
      .update(JSON.stringify({ run, reviewCases, schedule, activation }))
      .digest('hex');

    return {
      revision,
      bootstrapRunId: run.bootstrapRunId,
      processName: run.processName,
      phase: run.status,
      syncRunId: run.syncRunId,
      startedAt: run.startedAt,
      completedAt: run.completedAt ?? undefined,
      errorMessage: run.errorMessage ?? undefined,
      sourceSystemId: run.sourceSystemId,
      targetSystemId: run.targetSystemId ?? undefined,
      sourceSnapshotId: run.sourcePollingRunId ?? undefined,
      targetSnapshotId: run.targetPollingRunId ?? undefined,
      ...(run.deliveryStatus === null || activation === undefined
        ? {}
        : { deliveryStatus: run.deliveryStatus }),
      ...(activation === undefined
        ? {}
        : {
            triggerId: activation.triggerId,
            actionCount: activation.actionCount,
            actionCounts: {
              pending: activation.pendingCount,
              processing: activation.processingCount,
              success: activation.successCount,
              failed: activation.failedCount,
            },
          }),
      reviewCounts: {
        current: cases.length,
        open: cases.filter(({ state }) => state === 'OPEN').length,
        resolved: cases.filter(({ state }) => state === 'RESOLVED').length,
      },
      cases,
      schedule: {
        registered: schedule !== undefined,
        enabled: schedule?.enabled,
        nextDueAt: schedule?.nextDueAt,
        wasEnabledBeforeBootstrap:
          run.scheduleWasEnabled === null
            ? undefined
            : run.scheduleWasEnabled,
      },
    };
  }

  public beginBootstrap(
    input: Omit<BeginSyncBootstrapCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection {
    return this.#execute({ kind: 'BEGIN_BOOTSTRAP', ...input });
  }

  public executeBootstrapOperatorCommand(
    command: ResolvedSyncBootstrapOperatorCommand,
  ):
    | SyncBootstrapOperatorPersistenceResult
    | Promise<SyncBootstrapOperatorPersistenceResult> {
    const persistenceCommand =
      resolveEngineSyncBootstrapOperatorCommand(command);
    if (persistenceCommand.kind === 'REFRESH_BOOTSTRAP') {
      return this.#execute(persistenceCommand).then((inspection) =>
        ({ kind: command.kind, inspection }) as
          SyncBootstrapOperatorPersistenceResult
      );
    }
    if (persistenceCommand.kind === 'ACTIVATE_BOOTSTRAP') {
      return this.entitySession.transaction(async () => {
        const checkpoint = await this.#persistence
          .checkpointSyncBootstrapActivation(
            async () => await this.#execute(persistenceCommand),
          );
        return executeEngineSyncBootstrapActivationCommand(checkpoint, {
          recordFailure: async (failureMessage) => {
            this.#failBootstrapIn(
              command.processName,
              command.bootstrapRunId,
              failureMessage,
              ['AWAITING_REVIEW', 'AWAITING_ACTIVATION'],
            );
          },
        });
      }).then((outcome) => {
        if (outcome.kind === 'FAILED') throw outcome.error;
        return {
          kind: command.kind,
          inspection: outcome.value,
        } as SyncBootstrapOperatorPersistenceResult;
      });
    }
    return {
      kind: command.kind,
      inspection: this.#execute(persistenceCommand),
    } as SyncBootstrapOperatorPersistenceResult;
  }

  public completeBootstrap(
    input: Omit<CompleteSyncBootstrapCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection {
    return this.#execute({ kind: 'COMPLETE_BOOTSTRAP', ...input });
  }

  #failBootstrapIn(
    processName: string,
    bootstrapRunId: string,
    message: string,
    allowedStatuses: readonly PersistedSyncBootstrapRun['status'][],
  ): void {
    const storage = getSelectedSyncStorageCapabilities(this.#persistence);
    const loaded = storage.bootstrap.loadForUpdate({ bootstrapRunId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    const run = loaded.kind === 'FOUND' ? loaded.value : undefined;
    if (
      run === undefined ||
      run.processName !== processName ||
      !allowedStatuses.includes(run.status)
    ) return;
    const failed = storage.bootstrap.fail({
      bootstrapRunId,
      errorMessage: message,
    });
    if (failed instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    if (failed.kind === 'CONFLICT') return;
    this.#restoreBootstrapSchedule(
      run.processName,
      run.scheduleWasEnabled,
    );
  }

  #restoreBootstrapSchedule(
    processName: string,
    scheduleWasEnabled: boolean | null,
  ): void {
    const storage = getSelectedSyncStorageCapabilities(this.#persistence);
    const schedule = storage.schedule.load({ processName });
    if (schedule instanceof Promise) {
      throw new Error('Synchronous schedule storage returned a Promise');
    }
    if (schedule.kind === 'MISSING') return;
    const restoredEnabled = resolveEngineSyncBootstrapScheduleRestoration({
      storedBootstrapIntent: schedule.value.bootstrapWasEnabled,
      scheduleWasEnabledBeforeBootstrap: scheduleWasEnabled ?? undefined,
      currentEnabled: schedule.value.enabled,
    });
    const restored = storage.schedule.applyIntent({
      processName,
      bootstrapWasEnabled: null,
      enabled: restoredEnabled,
      revisionIncrement: 0,
    });
    if (restored instanceof Promise) {
      throw new Error('Synchronous schedule storage returned a Promise');
    }
  }

  public failBootstrap(
    input: Omit<FailSyncBootstrapCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection {
    return this.#execute({ kind: 'FAIL_BOOTSTRAP', ...input });
  }

  public loadSyncSchedule(
    processName: string,
  ): SyncScheduleRegistration | undefined {
    return runSyncPersistenceOperation(
      'LOAD_SYNC_SCHEDULE',
      () => this.loadSchedule(processName),
    );
  }

  public claimSyncSchedule(
    input: ClaimSyncScheduleInput,
  ): SyncRunClaim | undefined {
    return runSyncPersistenceOperation(
      'CLAIM_SYNC_SCHEDULE',
      () => this.claimSchedule(input.processName, {
        owner: input.leaseOwner,
        ...(input.now === undefined ? {} : { now: input.now }),
        ...(input.leaseDurationMs === undefined
          ? {}
          : { leaseDurationMs: input.leaseDurationMs }),
      }),
    );
  }

  private registerSchedule(
    input: SyncScheduleDefinition,
    now = new Date(),
  ): SyncScheduleRegistration {
    const definition = syncScheduleDefinitionSchema.parse(input);
    this.assertScheduleTimeZone(definition.timeZone);
    const nextDueAt = nextOccurrence(
      definition.recurrence,
      definition.timeZone,
      now,
    );
    const schedule = this.#persistence.transaction(() => {
      sqliteSyncStorageResult(this.syncStorage().schedule.register({
        processName: definition.processName,
        sourceSystem: definition.sourceSystem,
        eventType: definition.eventType,
        bootstrapPolicy: definition.bootstrapPolicy,
        recurrence: definition.recurrence,
        timeZone: definition.timeZone,
        enabled: definition.enabled,
        nextDueAt: nextDueAt.toISOString(),
      }));
      return executeSyncEngineSyncScheduleBootstrapTransition({
        policy: definition.bootstrapPolicy,
      }, {
        latestBootstrapRunId: () =>
          this.getLatestBootstrapRun(definition.processName)?.id,
        createAwaitingBootstrap: () => {
          const registered = this.loadScheduleOrThrow(
            definition.processName,
          );
          sqliteSyncStorageResult(this.syncStorage().bootstrap.admitForStart({
            bootstrapRunId: randomUUID(),
            processName: definition.processName,
            sourceSystemId: definition.sourceSystem,
            targetSystemId: null,
            entityId: null,
            syncRunId: randomUUID(),
            scheduleWasEnabled: registered.enabled,
          }));
        },
        bootstrapRequired: () =>
          this.isBootstrapRequired(definition.processName),
        applyBootstrapGate: (bootstrapRequired) => {
          sqliteSyncStorageResult(
            this.syncStorage().schedule.applyBootstrapGate({
              processName: definition.processName,
              required: bootstrapRequired,
            }),
          );
          return this.loadSchedule(definition.processName);
        },
      });
    })();
    if (schedule === undefined) {
      throw new Error(
        `Failed to persist schedule ${definition.processName}`,
      );
    }
    return schedule;
  }

  private inspectSchedule(
    processName: string,
    now = new Date(),
  ): SyncScheduleInspection {
    const schedule = this.loadScheduleOrThrow(processName);
    return {
      processName: schedule.processName,
      revision: schedule.revision,
      enabled: schedule.enabled,
      recurrence: schedule.recurrence,
      timeZone: schedule.timeZone,
      nextDueAt: schedule.nextDueAt,
      due: schedule.nextDueAt <= now.toISOString(),
      ...(schedule.lastOccurrenceAt === undefined
        ? {}
        : { lastOccurrenceAt: schedule.lastOccurrenceAt }),
      ...(schedule.activeRunId === undefined
        ? {}
        : { activeRunId: schedule.activeRunId }),
      bootstrapGate: {
        policy: schedule.bootstrapPolicy,
        required: this.isBootstrapRequired(processName),
      },
    };
  }

  private enableSchedule(
    processName: string,
    now = new Date(),
  ): SyncScheduleRegistration {
    const enabled = this.setScheduleEnabled(processName, true);
    if (enabled.activeRunId === undefined) {
      const nextDueAt = nextOccurrence(
        enabled.recurrence,
        enabled.timeZone,
        now,
      ).toISOString();
      sqliteSyncStorageResult(this.syncStorage().schedule.applyIntent({
        processName,
        bootstrapWasEnabled:
          this.loadScheduleStorage(processName)?.bootstrapWasEnabled ?? null,
        enabled: enabled.enabled,
        revisionIncrement: 0,
        nextDueAt,
      }));
    }
    return this.loadScheduleOrThrow(processName);
  }

  private disableSchedule(
    processName: string,
  ): SyncScheduleRegistration {
    return this.setScheduleEnabled(processName, false);
  }

  private updateScheduleRecurrence(
    input: UpdateSyncScheduleRecurrenceInput,
  ): SyncScheduleInspection {
    const command = updateSyncScheduleRecurrenceInputSchema.parse(input);
    this.assertScheduleTimeZone(command.timeZone);
    const now = command.now ?? new Date();
    this.#persistence.transaction(() => {
      const schedule = this.loadScheduleOrThrow(command.processName);
      if (schedule.revision !== command.expectedRevision) {
        throw new SyncPersistenceCommandError(
          'STALE_REVISION',
          `Sync Schedule ${command.processName} has a stale revision`,
        );
      }
      const recurrenceChanged =
        JSON.stringify(schedule.recurrence) !==
        JSON.stringify(command.recurrence);
      const timeZoneChanged = schedule.timeZone !== command.timeZone;
      if (!recurrenceChanged && !timeZoneChanged) {
        return;
      }
      const updated = sqliteSyncStorageResult(
        this.syncStorage().schedule.updateRecurrence({
          processName: command.processName,
          recurrence: command.recurrence,
          timeZone: command.timeZone,
          nextDueAt: nextOccurrence(
            command.recurrence,
            command.timeZone,
            now,
          ).toISOString(),
          expectedRevision: Number(command.expectedRevision),
        }),
      );
      if (updated.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'STALE_REVISION',
          `Sync Schedule ${command.processName} has a stale revision`,
        );
      }
    })();
    return this.inspectSchedule(command.processName, now);
  }

  private requestManualScheduleRun(
    processName: string,
    now = new Date(),
  ): ManualSyncRunRequest {
    return this.#persistence.transaction(() => {
      const schedule = this.loadSchedule(processName);
      const occurrenceAt = now.toISOString();
      const existingRun = schedule === undefined
        ? undefined
        : this.loadScheduleRunForOccurrence(
            processName,
            occurrenceAt,
          );
      return executeSyncEngineSyncManualRunAdmissionTransition({
        processName,
        requestedAt: now,
        schedule: schedule === undefined ? undefined : {
          enabled: schedule.enabled,
          ...(schedule.activeRunId === undefined
            ? {}
            : { activeRunId: schedule.activeRunId }),
          sourceSystem: schedule.sourceSystem,
          eventType: schedule.eventType,
        },
        bootstrapRequired: schedule !== undefined &&
          this.isBootstrapRequired(processName),
        existingRunId: existingRun?.syncRunId,
      }, {
        create: (occurrence) => {
          if (schedule === undefined) {
            throw new Error(
              'Manual Sync Schedule state was unexpectedly missing',
            );
          }
          const run = this.persistScheduleOccurrence(schedule, {
            occurrenceAt: occurrence.scheduledOccurrenceAt,
            sourceKind: 'manual',
            identity: occurrence.identity,
          });
          return {
            runId: run.syncRunId,
            triggerId: run.triggerId,
          };
        },
      });
    })();
  }

  private claimSchedule(
    processName: string,
    options: {
      owner: string;
      now?: Date;
      leaseDurationMs?: number;
    },
  ): SyncRunClaim | undefined {
    const now = options.now ?? new Date();
    const leaseDurationMs = options.leaseDurationMs ?? 5 * 60_000;
    return this.#persistence.transaction(() =>
      sqliteSyncStorageResult(claimSyncSchedule(
        this.createScheduleClaimAdapter(),
        {
          processName,
          owner: options.owner,
          now,
          leaseDurationMs,
        },
      )))();
  }

  private createScheduleClaimAdapter(): SyncScheduleClaimAdapter {
    return {
      loadSchedule: (processName) => this.loadSchedule(processName),
      isBootstrapRequired: (processName) =>
        this.isBootstrapRequired(processName),
      loadRun: (runId, processName) => {
        const run = this.loadScheduleRun(runId);
        if (run === undefined) {
          throw new Error(
            `Schedule ${processName} references missing run ${runId}`,
          );
        }
        return {
          phase: run.phase as SyncRunClaim['phase'],
          leaseOwner: run.leaseOwner,
          leaseExpiresAt: run.leaseExpiresAt,
        };
      },
      loadClaim: (runId) => this.toScheduleClaim(
        this.loadScheduleRunOrThrow(runId),
      ),
      claimExpiredRun: (runId, owner, now, leaseExpiresAt) => {
        try {
          this.lockSyncRun({
            syncRunId: runId,
            leaseOwner: owner,
            leaseExpiresAt,
            now,
          });
          return true;
        } catch (error) {
          if (
            error instanceof SyncPersistenceCommandError &&
            error.code === 'LEASE_LOST'
          ) {
            return false;
          }
          throw error;
        }
      },
      loadRunForOccurrence: (processName, scheduledOccurrenceAt) => {
        const run = this.loadScheduleRunForOccurrence(
          processName,
          scheduledOccurrenceAt,
        );
        return run === undefined
          ? undefined
          : { id: run.syncRunId, completedAt: run.completedAt };
      },
      createClaimedOccurrence: (schedule, occurrence) =>
        this.toScheduleClaim(this.persistScheduleOccurrence(schedule, {
          occurrenceAt: occurrence.occurrenceAt,
          sourceKind: 'schedule',
          owner: occurrence.owner,
          leaseExpiresAt: occurrence.leaseExpiresAt,
          nextDueAt: occurrence.nextDueAt,
        })),
      preserveOccurrence: (processName, nextDueAt) => {
        sqliteSyncStorageResult(
          this.syncStorage().schedule.preserveOccurrence({
            processName,
            nextDueAt,
          }),
        );
      },
      attachOccurrence: (processName, runId) => {
        const run = this.loadScheduleRunOrThrow(runId);
        sqliteSyncStorageResult(
          this.syncStorage().schedule.attachOccurrence({
            processName,
            scheduledOccurrenceAt: run.scheduledOccurrenceAt,
            syncRunId: runId,
            leaseOwner: run.leaseOwner,
            leaseExpiresAt: run.leaseExpiresAt,
          }),
        );
      },
    };
  }

  private setScheduleEnabled(
    processName: string,
    enabled: boolean,
  ): SyncScheduleRegistration {
    const schedule = this.loadScheduleStorage(processName);
    if (schedule === undefined) {
      throw new Error(`Sync Schedule ${processName} is not registered`);
    }
    return executeSyncEngineSyncScheduleIntentTransition({
      bootstrapRequired: this.isBootstrapRequired(processName),
      currentEnabled: schedule.enabled,
      storedBootstrapIntent: schedule.bootstrapWasEnabled,
      requestedEnabled: enabled,
    }, {
      apply: (intent) => {
        sqliteSyncStorageResult(
          this.syncStorage().schedule.applyIntent({
            processName,
            bootstrapWasEnabled: intent.bootstrapWasEnabled,
            enabled: intent.enabled,
            revisionIncrement: intent.revisionIncrement,
          }),
        );
        return this.loadScheduleOrThrow(processName);
      },
    });
  }

  private loadSchedule(
    processName: string,
  ): SyncScheduleRegistration | undefined {
    const row = this.loadScheduleStorage(processName);
    return row === undefined
      ? undefined
      : engineSyncScheduleRegistrationFromStorage(row);
  }

  private loadScheduleOrThrow(
    processName: string,
  ): SyncScheduleRegistration {
    const schedule = this.loadSchedule(processName);
    if (schedule === undefined) {
      throw new Error(`Sync Schedule ${processName} is not registered`);
    }
    return schedule;
  }

  private loadScheduleStorage(
    processName: string,
  ): SyncScheduleStorageSnapshot | undefined {
    const loaded = this.syncStorage().schedule.load({ processName });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous schedule storage returned a Promise');
    }
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private loadScheduleRun(
    runId: string,
  ): SyncOccurrenceStorageSnapshot | undefined {
    const loaded = this.syncStorage().syncOccurrence.load({
      syncRunId: runId,
    });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private loadScheduleRunOrThrow(
    runId: string,
  ): SyncOccurrenceStorageSnapshot {
    const run = this.loadScheduleRun(runId);
    if (run === undefined) {
      throw new Error(`Sync Run ${runId} does not exist`);
    }
    return run;
  }

  private loadScheduleRunForOccurrence(
    processName: string,
    scheduledOccurrenceAt: string,
  ): SyncOccurrenceStorageSnapshot | undefined {
    const loaded = this.syncStorage().syncOccurrence.loadForOccurrence({
      processName,
      scheduledOccurrenceAt,
    });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private persistScheduleOccurrence(
    schedule: SyncScheduleRegistration,
    occurrence: {
      occurrenceAt: string;
      sourceKind: 'schedule' | 'manual';
      identity?: EngineSyncOccurrenceIdentity;
      owner?: string;
      leaseExpiresAt?: string;
      nextDueAt?: string;
    },
  ): SyncOccurrenceStorageSnapshot {
    const identity = occurrence.identity ??
      planEngineSyncOccurrenceIdentity({
        processName: schedule.processName,
        scheduledOccurrenceAt: occurrence.occurrenceAt,
        sourceKind: occurrence.sourceKind,
      });
    const existingRun = this.loadScheduleRunForOccurrence(
      schedule.processName,
      occurrence.occurrenceAt,
    );
    if (existingRun !== undefined) {
      return existingRun;
    }
    const runId = randomUUID();
    const run = sqliteSyncStorageResult(
      this.syncStorage().syncOccurrence.create({
        syncRunId: runId,
        triggerId: randomUUID(),
        processName: schedule.processName,
        scheduledOccurrenceAt: occurrence.occurrenceAt,
        sourceSystem: schedule.sourceSystem,
        eventType: schedule.eventType,
        sourceId: identity.sourceId,
        rawPayload: identity.rawPayload,
        idempotencyKey: `${runId}#trigger`,
        leaseOwner: occurrence.owner ?? null,
        leaseExpiresAt: occurrence.leaseExpiresAt ?? null,
      }),
    );
    sqliteSyncStorageResult(
      this.syncStorage().schedule.attachOccurrence({
        processName: schedule.processName,
        scheduledOccurrenceAt: occurrence.occurrenceAt,
        syncRunId: runId,
        leaseOwner: occurrence.owner ?? null,
        leaseExpiresAt: occurrence.leaseExpiresAt ?? null,
        ...(occurrence.nextDueAt === undefined
          ? {}
          : { nextDueAt: occurrence.nextDueAt }),
      }),
    );
    return run;
  }

  private toScheduleClaim(
    row: SyncOccurrenceStorageSnapshot,
  ): SyncRunClaim {
    if (row.leaseOwner === null || row.leaseExpiresAt === null) {
      throw new Error(`Sync Run ${row.syncRunId} has no active lease`);
    }
    return {
      id: row.syncRunId,
      processName: row.processName,
      scheduledOccurrenceAt: row.scheduledOccurrenceAt,
      triggerId: row.triggerId,
      phase: row.phase as SyncRunClaim['phase'],
      attempts: row.attempts,
      leaseOwner: row.leaseOwner,
      leaseExpiresAt: row.leaseExpiresAt,
    };
  }

  private assertScheduleTimeZone(timeZone: string): void {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
    } catch (error) {
      throw new Error(`Invalid IANA time zone "${timeZone}"`, {
        cause: error,
      });
    }
  }

  private syncStorage(): SyncStorageCapabilities {
    return getSelectedSyncStorageCapabilities(this.#persistence);
  }

  public advanceSyncProcess(
    input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult {
    return runSyncPersistenceOperation('ADVANCE_SYNC_PROCESS', () => {
      try {
        return this.#execute({ kind: 'SET_SYNC_PROCESS_PHASE', ...input });
      } catch (error) {
        throw this.translateLeaseContention(error, input);
      }
    });
  }

  public completeSyncClaim(
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult {
    return runSyncPersistenceOperation('COMPLETE_SYNC_CLAIM', () => {
      try {
        return executeEngineSyncReconciliationTransition(input, {
        runInTransaction: (apply) => this.#persistence.transaction(() =>
          apply(this.reconciliationHandoffSnapshot(input), {
          advanceSyncProcess: (advance) =>
            this.#execute({ kind: 'SET_SYNC_PROCESS_PHASE', ...advance }),
          beginReconciliation: (begin) => {
            const begun = getSelectedSyncStorageCapabilities(this.#persistence)
              .pollingReconciliation.beginReconciliation(begin);
            if (begun instanceof Promise) {
              throw new Error(
                'Synchronous Reconciliation storage returned a Promise',
              );
            }
          },
          completeReconciliation: (complete) => {
            const completed =
              getSelectedSyncStorageCapabilities(this.#persistence)
                .pollingReconciliation.completeReconciliation(complete);
            if (completed instanceof Promise) {
              throw new Error(
                'Synchronous Reconciliation storage returned a Promise',
              );
            }
          },
          reconciliationEvidence: (reconciliationRunId) =>
            this.getReconciliationContributionEvidence(reconciliationRunId),
          pollingEvidenceRevision: () =>
            engineSyncReconciliationPollingEvidenceRevision(
              this.reconciliationHandoffSnapshot(input),
            ),
          }))(),
        recordFailure: (failure) => {
          this.#persistence.transaction(() => {
            const storage = getSelectedSyncStorageCapabilities(this.#persistence)
              .pollingReconciliation;
            if (failure.pollingRunId !== undefined) {
              const failed = storage.fail({
                pollingRunId: failure.pollingRunId,
                errorMessage: failure.message,
              });
              if (failed instanceof Promise) {
                throw new Error(
                  'Synchronous Polling storage returned a Promise',
                );
              }
            }
            const failed = storage.failReconciliation({
              reconciliationRunId: input.reconciliationRunId,
              sourceSystemId: input.sourceSystemId,
              targetSystemId: input.targetSystemId,
              entityId: input.entityId,
              message: failure.message,
            });
            if (failed instanceof Promise) {
              throw new Error(
                'Synchronous Reconciliation storage returned a Promise',
              );
            }
          })();
        },
        });
      } catch (error) {
        throw this.translateLeaseContention(error, input);
      }
    });
  }

  private reconciliationHandoffSnapshot(
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): EngineSyncReconciliationHandoffSnapshot {
    const capabilities = getSelectedSyncStorageCapabilities(this.#persistence);
    const loaded = capabilities.syncOccurrence.load({
      syncRunId: input.syncRunId,
    });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    const run = loaded.kind === 'FOUND' ? loaded.value : undefined;
    const handoff = capabilities.pollingReconciliation.loadHandoff({
      pollingRunId: input.pollingRunId,
      syncRunId: input.syncRunId,
      systemId: input.sourceSystemId,
      entityId: input.entityId,
    });
    if (handoff instanceof Promise) {
      throw new Error('Synchronous Reconciliation storage returned a Promise');
    }
    return {
      run: run === undefined
        ? undefined
        : {
            phase: run.phase,
            leaseOwner: run.leaseOwner,
            leaseExpiresAt: run.leaseExpiresAt,
            completedAt: run.completedAt,
          },
      currentPollingRunId: handoff.currentPollingRunId,
      polling: handoff.polling,
      pollingEvidence: handoff.evidence,
    };
  }

  private translateLeaseContention(
    error: unknown,
    input: {
      syncRunId: string;
      leaseOwner: string;
      leaseFenceAt?: string;
    },
  ): unknown {
    const code = (
      typeof error === 'object' && error !== null
        ? (error as { code?: unknown }).code
        : undefined
    );
    if (
      input.leaseFenceAt === undefined
      || (code !== 'SQLITE_BUSY' && code !== 'SQLITE_BUSY_SNAPSHOT')
    ) {
      return error;
    }
    const stored = this.syncStorage().syncOccurrence.load({
      syncRunId: input.syncRunId,
    });
    if (stored instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    const run = stored.kind === 'FOUND' ? stored.value : undefined;
    if (
      run !== undefined
      && run.completedAt === null
      && run.leaseOwner === input.leaseOwner
      && run.leaseExpiresAt !== null
      && run.leaseExpiresAt > input.leaseFenceAt
    ) {
      return error;
    }
    return new SyncPersistenceCommandError(
      'LEASE_LOST',
      `Sync Run ${input.syncRunId} lease is no longer active`,
      { cause: error },
    );
  }

  #execute(
    command: ImmediateSyncBootstrapCommand,
  ): SyncPersistenceBootstrapInspection;
  #execute(
    command: MarkDesiredProjectionsAbsentCommand,
  ): SyncPersistenceAbsentProjectionsResult;
  #execute(
    command: FinalizeDesiredAbsenceCommand,
  ): SyncPersistenceFinalizedAbsenceResult;
  #execute(
    command: RecordDesireObservationCommand,
  ): SyncPersistenceDesireObservationResult;
  #execute<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    command: ApplySyncContributionCommand<Input>,
  ): SyncPersistenceContributionCommandResult<Invariant>;
  #execute(
    command: Exclude<
      InternalSyncPersistenceLifecycleCommand,
      | MarkDesiredProjectionsAbsentCommand
      | FinalizeDesiredAbsenceCommand
      | RecordDesireObservationCommand
    >,
  ): SyncPersistenceOccurrenceResult;
  #execute(
    command: RefreshSyncBootstrapCommand,
  ): Promise<SyncPersistenceBootstrapRefreshInspection>;
  #execute(
    command: InternalSyncPersistenceCommand,
  ):
    | SyncPersistenceBootstrapInspection
    | SyncPersistenceOccurrenceResult
    | SyncPersistencePollingResult
    | SyncPersistenceAbsentProjectionsResult
    | SyncPersistenceFinalizedAbsenceResult
    | SyncPersistenceDesireObservationResult
    | Promise<SyncPersistenceBootstrapInspection> {
    if (command.kind === 'BEGIN_BOOTSTRAP') {
      return this.#persistence.transaction(() => {
        const storage = getSelectedSyncStorageCapabilities(this.#persistence);
        const loaded = storage.bootstrap.loadLatestForUpdate({
          processName: command.processName,
        });
        if (loaded instanceof Promise) {
          throw new Error('Synchronous Bootstrap storage returned a Promise');
        }
        const latest = loaded.kind === 'FOUND' ? loaded.value : undefined;
        if (
          latest !== undefined &&
          latest.bootstrapRunId === command.bootstrapRunId &&
          (
            latest.status === 'AWAITING_START' ||
            latest.status === 'AWAITING_REVIEW' ||
            latest.status === 'AWAITING_ACTIVATION' ||
            latest.status === 'SUCCESS'
          )
        ) {
          return this.inspectBootstrap({
            processName: command.processName,
            bootstrapRunId: command.bootstrapRunId,
          });
        }
        if (
          latest !== undefined &&
          latest.bootstrapRunId !== command.bootstrapRunId
        ) {
          if (latest.status !== 'FAILED') {
            throw new SyncPersistenceCommandError(
              'INVALID_PHASE',
              `Sync Bootstrap run ${latest.bootstrapRunId} has phase ` +
                `${latest.status} and cannot be replaced`,
            );
          }
          const schedule = storage.schedule.load({
            processName: command.processName,
          });
          if (schedule instanceof Promise) {
            throw new Error(
              'Synchronous schedule storage returned a Promise',
            );
          }
          const admitted = storage.bootstrap.admitForStart({
            bootstrapRunId: command.bootstrapRunId,
            processName: command.processName,
            sourceSystemId: command.sourceSystemId,
            targetSystemId: command.targetSystemId,
            entityId: command.entityId,
            syncRunId: command.syncRunId,
            scheduleWasEnabled: schedule.kind === 'MISSING'
              ? null
              : schedule.value.bootstrapWasEnabled ?? schedule.value.enabled,
          });
          if (admitted instanceof Promise) {
            throw new Error(
              'Synchronous Bootstrap storage returned a Promise',
            );
          }
          return this.inspectBootstrap({
            processName: command.processName,
            bootstrapRunId: command.bootstrapRunId,
          });
        }
        const schedule = storage.schedule.load({
          processName: command.processName,
        });
        if (schedule instanceof Promise) {
          throw new Error('Synchronous schedule storage returned a Promise');
        }
        const begun = storage.bootstrap.beginPolling({
          bootstrapRunId: command.bootstrapRunId,
          processName: command.processName,
          sourceSystemId: command.sourceSystemId,
          targetSystemId: command.targetSystemId,
          entityId: command.entityId,
          syncRunId: command.syncRunId,
          scheduleWasEnabled: schedule.kind === 'MISSING'
            ? null
            : schedule.value.bootstrapWasEnabled ?? schedule.value.enabled,
        });
        if (begun instanceof Promise) {
          throw new Error('Synchronous Bootstrap storage returned a Promise');
        }
        const gated = storage.schedule.applyBootstrapGate({
          processName: command.processName,
          required: true,
        });
        if (gated instanceof Promise) {
          throw new Error('Synchronous schedule storage returned a Promise');
        }
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
      })();
    }
    if (command.kind === 'START_BOOTSTRAP') {
      return this.#persistence.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        const storage = getSelectedSyncStorageCapabilities(this.#persistence)
          .bootstrap;
        const latest = storage.loadLatestForUpdate({
          processName: command.processName,
        });
        if (latest instanceof Promise) {
          throw new Error('Synchronous Bootstrap storage returned a Promise');
        }
        return executeEngineSyncBootstrapStartTransition({
          command,
          inspection,
          latestBootstrapRunId: latest.kind === 'FOUND'
            ? latest.value.bootstrapRunId
            : undefined,
        }, {
          start: () => {
            const started = storage.start({
              bootstrapRunId: command.bootstrapRunId,
            });
            if (started instanceof Promise) {
              throw new Error(
                'Synchronous Bootstrap storage returned a Promise',
              );
            }
            if (started.kind === 'CONFLICT') {
              throw new SyncPersistenceCommandError(
                'INVALID_PHASE',
                `Sync Bootstrap run ${command.bootstrapRunId} could not start`,
              );
            }
          },
          result: () => this.inspectBootstrap({
            processName: command.processName,
            bootstrapRunId: command.bootstrapRunId,
          }),
        });
      })();
    }
    if (command.kind === 'COMPLETE_BOOTSTRAP') {
      return this.#persistence.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        assertEngineSyncBootstrapRevision(
          inspection,
          command.expectedRevision,
        );
        assertEngineSyncBootstrapPhase(
          inspection,
          ['BOOTSTRAPPING'],
          'complete',
        );
        assertEngineSyncBootstrapReport(
          command.report,
          command,
          inspection,
        );
        this.persistBootstrapReport(command.report);
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
      })();
    }
    if (command.kind === 'FAIL_BOOTSTRAP') {
      return this.#persistence.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        assertEngineSyncBootstrapRevision(
          inspection,
          command.expectedRevision,
        );
        assertEngineSyncBootstrapPhase(
          inspection,
          ['BOOTSTRAPPING'],
          'fail',
        );
        this.#failBootstrapIn(
          command.processName,
          command.bootstrapRunId,
          command.message,
          ['BOOTSTRAPPING'],
        );
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
      })();
    }
    if (
      command.kind === 'APPROVE_BOOTSTRAP_PAIRING' ||
      command.kind === 'REJECT_BOOTSTRAP_PAIRING'
    ) {
      return this.#persistence.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        const latest = this.getLatestBootstrapRun(command.processName);
        const storage = getSelectedSyncStorageCapabilities(this.#persistence)
          .bootstrap;
        const evidence = storage.loadProposalEvidence({
          bootstrapRunId: command.bootstrapRunId,
          requiredForActivationOnly: true,
        });
        if (evidence instanceof Promise) {
          throw new Error('Synchronous Bootstrap storage returned a Promise');
        }
        const proposals = evidence.outcomes.map((outcome) => ({
          ...outcome,
          candidateRecordIds: [...outcome.candidateRecordIds],
        }));
        const reviewRows = evidence.reviewCases.map((reviewCase) => ({
          ...reviewCase,
          candidateRecordIds: [...reviewCase.candidateRecordIds],
        }));
        executeEngineSyncBootstrapPairingReviewTransition({
          command,
          inspection,
          latestBootstrapRunId: latest?.id,
          proposals,
          reviewCases: reviewRows,
        }, {
          apply: (plan) => {
            const caseIds = new Map(reviewRows.map((reviewRow) => [
              bootstrapProposalRecordKey({
                systemId: reviewRow.identity.systemId,
                externalId: reviewRow.identity.externalId,
              }),
              reviewRow.reviewCaseId,
            ]));
            for (const effect of plan.reviewCases) {
              const caseId = caseIds.get(
                bootstrapProposalRecordKey(effect.identity),
              );
              if (caseId === undefined) {
                throw new SyncPersistenceCommandError(
                  'CORRUPT_STATE',
                  'Bootstrap review plan is missing its persisted review case',
                );
              }
              const persisted = storage.persistReviewDecision({
                reviewCaseId: caseId,
                state: effect.state,
                decision: effect.decision,
                reason: effect.reason,
                reviewer: effect.reviewer,
                reviewedAt: effect.reviewedAt,
                sourcePollingRunId: effect.sourcePollingRunId,
                targetPollingRunId: effect.targetPollingRunId,
                approvalValid: effect.approvalValid,
                proposal: effect.proposal,
              });
              if (persisted instanceof Promise) {
                throw new Error(
                  'Synchronous Bootstrap storage returned a Promise',
                );
              }
            }
            for (const effect of plan.outcomes) {
              const persisted = storage.persistOutcomeProposal({
                bootstrapRunId: command.bootstrapRunId,
                identity: effect.identity,
                proposal: effect.proposal,
              });
              if (persisted instanceof Promise) {
                throw new Error(
                  'Synchronous Bootstrap storage returned a Promise',
                );
              }
            }
            this.advanceBootstrapIfReady(command.bootstrapRunId);
          },
        });
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
      })();
    }
    if (command.kind === 'CLASSIFY_BOOTSTRAP_TARGET_ONLY') {
      return this.#persistence.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        const latest = this.getLatestBootstrapRun(command.processName);
        const storage = getSelectedSyncStorageCapabilities(this.#persistence)
          .bootstrap;
        const evidence = storage.loadProposalEvidence({
          bootstrapRunId: command.bootstrapRunId,
          requiredForActivationOnly: true,
        });
        if (evidence instanceof Promise) {
          throw new Error('Synchronous Bootstrap storage returned a Promise');
        }
        const proposals = evidence.outcomes.map((outcome) => ({
          ...outcome,
          candidateRecordIds: [...outcome.candidateRecordIds],
        }));
        const reviewRows = evidence.reviewCases.map((reviewCase) => ({
          ...reviewCase,
          candidateRecordIds: [...reviewCase.candidateRecordIds],
        }));
        executeEngineSyncBootstrapTargetClassificationTransition({
          command,
          inspection,
          latestBootstrapRunId: latest?.id,
          proposals,
          reviewCases: reviewRows,
        }, {
          apply: (plan) => {
            if (plan.reviewCase === undefined || plan.outcome === undefined) {
              return;
            }
            const reviewId = reviewRows.find((reviewRow) =>
              reviewRow.identity.systemId ===
                plan.reviewCase?.identity.systemId &&
              reviewRow.identity.externalId ===
                plan.reviewCase?.identity.externalId
            )?.reviewCaseId;
            if (reviewId === undefined) {
              throw new SyncPersistenceCommandError(
                'CORRUPT_STATE',
                'Bootstrap classification plan is missing its review case',
              );
            }
            const classified = storage.classifyTargetOnly({
              reviewCaseId: reviewId,
              state: plan.reviewCase.state,
              decision: plan.reviewCase.decision,
              reason: plan.reviewCase.reason,
              reviewer: plan.reviewCase.reviewer,
              reviewedAt: plan.reviewCase.reviewedAt,
              sourcePollingRunId: plan.reviewCase.sourcePollingRunId,
              targetPollingRunId: plan.reviewCase.targetPollingRunId,
              approvalValid: plan.reviewCase.approvalValid,
              proposal: plan.reviewCase.proposal,
            });
            if (classified instanceof Promise) {
              throw new Error(
                'Synchronous Bootstrap storage returned a Promise',
              );
            }
            const persisted = storage.persistOutcomeProposal({
              bootstrapRunId: command.bootstrapRunId,
              identity: plan.outcome.identity,
              proposal: plan.outcome.proposal,
            });
            if (persisted instanceof Promise) {
              throw new Error(
                'Synchronous Bootstrap storage returned a Promise',
              );
            }
            this.advanceBootstrapIfReady(command.bootstrapRunId);
          },
        });
        return this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
      })();
    }
    if (command.kind === 'ACCEPT_BOOTSTRAP_PROPOSALS') {
      return this.#persistence.transaction(() => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        const latest = this.getLatestBootstrapRun(command.processName);
        const storage = getSelectedSyncStorageCapabilities(this.#persistence)
          .bootstrap;
        const evidence = storage.loadProposalEvidence({
          bootstrapRunId: command.bootstrapRunId,
          requiredForActivationOnly: false,
        });
        if (evidence instanceof Promise) {
          throw new Error('Synchronous Bootstrap storage returned a Promise');
        }
        const proposals = evidence.outcomes.map((outcome) => ({
          ...outcome,
          candidateRecordIds: [...outcome.candidateRecordIds],
        }));
        const reviewCases = evidence.reviewCases.map((reviewCase) => ({
          ...reviewCase,
          candidateRecordIds: [...reviewCase.candidateRecordIds],
        }));
        return executeEngineSyncBootstrapProposalAcceptanceTransition({
          command,
          inspection,
          latestBootstrapRunId: latest?.id,
          proposals,
          reviewCases,
        }, {
          apply: ({ plan, reviewer, reason, acceptedAt }) => {
            const casesByRecord = new Map(
              reviewCases.map((reviewCase) => [
                bootstrapProposalRecordKey({
                  systemId: reviewCase.identity.systemId,
                  externalId: reviewCase.identity.externalId,
                }),
                reviewCase,
              ]),
            );
            for (const group of plan.acceptedGroups) {
              for (const effect of group.effects) {
                const existingCase = casesByRecord.get(
                  bootstrapProposalRecordKey(effect.record.identity),
                );
                if (effect.reviewCaseAction === 'CREATE') {
                  if (existingCase !== undefined) {
                    throw new SyncPersistenceCommandError(
                      'CORRUPT_STATE',
                      'Bootstrap proposal plan requested a duplicate ' +
                        'review case',
                    );
                  }
                  const persisted = storage.insertAcceptedReviewCase({
                    reviewCaseId: randomUUID(),
                    bootstrapRunId: command.bootstrapRunId,
                    identity: effect.record.identity,
                    reason: effect.record.reason,
                    candidateRecordIds: effect.record.candidateRecordIds,
                    evidence: effect.record.evidence,
                    proposal: effect.reviewCaseProposal,
                    outcome: effect.record.outcome,
                    requiredForActivation: effect.requiredForActivation,
                    decision: effect.decision,
                    decisionReason: reason,
                    reviewer,
                    decidedAt: acceptedAt,
                    sourcePollingRunId:
                      command.expectedSourcePollingRunId,
                    targetPollingRunId:
                      command.expectedTargetPollingRunId,
                  });
                  if (persisted instanceof Promise) {
                    throw new Error(
                      'Synchronous Bootstrap storage returned a Promise',
                    );
                  }
                } else {
                  if (existingCase === undefined) {
                    throw new SyncPersistenceCommandError(
                      'CORRUPT_STATE',
                      'Bootstrap proposal plan is missing its review case',
                    );
                  }
                  const persisted = storage.updateAcceptedReviewCase({
                    reviewCaseId: existingCase.reviewCaseId,
                    bootstrapRunId: command.bootstrapRunId,
                    identity: effect.record.identity,
                    reason: effect.record.reason,
                    candidateRecordIds: effect.record.candidateRecordIds,
                    evidence: effect.record.evidence,
                    proposal: effect.reviewCaseProposal,
                    outcome: effect.record.outcome,
                    requiredForActivation: effect.requiredForActivation,
                    decision: effect.decision,
                    decisionReason: reason,
                    reviewer,
                    decidedAt: acceptedAt,
                    sourcePollingRunId:
                      command.expectedSourcePollingRunId,
                    targetPollingRunId:
                      command.expectedTargetPollingRunId,
                  });
                  if (persisted instanceof Promise) {
                    throw new Error(
                      'Synchronous Bootstrap storage returned a Promise',
                    );
                  }
                }
                const persisted = storage.persistOutcomeProposal({
                  bootstrapRunId: command.bootstrapRunId,
                  identity: effect.record.identity,
                  proposal: effect.outcomeProposal,
                });
                if (persisted instanceof Promise) {
                  throw new Error(
                    'Synchronous Bootstrap storage returned a Promise',
                  );
                }
              }
            }
            this.advanceBootstrapIfReady(command.bootstrapRunId);
            return {
              ...this.inspectBootstrap({
                processName: command.processName,
                bootstrapRunId: command.bootstrapRunId,
              }),
              reviewer,
              reason,
              acceptedAt,
              acceptedProposalGroupCount: plan.acceptedGroups.length,
              acceptedCounts: plan.acceptedCounts,
              userDecidedSkipCount: plan.userDecidedSkipCount,
              ambiguousSkipCount: plan.ambiguousSkipCount,
            };
          }
        });
      })();
    }
    if (command.kind === 'ACTIVATE_BOOTSTRAP') {
      return (async () => {
        const inspection = this.inspectBootstrap({
          processName: command.processName,
          bootstrapRunId: command.bootstrapRunId,
        });
        return executeEngineSyncBootstrapActivationTransition({
          command,
          inspection,
          contribution: this.contributions.bootstrapActivation,
        }, {
          activationReviewCases: () => {
            const reviewCases = getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).bootstrap.loadActivationReviewState({
              bootstrapRunId: command.bootstrapRunId,
            });
            if (reviewCases instanceof Promise) {
              throw new Error(
                'Synchronous Bootstrap storage returned a Promise',
              );
            }
            return reviewCases;
          },
          latestBootstrapRunId: () =>
            this.getLatestBootstrapRun(command.processName)?.id,
          pollingCompletedAt: () => [
            command.expectedSourcePollingRunId,
            command.expectedTargetPollingRunId,
          ].map((pollingRunId) => {
            const loaded = getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).pollingReconciliation.load({ pollingRunId });
            if (loaded instanceof Promise) {
              throw new Error(
                'Synchronous Polling storage returned a Promise',
              );
            }
            return loaded.kind === 'MISSING' ||
                loaded.value.status !== 'SUCCESS' ||
                loaded.value.completedAt === null
              ? null
              : new Date(loaded.value.completedAt);
          }),
          activationPlan: () => {
            const evidence = getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).bootstrap.loadActivationEvidence({
              bootstrapRunId: command.bootstrapRunId,
            });
            if (evidence instanceof Promise) {
              throw new Error(
                'Synchronous Bootstrap storage returned a Promise',
              );
            }
            if (evidence.kind === 'MISSING') {
              throw new SyncPersistenceCommandError(
                'CORRUPT_STATE',
                `Sync Bootstrap run ${command.bootstrapRunId} ` +
                  'lacks activation evidence',
              );
            }
            return planEngineSyncBootstrapActivationEvidence(evidence.value);
          },
          applyMapping: (mapping) => {
            const applied = getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).identityDesiredState.replaceMapping(mapping);
            if (applied instanceof Promise) {
              throw new Error(
                'Synchronous identity storage returned a Promise',
              );
            }
          },
          applyDesiredProjection: (desired) => {
            const applied = getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).identityDesiredState.upsertDesiredProjection({
              entityId: desired.entityId,
              desired: desired.desired,
            });
            if (applied instanceof Promise) {
              throw new Error(
                'Synchronous desired-state storage returned a Promise',
              );
            }
          },
          recordActivation: async (record) => {
            const storage = getSelectedSyncStorageCapabilities(
              this.#persistence,
            );
            const materialized = materializeSyncBootstrapActivationTar(
              storage.syncTarMaterialization,
              record,
            );
            if (materialized instanceof Promise) {
              await materialized;
            }
          },
          completeLifecycle: (completion) => {
            const completed = getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).bootstrap.completeActivation({
              ...completion,
              activatedAt: completion.activatedAt.toISOString(),
            });
            if (completed instanceof Promise) {
              throw new Error(
                'Synchronous Bootstrap storage returned a Promise',
              );
            }
            if (completed.kind === 'NO_CHANGE') {
              throw new Error('Sync Bootstrap run is not awaiting activation');
            }
          },
          restoreSchedule: () => {
            this.#restoreBootstrapSchedule(
              command.processName,
              inspection.schedule.wasEnabledBeforeBootstrap ?? null,
            );
          },
          result: () => this.inspectBootstrap({
            processName: command.processName,
            bootstrapRunId: command.bootstrapRunId,
          }),
        });
      })();
    }
    if (command.kind === 'REFRESH_BOOTSTRAP') {
      return this.#refreshBootstrapCommand(command);
    }
    if (
      command.kind === 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION' ||
      command.kind === 'APPLY_SYNC_PROCESS_CONTRIBUTION' ||
      command.kind === 'APPLY_SYNC_FINALIZATION_CONTRIBUTION'
    ) {
      const contribution = this.domainContributions.get(
        `${command.kind}:${command.contribution}`,
      );
      if (contribution === undefined) {
        throw new SyncPersistenceCommandError(
          'MISSING_CONTRIBUTION',
          `No ${command.kind} contribution is registered as ` +
            command.contribution,
        );
      }
      if (!isSyncPersistenceContributionRegistration(contribution)) {
        throw new SyncPersistenceCommandError(
            'MISSING_CONTRIBUTION',
            'Sync contribution was not created by the contribution factory',
        );
      }
      if (
        contribution.kind !== command.kind ||
        contribution.name !== command.contribution
      ) {
        throw new SyncPersistenceCommandError(
          'MISSING_CONTRIBUTION',
          `Contribution ${contribution.name} cannot apply command ` +
            command.kind,
        );
      }
      return (async () => {
        let outcome;
        try {
          const execution = contribution.apply(command.input);
          if (
            typeof (execution as Partial<Generator>).next === 'function'
          ) {
            const iterator = execution as
              | Generator<
              SyncPersistenceContributionEffect,
              | SyncPersistenceContributionOutcome
              | Promise<SyncPersistenceContributionOutcome>,
              SyncPersistenceOccurrenceResult
              | SyncPersistenceDesireObservationResult
              | SyncPersistenceAbsentProjectionsResult
            >
              | AsyncGenerator<
              SyncPersistenceContributionEffect,
              SyncPersistenceContributionOutcome,
              SyncPersistenceOccurrenceResult
              | SyncPersistenceDesireObservationResult
              | SyncPersistenceAbsentProjectionsResult
            >;
            let step = await iterator.next();
            while (!step.done) {
              if (!isSyncPersistenceContributionEffect(step.value)) {
                throw new SyncPersistenceCommandError(
                  'CONTRIBUTION_FAILED',
                  `Sync contribution ${command.contribution} returned an ` +
                    'inapplicable effect',
                );
              }
              step = await iterator.next(this.#execute(
                commandForSyncPersistenceContributionEffect(step.value),
              ) as
                | SyncPersistenceOccurrenceResult
                | SyncPersistenceDesireObservationResult
                | SyncPersistenceAbsentProjectionsResult);
            }
            outcome = await step.value;
          } else {
            outcome = await execution;
          }
        } catch (error) {
          const message = syncStorageFailureMessage(error);
          throw new SyncPersistenceCommandError(
            'CONTRIBUTION_FAILED',
            message,
            { cause: error },
          );
        }
        if (
          typeof outcome.state !== 'string' ||
          outcome.state.trim().length === 0 ||
          typeof outcome.invariant !== 'object' ||
          outcome.invariant === null ||
          Array.isArray(outcome.invariant)
        ) {
          throw new SyncPersistenceCommandError(
            'CONTRIBUTION_FAILED',
            `Sync contribution ${command.contribution} returned an invalid ` +
              'durable outcome',
          );
        }
        if (outcome.effects?.recordSyncProcess !== undefined) {
          if (command.kind !== 'APPLY_SYNC_PROCESS_CONTRIBUTION') {
            throw new SyncPersistenceCommandError(
              'CONTRIBUTION_FAILED',
              `Sync contribution ${command.contribution} returned an ` +
                'inapplicable process effect',
            );
          }
          this.#execute({
            kind: 'RECORD_SYNC_PROCESS',
            ...outcome.effects.recordSyncProcess,
          });
          const evidence =
            this.getSyncProcessContributionEvidence(
              outcome.effects.recordSyncProcess.transactionId,
            );
          const processPayloadValue =
            outcome.effects.recordSyncProcess.payload;
          if (
            typeof processPayloadValue !== 'object' ||
            processPayloadValue === null ||
            Array.isArray(processPayloadValue)
          ) {
            throw new SyncPersistenceCommandError(
              'CONTRIBUTION_FAILED',
              `Sync contribution ${command.contribution} returned an ` +
                'invalid process effect payload',
            );
          }
          const processPayload =
            processPayloadValue as {
              syncRunId?: unknown;
              recordCount?: unknown;
              reviewCount?: unknown;
              processName?: unknown;
            };
          assertEngineSyncProcessContributionEvidence({
            outcome,
            effect: outcome.effects.recordSyncProcess,
            evidence,
            payload: processPayload,
          });
        }

        if (outcome.effects?.completeReconciliation !== undefined) {
          if (command.kind !== 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION') {
            throw new SyncPersistenceCommandError(
              'CONTRIBUTION_FAILED',
              `Sync contribution ${command.contribution} returned an ` +
                'inapplicable reconciliation effect',
            );
          }
          const effect = outcome.effects.completeReconciliation;
          this.#execute({
            kind: 'COMPLETE_RECONCILIATION',
            ...effect,
          });
          const evidence = this.getReconciliationContributionEvidence(
            effect.reconciliationRunId,
          );
          assertEngineReconciliationContributionEvidence({
            outcome,
            effect,
            evidence,
          });
        }
        return {
          ...this.genericResult(
            command.kind,
            'SYNC_CONTRIBUTION',
            command.occurrenceId,
            outcome.state,
            outcome.invariant,
          ),
          invariant: outcome.invariant,
        } satisfies SyncPersistenceContributionCommandResult;
      })();
    }
    if (command.kind === 'BEGIN_RECONCILIATION') {
      const storage = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).pollingReconciliation;
      const prerequisite = storage.loadPrerequisite({
        ...(command.pollingRunId === undefined
          ? {}
          : { pollingRunId: command.pollingRunId }),
        ...(command.syncRunId === undefined
          ? {}
          : { syncRunId: command.syncRunId }),
        systemId: command.sourceSystemId,
        entityId: command.entityId,
      });
      if (prerequisite instanceof Promise) {
        throw new Error(
          'Synchronous Reconciliation storage returned a Promise',
        );
      }
      const polling = prerequisite.kind === 'FOUND'
        ? prerequisite.value.polling
        : undefined;
      let pollingComplete = polling?.status === 'SUCCESS';
      if (pollingComplete && prerequisite.kind === 'FOUND') {
        try {
          assertEnginePersistedPollingEvidence({
            pollingRunId: polling!.pollingRunId,
            systemId: command.sourceSystemId,
            entityId: command.entityId,
            syncRunId: polling!.syncRunId ?? '',
            recordCount: polling!.recordCount,
            persisted: prerequisite.value.evidence,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const failed = storage.fail({
            pollingRunId: polling!.pollingRunId,
            errorMessage: message,
          });
          if (failed instanceof Promise) {
            throw new Error(
              'Synchronous Polling storage returned a Promise',
              { cause: error },
            );
          }
          pollingComplete = false;
        }
      }
      if (!pollingComplete) {
        const message = 'Reconciliation requires a complete source snapshot';
        this.#persistence.transaction(() => {
          const failed = storage.failReconciliation({
            reconciliationRunId: command.reconciliationRunId,
            sourceSystemId: command.sourceSystemId,
            targetSystemId: command.targetSystemId,
            entityId: command.entityId,
            message,
          });
          if (failed instanceof Promise) {
            throw new Error(
              'Synchronous Reconciliation storage returned a Promise',
            );
          }
        })();
        throw new SyncPersistenceCommandError(
          'INVALID_PHASE',
          `${message} for run ${command.reconciliationRunId}`,
        );
      }
      const begun = storage.beginReconciliation({
        reconciliationRunId: command.reconciliationRunId,
        sourceSystemId: command.sourceSystemId,
        targetSystemId: command.targetSystemId,
        entityId: command.entityId,
      });
      if (begun instanceof Promise) {
        throw new Error(
          'Synchronous Reconciliation storage returned a Promise',
        );
      }
      return this.reconciliationResult(
        command.kind,
        command.reconciliationRunId,
      );
    }
    if (command.kind === 'COMPLETE_RECONCILIATION') {
      const completed = getSelectedSyncStorageCapabilities(this.#persistence)
        .pollingReconciliation.completeReconciliation({
          reconciliationRunId: command.reconciliationRunId,
          result: command.result,
        });
      if (completed instanceof Promise) {
        throw new Error(
          'Synchronous Reconciliation storage returned a Promise',
        );
      }
      return this.reconciliationResult(
        command.kind,
        command.reconciliationRunId,
      );
    }
    if (command.kind === 'FAIL_RECONCILIATION') {
      const failed = getSelectedSyncStorageCapabilities(this.#persistence)
        .pollingReconciliation.failReconciliation({
          reconciliationRunId: command.reconciliationRunId,
          message: command.message,
        });
      if (failed instanceof Promise) {
        throw new Error(
          'Synchronous Reconciliation storage returned a Promise',
        );
      }
      return this.reconciliationResult(
        command.kind,
        command.reconciliationRunId,
      );
    }
    if (command.kind === 'SET_SYNC_PROCESS_PHASE') {
      const storage =
        getSelectedSyncStorageCapabilities(this.#persistence).syncOccurrence;
      const loaded = storage.load({ syncRunId: command.syncRunId });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      const activeRun = loaded.kind === 'FOUND' ? loaded.value : undefined;
      assertEngineSyncRunLease({
        syncRunId: command.syncRunId,
        phase: activeRun?.phase,
        leaseOwner: activeRun?.leaseOwner,
        leaseExpiresAt: activeRun?.leaseExpiresAt,
        completedAt: activeRun?.completedAt,
        expectedLeaseOwner: command.leaseOwner,
        ...(command.leaseFenceAt === undefined
          ? {}
          : { leaseFenceAt: command.leaseFenceAt }),
      });
      const completedPolling = command.phase === 'RECONCILING' &&
        command.pollingRunId !== undefined
        ? getSelectedSyncStorageCapabilities(
            this.#persistence,
          ).pollingReconciliation.isCompleteForPhase({
            pollingRunId: command.pollingRunId,
            syncRunId: command.syncRunId,
          })
        : false;
      if (completedPolling instanceof Promise) {
        throw new Error('Synchronous Polling storage returned a Promise');
      }
      const completedReconciliation =
        command.phase === 'ACTIONS_READY' &&
        command.pollingRunId !== undefined &&
        command.reconciliationRunId !== undefined
          ? getSelectedSyncStorageCapabilities(
              this.#persistence,
            ).pollingReconciliation.isReconciliationCompleteForPhase({
              pollingRunId: command.pollingRunId,
              syncRunId: command.syncRunId,
              reconciliationRunId: command.reconciliationRunId,
            })
          : false;
      if (completedReconciliation instanceof Promise) {
        throw new Error(
          'Synchronous Reconciliation storage returned a Promise',
        );
      }
      assertEngineSyncOccurrenceTransition({
        syncRunId: command.syncRunId,
        currentPhase: activeRun.phase,
        requestedPhase: command.phase,
        pollingComplete: completedPolling,
        reconciliationComplete: completedReconciliation,
      });
      const claimed = storage.claimPhase({
        syncRunId: command.syncRunId,
        leaseOwner: command.leaseOwner,
        leaseFenceAt: command.leaseFenceAt ?? null,
        phase: command.phase,
      });
      if (claimed instanceof Promise) {
        throw new Error('Synchronous occurrence storage returned a Promise');
      }
      if (claimed.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          command.leaseFenceAt === undefined ? 'INVALID_PHASE' : 'LEASE_LOST',
          `Sync Run ${command.syncRunId} lease is no longer active`,
        );
      }
      return this.syncRunResult(command.kind, command.syncRunId);
    }
    if (command.kind === 'COMPLETE_SYNC_CLAIM') {
      return this.completeSyncClaim(command);
    }
    if (command.kind === 'RECORD_SYNC_PROCESS') {
      const tar = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).syncTarMaterialization;
      const stored = command.createTrigger
        ? tar.materializeTrigger({
            transactionId: command.transactionId,
            sourceSystem: command.sourceSystem,
            eventType: command.eventType,
            sourceId: command.sourceId,
            rawPayload: command.payload,
            status: 'pending',
          })
        : tar.updateTriggerPayload({
            transactionId: command.transactionId,
            rawPayload: command.payload,
          });
      if (stored instanceof Promise) {
        throw new Error(
          'Synchronous SQLite TAR materialization returned a Promise',
        );
      }
      if (stored.kind === 'CONFLICT') {
        throw new Error(`Sync Process Trigger ${command.transactionId} is not pending`);
      }
      return this.genericResult(
        command.kind,
        'SYNC_PROCESS',
        command.transactionId,
        command.createTrigger ? 'RECORDED' : 'UPDATED',
      );
    }
    if (command.kind === 'COMPLETE_SYNC_PROCESS') {
      this.completeSyncProcess(command.transactionId);
      return this.genericResult(
        command.kind,
        'SYNC_PROCESS',
        command.transactionId,
        'COMPLETED',
      );
    }
    if (command.kind === 'UPSERT_DESIRED_PROJECTION') {
      const upserted = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.upsertDesiredProjection({
        entityId: command.entityId,
        desired: command.desired,
      });
      if (upserted instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Desired Projection storage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'DESIRED_PROJECTION',
        `${command.entityId}:${command.desired.internalId}:` +
          command.desired.targetSystemId,
        upserted.kind === 'APPLIED' ? 'UPDATED' : 'UNCHANGED',
      );
    }
    if (command.kind === 'MARK_DESIRED_PROJECTIONS_ABSENT') {
      const stored = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.markDesiredProjectionsAbsent(command);
      if (stored instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Desired Absence storage returned a Promise',
        );
      }
      const authoritativeAbsences = [...stored];
      return {
        ...this.genericResult(
          command.kind,
          'DESIRED_PROJECTION',
          `${command.entityId}:${command.pollingRunId}`,
          'ABSENCES_RECORDED',
          authoritativeAbsences,
        ),
        kind: command.kind,
        absences: authoritativeAbsences,
      };
    }
    if (command.kind === 'FINALIZE_DESIRED_ABSENCE') {
      const finalized = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.finalizeDesiredAbsence(command);
      if (finalized instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Desired Absence storage returned a Promise',
        );
      }
      if (finalized.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Entity ${command.internalId} is not in a delivered-absence state`,
        );
      }
      const { hasActiveMappings } = finalized.value;
      return {
        ...this.genericResult(
          command.kind,
          'DESIRED_PROJECTION',
          `${command.entityId}:${command.internalId}:` +
            command.targetSystemId,
          'ABSENCE_FINALIZED',
          { hasActiveMappings },
        ),
        kind: command.kind,
        hasActiveMappings,
      };
    }
    if (command.kind === 'RECORD_DESIRE_OBSERVATION') {
      const result = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.recordDesireObservation(command.observation);
      if (result instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Desire Observation storage returned a Promise',
        );
      }
      return {
        ...this.genericResult(
          command.kind,
          'DESIRE_OBSERVATION',
          `${command.observation.entityId}:` +
            `${command.observation.internalId ?? ''}:` +
            `${command.observation.targetSystemId}`,
          result.accepted
            ? `GENERATION_${result.generation}`
            : `REJECTED_${result.generation}`,
          result,
        ),
        kind: command.kind,
        desireObservation: result,
      };
    }
    if (command.kind === 'LINK_ACTION_TO_DESIRE') {
      const linked = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).syncTarMaterialization.linkActionToDesire(command.identity);
      if (linked instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Action linkage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'ACTION_DESIRE',
        `${command.identity.transactionId}:${command.identity.actionIndex}`,
        `GENERATION_${command.identity.generation}`,
      );
    }
    if (command.kind === 'LINK_ACTION_TO_CURRENT_DESIRE') {
      const linked = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).syncTarMaterialization.linkActionToCurrentDesire(command);
      if (linked instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Action linkage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'ACTION_DESIRE',
        `${command.transactionId}:${command.actionIndex}`,
        'CURRENT_GENERATION',
      );
    }
    if (command.kind === 'UPSERT_RECONCILIATION_MAPPING') {
      const upserted = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.upsertReconciliationMapping(command);
      if (upserted instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Mapping storage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'RECONCILIATION_MAPPING',
        `${command.entityId}:${command.mapping.log.id}`,
        command.mapping.state,
      );
    }
    if (command.kind === 'REPLACE_RECONCILIATION_MAPPING') {
      const replaced = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.replaceMapping({
        entityId: command.entityId,
        internalId: command.internalId,
        systemId: command.log.system_id,
        externalId: command.log.external_id,
      });
      if (replaced instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Mapping storage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'RECONCILIATION_MAPPING',
        `${command.entityId}:${command.log.id}`,
        'MAPPED',
      );
    }
    if (
      command.kind === 'ARCHIVE_SUPERSEDED_RECONCILIATION_MAPPINGS'
    ) {
      const archived = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.archiveSupersededMappings(command);
      if (archived instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Mapping storage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'RECONCILIATION_MAPPING',
        `${command.entityId}:${command.logs.length}`,
        'ARCHIVED',
      );
    }
    if (command.kind === 'MARK_SYNC_LOGS_STATE') {
      const marked = getSelectedSyncStorageCapabilities(this.#persistence)
        .pollingReconciliation.markLogsState({
          logs: command.logs,
          state: command.state,
        });
      if (marked instanceof Promise) {
        throw new Error('Synchronous Reconciliation storage returned a Promise');
      }
      return this.genericResult(
        command.kind,
        'SYNC_LOG',
        command.logs.map(({ id }) => id).join(','),
        command.state,
      );
    }
    if (command.kind === 'REPLACE_MAPPING') {
      const replaced = getSelectedSyncStorageCapabilities(
        this.#persistence,
      ).identityDesiredState.replaceMapping(command);
      if (replaced instanceof Promise) {
        throw new Error(
          'Synchronous SQLite Mapping storage returned a Promise',
        );
      }
      return this.genericResult(
        command.kind,
        'MAPPING',
        `${command.entityId}:${command.systemId}:${command.externalId}`,
        'MAPPED',
      );
    }
    throw new Error(`Unsupported Sync persistence command ${command.kind}`);
  }

  private persistBootstrapReport(report: SyncBootstrapReport): void {
    const storage = this.syncStorage().bootstrap;
    const evidenceStorage = storage.loadRefreshEvidence({
      bootstrapRunId: report.bootstrapRunId,
      sourcePollingRunId: report.sourcePollingRunId,
      targetPollingRunId: report.targetPollingRunId,
    });
    if (evidenceStorage instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    const snapshotLogs = evidenceStorage.logs;
    const logsByRecord = new Map(
      snapshotLogs.map((log) => [
        `${log.systemId}:${log.externalId}`,
        log,
      ]),
    );
    const outcomes: PersistSyncBootstrapRefreshOutcomeEffect[] = [];
    const reviewCases: PersistSyncBootstrapRefreshReviewCaseEffect[] = [];
    for (const record of report.records) {
      const evidence = buildBootstrapEvidence(record, logsByRecord);
      const proposal = buildBootstrapProposal(
        record,
        evidence,
        snapshotLogs,
        report.sourceSystemId,
        report.targetSystemId,
      );
      const priorReview = evidenceStorage.priorReviews.find((review) =>
        review.identity.systemId === record.systemId &&
          review.identity.externalId === record.externalId
      );
      const retained = planEngineSyncBootstrapReviewHandoff({
        previous: priorReview,
        evidence,
        proposal,
        outcome: record.outcome,
        sourcePollingRunId: report.sourcePollingRunId,
        targetPollingRunId: report.targetPollingRunId,
      });
      outcomes.push({
        bootstrapRunId: report.bootstrapRunId,
        identity: {
          systemId: record.systemId,
          externalId: record.externalId,
        },
        outcome: record.outcome,
        reason: record.reason,
        candidateRecordIds: record.candidateIds,
        evidence,
        proposal: retained.outcomeProposal,
      });
      if (retained.reviewCase !== undefined) {
        reviewCases.push({
          reviewCaseId: randomUUID(),
          bootstrapRunId: report.bootstrapRunId,
          identity: {
            systemId: record.systemId,
            externalId: record.externalId,
          },
          reason: record.reason,
          candidateRecordIds: record.candidateIds,
          evidence,
          proposal: retained.reviewCase.proposal,
          outcome: record.outcome,
          requiredForActivation: retained.reviewCase.requiredForActivation,
          state: retained.reviewCase.state,
          decision: retained.reviewCase.decision,
          decisionReason: retained.reviewCase.decisionReason,
          reviewer: retained.reviewCase.reviewer,
          decidedAt: retained.reviewCase.decidedAt,
          sourcePollingRunId: retained.reviewCase.sourcePollingRunId,
          targetPollingRunId: retained.reviewCase.targetPollingRunId,
          approvalValid: retained.reviewCase.approvalValid,
        });
      }
    }
    const persisted = storage.persistRefresh({
      bootstrapRunId: report.bootstrapRunId,
      sourcePollingRunId: report.sourcePollingRunId,
      targetPollingRunId: report.targetPollingRunId,
      status: resolveEngineSyncBootstrapReviewPhase({
        sourcePollingRunId: report.sourcePollingRunId,
        targetPollingRunId: report.targetPollingRunId,
        reviewCases: reviewCases.filter(
          ({ requiredForActivation }) => requiredForActivation,
        ).map((reviewCase) => ({
          outcome: reviewCase.outcome,
          state: reviewCase.state,
          snapshotStatus: 'CURRENT',
          approvalValid: reviewCase.approvalValid,
          sourcePollingRunId: reviewCase.sourcePollingRunId,
          targetPollingRunId: reviewCase.targetPollingRunId,
        })),
      }),
      report: { ...report },
      outcomes,
      reviewCases,
    });
    if (persisted instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
  }

  private advanceBootstrapIfReady(bootstrapRunId: string): void {
    const storage = this.syncStorage().bootstrap;
    const snapshots = storage.loadSnapshots({ bootstrapRunId });
    if (snapshots instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    if (snapshots.kind === 'MISSING') return;
    const reviewCases = storage.loadActivationReviewState({ bootstrapRunId });
    if (reviewCases instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    const advanced = storage.setPhase({
      bootstrapRunId,
      phase: resolveEngineSyncBootstrapReviewPhase({
        ...snapshots.value,
        reviewCases,
      }),
    });
    if (advanced instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
  }

  private completeSyncProcess(transactionId: string): void {
    const storage = this.syncStorage();
    const loaded = storage.syncOccurrence.loadFinalization({
      triggerId: transactionId,
    });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    if (
      loaded.kind === 'MISSING' ||
      loaded.value.completedAt !== null
    ) return;
    const finalized = storage.syncOccurrence.finalize({
      syncRunId: loaded.value.syncRunId,
      phase: planEngineSyncOccurrenceFinalization({
        hasPendingManualReview: loaded.value.hasPendingManualReview,
        hasIncompleteAction: loaded.value.hasIncompleteAction,
      }),
    });
    if (finalized instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    if (finalized.kind === 'CONFLICT') {
      throw new Error(
        `Sync Run ${loaded.value.syncRunId} is no longer actively leased`,
      );
    }
    const released = storage.schedule.completeOccurrence({
      processName: loaded.value.processName,
      syncRunId: loaded.value.syncRunId,
    });
    if (released instanceof Promise) {
      throw new Error('Synchronous schedule storage returned a Promise');
    }
    if (released.kind === 'CONFLICT') {
      throw new Error(
        `Schedule did not release active Sync Run ${loaded.value.syncRunId}`,
      );
    }
  }

  async #refreshBootstrapCommand(
    command: RefreshSyncBootstrapCommand,
  ): Promise<SyncPersistenceBootstrapInspection> {
    const before = this.inspectBootstrap({
      processName: command.processName,
      bootstrapRunId: command.bootstrapRunId,
    });
    const latest = this.getLatestBootstrapRun(command.processName);
    return executeEngineSyncBootstrapRefreshTransition({
      command,
      inspection: before,
      latestBootstrapRunId: latest?.id,
      contribution: this.contributions.bootstrapRefresh,
    }, {
      handoff: (report, complete) =>
        this.#persistence.transaction(() =>
          complete({
            inspection: () => this.inspectBootstrap({
              processName: command.processName,
              bootstrapRunId: command.bootstrapRunId,
            }),
            latestBootstrapRunId: () =>
              this.getLatestBootstrapRun(command.processName)?.id,
            complete: (refreshed) => {
              this.persistBootstrapReport(refreshed);
            },
            result: (refreshed) => bootstrapRefreshInspection(
              this.inspectBootstrap({
                processName: command.processName,
                bootstrapRunId: command.bootstrapRunId,
              }),
              command,
              refreshed,
            ),
          })
        )(),
    });
  }

  private pollingResult(
    kind: InternalSyncPersistenceLifecycleCommand['kind'],
    pollingRunId: string,
  ): SyncPersistencePollingResult {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.load({ pollingRunId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Polling storage returned a Promise');
    }
    if (loaded.kind === 'MISSING') {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Polling run ${pollingRunId} was not found after command ${kind}`,
      );
    }
    return {
      kind,
      occurrenceType: 'POLLING_RUN',
      occurrenceId: loaded.value.pollingRunId,
      state: loaded.value.status,
      recordCount: loaded.value.recordCount,
      revision: createHash('sha256')
        .update(JSON.stringify(loaded.value))
        .digest('hex'),
    };
  }

  private reconciliationResult(
    kind: InternalSyncPersistenceLifecycleCommand['kind'],
    reconciliationRunId: string,
  ): SyncPersistenceOccurrenceResult {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .pollingReconciliation.loadReconciliation({ reconciliationRunId });
    if (loaded instanceof Promise) {
      throw new Error(
        'Synchronous Reconciliation storage returned a Promise',
      );
    }
    if (loaded.kind === 'MISSING') {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Reconciliation run ${reconciliationRunId} was not found after ` +
          `command ${kind}`,
      );
    }
    return {
      kind,
      occurrenceType: 'RECONCILIATION_RUN',
      occurrenceId: loaded.value.reconciliationRunId,
      state: loaded.value.status,
      revision: createHash('sha256')
        .update(JSON.stringify(loaded.value))
        .digest('hex'),
    };
  }

  private syncRunResult(
    kind: SyncPersistenceOccurrenceResult['kind'],
    syncRunId: string,
  ): SyncPersistenceOccurrenceResult {
    const loaded = getSelectedSyncStorageCapabilities(this.#persistence)
      .syncOccurrence.load({ syncRunId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    if (loaded.kind === 'MISSING') {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Run ${syncRunId} was not found after command ${kind}`,
      );
    }
    return {
      kind,
      occurrenceType: 'SYNC_RUN',
      occurrenceId: syncRunId,
      state: loaded.value.phase,
      revision: createHash('sha256')
        .update(JSON.stringify(loaded.value))
        .digest('hex'),
    };
  }

  private genericResult(
    kind: InternalSyncPersistenceLifecycleCommand['kind'],
    occurrenceType: SyncPersistenceOccurrenceResult['occurrenceType'],
    occurrenceId: string,
    state: string,
    durableState: unknown = {},
  ): SyncPersistenceOccurrenceResult {
    return {
      kind,
      occurrenceType,
      occurrenceId,
      state,
      revision: createHash('sha256')
        .update(JSON.stringify({
          kind,
          occurrenceType,
          occurrenceId,
          state,
          durableState,
        }))
        .digest('hex'),
    };
  }
}


function runSyncPersistenceOperation<Result>(
  operation:
    import('../contracts/sync-persistence.js').SyncPersistenceOperation,
  execute: SqliteOperation<Result>,
): Result {
  try {
    return execute();
  } catch (error) {
    if (
      error instanceof SyncPersistenceCommandError ||
      error instanceof SyncPersistenceOperationError
    ) {
      throw error;
    }
    throw new SyncPersistenceOperationError(operation, { cause: error });
  }
}

function sqliteSyncRunInspection(
  row: import('./sync-storage-capabilities.js').SyncOccurrenceStorageSnapshot,
): SyncRunInspection {
  return {
    id: row.syncRunId,
    processName: row.processName,
    scheduledOccurrenceAt: row.scheduledOccurrenceAt,
    triggerId: row.triggerId,
    phase: row.phase as SyncRunInspection['phase'],
    attempts: row.attempts,
    leaseOwner: row.leaseOwner,
    leaseExpiresAt: row.leaseExpiresAt,
    completedAt: row.completedAt,
    errorMessage: row.errorMessage,
  };
}

function sqliteSyncRunClaim(
  row: import('./sync-storage-capabilities.js').SyncOccurrenceStorageSnapshot,
): SyncRunClaim {
  if (row.leaseOwner === null || row.leaseExpiresAt === null) {
    throw new SyncPersistenceCommandError(
      'CORRUPT_STATE',
      `Sync Run ${row.syncRunId} was claimed without a lease`,
    );
  }
  return {
    id: row.syncRunId,
    processName: row.processName,
    scheduledOccurrenceAt: row.scheduledOccurrenceAt,
    triggerId: row.triggerId,
    phase: row.phase as SyncRunClaim['phase'],
    attempts: row.attempts,
    leaseOwner: row.leaseOwner,
    leaseExpiresAt: row.leaseExpiresAt,
  };
}

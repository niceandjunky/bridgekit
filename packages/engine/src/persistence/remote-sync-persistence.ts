// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  EntityPersistenceRegistry,
  emptyAsyncEntityPersistenceContribution,
  type AsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import {
  type DesireObservation,
} from '../contracts/desire-generation.js';
import {
  isSyncPersistenceContributionRegistration,
  SyncPersistenceCommandError,
  SyncPersistenceOperationError,
  type AcquirePollingInput,
  type BeginSyncBootstrapCommand,
  type CompleteSyncBootstrapCommand,
  type CompleteSyncRunInput,
  type CompleteSyncTriggerProcessingInput,
  type ClaimSyncScheduleInput,
  type DisableSyncScheduleInput,
  type EnableSyncScheduleInput,
  type FailSyncRunInput,
  type FailSyncBootstrapCommand,
  type ImmediateSyncBootstrapCommand,
  type InspectSyncBootstrapInput,
  type InspectSyncScheduleInput,
  type LockSyncRunInput,
  type ManualSyncRunRequest,
  type PersistedSyncBootstrapRun,
  type PersistedSyncBootstrapSnapshots,
  type PersistedSyncLog,
  type ReconciliationContributionEvidence,
  type ReconciliationDesiredProjection,
  type ReconciliationMappingUpdate,
  type ReconciliationState,
  type RegisterSyncScheduleInput,
  type RenewSyncRunLeaseInput,
  type RetrySyncRunInput,
  type RefreshSyncBootstrapCommand,
  type ResolvedSyncBootstrapOperatorCommand,
  type RequestManualSyncRunInput,
  type SyncBootstrapInspectionReviewCase,
  type SyncBootstrapOutcome,
  type SyncBootstrapReport,
  type SyncBootstrapProposalAcceptanceResult,
  type SyncBootstrapOperatorPersistenceResult,
  type SyncPersistenceAbsentProjectionsResult,
  type SyncPersistenceBootstrapInspection,
  type SyncPersistenceBootstrapRefreshInspection,
  type SyncPersistenceContributionCommandResult,
  type SyncPersistenceContributionEffect,
  type SyncPersistenceContributionKind,
  type SyncPersistenceContributionOutcome,
  type SyncPersistenceContributionRegistration,
  type SyncPersistenceContributions,
  type SyncPersistenceDesireObservationResult,
  type SyncPersistenceFinalizedAbsenceResult,
  type SyncPersistenceModule,
  type SyncPersistenceOccurrenceResult,
  type SyncPersistencePollingResult,
  type SyncProcessContributionEvidence,
  type SyncScheduleInspection,
  type SyncRunInspection,
  type UpdateSyncScheduleRecurrenceInput,
  updateSyncScheduleRecurrenceInputSchema,
} from '../contracts/sync-persistence.js';
import {
  claimSyncSchedule,
  nextOccurrence,
  type SyncScheduleClaimAdapter,
} from '../domain/sync-transitions.js';
import {
  bootstrapProposalRecordKey,
} from '../domain/sync-transitions.js';
import {
  assertEngineReconciliationContributionEvidence,
  assertEngineSyncOccurrenceTransition,
  assertEngineSyncRunLease,
  assertEngineSyncProcessContributionEvidence,
  planEngineSyncOccurrenceFinalization,
} from './engine-sync-occurrence-transition.js';
import {
  acquireEnginePolling,
  assertEnginePersistedPollingEvidence,
} from './engine-sync-polling-transition.js';
import {
  engineSyncReconciliationPollingEvidenceRevision,
  executeAsyncEngineSyncReconciliationTransition,
  type EngineSyncReconciliationHandoffSnapshot,
} from './engine-sync-reconciliation-transition.js';
import {
  engineSyncScheduleRegistrationFromStorage,
  engineSyncBootstrapRequired,
  executeAsyncEngineSyncManualRunAdmissionTransition,
  executeAsyncEngineSyncScheduleIntentTransition,
  executeAsyncEngineSyncScheduleBootstrapTransition,
  planEngineSyncOccurrenceIdentity,
  resolveEngineSyncBootstrapScheduleRestoration,
} from './engine-sync-schedule-transition.js';
import {
  executeEngineSyncBootstrapActivationCommand,
  executeEngineSyncBootstrapActivationTransition,
  planEngineSyncBootstrapActivationEvidence,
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
  resolveEngineSyncBootstrapOperatorCommand,
} from './engine-sync-bootstrap-review-transition.js';
import {
  syncScheduleDefinitionSchema,
  type SyncRunClaim,
  type SyncScheduleRegistration,
} from '../contracts/sync-schedule.js';
import {
  getSelectedSyncStorageCapabilities,
  SyncStorageOperationError,
  type SyncOccurrenceStorageSnapshot,
  type SyncScheduleStorageSnapshot,
  type SyncStorageSnapshot,
  type SyncTarMaterializationStorageSnapshot,
} from './sync-storage-capabilities.js';
import type {
  AsyncPersistenceModule,
  CompleteSyncClaimCommand,
  SetSyncProcessPhaseCommand,
  SyncPersistenceContributionsProvider,
} from './app-persistence-contract.js';
import {
  completeProcessedTrigger,
  materializeSyncBootstrapActivationTar,
} from './engine-tar.js';
import type {
  RemoteSyncPersistenceDatabase,
} from './remote-app-persistence-execution-contract.js';

type SyncDatabase = RemoteSyncPersistenceDatabase;

export interface RemoteSyncPersistenceOptions {
  readonly entityPersistence?: AsyncEntityPersistenceContribution;
  readonly contributions?: SyncPersistenceContributionsProvider;
}

export function createRemoteSyncPersistence(
  database: SyncDatabase,
  entityPersistenceOrOptions:
    | AsyncEntityPersistenceContribution
    | RemoteSyncPersistenceOptions = {},
  contributions?: SyncPersistenceContributionsProvider,
): RemoteSyncPersistenceModule {
  return new RemoteSyncPersistenceModule(
    database,
    entityPersistenceOrOptions,
    contributions,
  );
}

export class RemoteSyncPersistenceModule
implements AsyncPersistenceModule<SyncPersistenceModule> {
  public readonly asynchronous = true as const;
  readonly #database: SyncDatabase;
  readonly #contributions: SyncPersistenceContributions;
  readonly #registrations = new Map<
    string,
    SyncPersistenceContributionRegistration
  >();

  public constructor(
    database: SyncDatabase,
    entityPersistenceOrOptions:
      | AsyncEntityPersistenceContribution
      | RemoteSyncPersistenceOptions = {},
    contributions?: SyncPersistenceContributionsProvider,
  ) {
    this.#database = database;
    const isEntityPersistence =
      'asynchronous' in entityPersistenceOrOptions &&
      entityPersistenceOrOptions.asynchronous === true;
    const options = entityPersistenceOrOptions as RemoteSyncPersistenceOptions;
    const entityPersistence = isEntityPersistence
      ? entityPersistenceOrOptions
      : options.entityPersistence
      ?? emptyAsyncEntityPersistenceContribution;
    const provider = isEntityPersistence
      ? contributions ?? {}
      : contributions
        ?? options.contributions
        ?? {};
    this.#contributions = typeof provider === 'function'
      ? provider({
          sync: this as unknown as SyncPersistenceModule,
          entities: new EntityPersistenceRegistry(entityPersistence).bind(
            database,
          ),
        })
      : provider;
    for (const registration of this.#contributions.contributions ?? []) {
      if (!isSyncPersistenceContributionRegistration(registration)) {
        throw new SyncPersistenceCommandError(
          'MISSING_CONTRIBUTION',
          'Sync contribution was not created by the contribution factory',
        );
      }
      const key = contributionKey(registration.kind, registration.name);
      if (this.#registrations.has(key)) {
        throw new SyncPersistenceCommandError(
          'MISSING_CONTRIBUTION',
          `Sync contribution ${registration.name} is already registered for ` +
            registration.kind,
        );
      }
      this.#registrations.set(key, registration);
    }
  }

  public async inspectSyncSchedule(
    input: InspectSyncScheduleInput,
  ): Promise<SyncScheduleInspection> {
    const row = await this.requireSchedule(input.processName);
    return this.scheduleInspection(row, input.now ?? new Date());
  }

  public async registerSyncSchedule(
    input: RegisterSyncScheduleInput,
  ): Promise<SyncScheduleRegistration> {
    return runAsyncSyncPersistenceOperation(
      'REGISTER_SYNC_SCHEDULE',
      async () => {
        const { now, ...rawDefinition } = input;
        const definition = syncScheduleDefinitionSchema.parse(rawDefinition);
        assertTimeZone(definition.timeZone);
        return this.transaction(async (database) => {
          const storage = getSelectedSyncStorageCapabilities(database);
          await storage.schedule.register({
            processName: definition.processName,
            sourceSystem: definition.sourceSystem,
            eventType: definition.eventType,
            bootstrapPolicy: definition.bootstrapPolicy,
            recurrence: definition.recurrence,
            timeZone: definition.timeZone,
            enabled: definition.enabled,
            nextDueAt: nextOccurrence(
              definition.recurrence,
              definition.timeZone,
              now ?? new Date(),
            ).toISOString(),
          });
          return await executeAsyncEngineSyncScheduleBootstrapTransition({
            policy: definition.bootstrapPolicy,
          }, {
            latestBootstrapRunId: async () => {
              const latest = await storage.bootstrap.loadLatest({
                processName: definition.processName,
              });
              return latest.kind === 'FOUND'
                ? latest.value.bootstrapRunId
                : undefined;
            },
            createAwaitingBootstrap: async () => {
              const schedule = await requireScheduleStorage(
                database,
                definition.processName,
              );
              await storage.bootstrap.admitForStart({
                bootstrapRunId: randomUUID(),
                processName: definition.processName,
                sourceSystemId: definition.sourceSystem,
                targetSystemId: null,
                entityId: null,
                syncRunId: randomUUID(),
                scheduleWasEnabled: schedule.enabled,
              });
            },
            bootstrapRequired: () =>
              this.bootstrapRequired(database, definition.processName),
            applyBootstrapGate: async (required) => {
              await storage.schedule.applyBootstrapGate({
                processName: definition.processName,
                required,
              });
              return engineSyncScheduleRegistrationFromStorage(
                await requireScheduleStorage(database, definition.processName),
              );
            },
          });
        });
      },
    );
  }

  public async inspectSyncRun(
    syncRunId: string,
  ): Promise<SyncRunInspection | undefined> {
    return runAsyncSyncPersistenceOperation(
      'INSPECT_SYNC_RUN',
      async () => {
        const loaded = await getSelectedSyncStorageCapabilities(
          this.#database,
        ).syncOccurrence.load({ syncRunId });
        return loaded.kind === 'MISSING'
          ? undefined
          : remoteSyncRunInspection(loaded.value);
      },
    );
  }

  public async lockSyncRun(input: LockSyncRunInput): Promise<SyncRunClaim> {
    return runAsyncSyncPersistenceOperation('LOCK_SYNC_RUN', () =>
      this.transaction(async (database) => {
      const storage = getSelectedSyncStorageCapabilities(database);
      const loaded = await storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (loaded.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'NOT_FOUND',
          `Sync Run ${input.syncRunId} was not found`,
        );
      }
      const claimed = await storage.syncOccurrence.claim({
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: input.leaseExpiresAt,
        now: (input.now ?? new Date()).toISOString(),
      });
      if (claimed.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} has no claimable lease`,
        );
      }
      const attached = await storage.schedule.claimLease({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: input.leaseExpiresAt,
      });
      if (attached.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} rejected its lease`,
        );
      }
      const refreshed = await storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (refreshed.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Run ${input.syncRunId} disappeared after claim`,
        );
      }
      return remoteSyncRunClaim(refreshed.value);
    }));
  }

  public async renewSyncRunLease(
    input: RenewSyncRunLeaseInput,
  ): Promise<SyncRunClaim> {
    return runAsyncSyncPersistenceOperation('RENEW_SYNC_RUN_LEASE', () =>
      this.transaction(async (database) => {
      const storage = getSelectedSyncStorageCapabilities(database);
      const loaded = await storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (loaded.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'NOT_FOUND',
          `Sync Run ${input.syncRunId} was not found`,
        );
      }
      const renewed = await storage.syncOccurrence.renewLease({
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: input.leaseExpiresAt,
        now: (input.now ?? new Date()).toISOString(),
      });
      if (renewed.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} lease is no longer active`,
        );
      }
      const scheduleRenewal = await storage.schedule.renewLease({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: input.leaseExpiresAt,
      });
      if (scheduleRenewal.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} did not renew its lease`,
        );
      }
      const refreshed = await storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (refreshed.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Run ${input.syncRunId} disappeared after lease renewal`,
        );
      }
      return remoteSyncRunClaim(refreshed.value);
    }));
  }

  public async retrySyncRun(
    input: RetrySyncRunInput,
  ): Promise<SyncPersistenceOccurrenceResult> {
    return runAsyncSyncPersistenceOperation('RETRY_SYNC_RUN', () =>
      this.transaction(async (database) => {
      const storage = getSelectedSyncStorageCapabilities(database);
      const loaded = await storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (loaded.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'NOT_FOUND',
          `Sync Run ${input.syncRunId} was not found`,
        );
      }
      const released = await storage.syncOccurrence.release({
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        errorMessage: input.errorMessage,
        ...(input.now === undefined ? {} : { now: input.now.toISOString() }),
      });
      if (released.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} lease is no longer active`,
        );
      }
      const scheduleRelease = await storage.schedule.releaseLease({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
      });
      if (scheduleRelease.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} did not release its lease`,
        );
      }
      const refreshed = await storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (refreshed.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Run ${input.syncRunId} disappeared after retry`,
        );
      }
      return genericResult(
        'RETRY_SYNC_RUN',
        'SYNC_RUN',
        input.syncRunId,
        refreshed.value.phase,
        refreshed.value,
      );
    }));
  }

  public async completeSyncRun(
    input: CompleteSyncRunInput,
  ): Promise<SyncPersistenceOccurrenceResult> {
    return runAsyncSyncPersistenceOperation('COMPLETE_SYNC_RUN', () =>
      this.transaction(async (database) => {
      const storage = getSelectedSyncStorageCapabilities(database);
      const loaded = await storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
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
      const finalization = await storage.syncOccurrence.loadFinalization({
        triggerId: loaded.value.triggerId,
      });
      if (finalization.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Run ${input.syncRunId} finalization evidence was not found`,
        );
      }
      const finalized = await storage.syncOccurrence.finalize({
        syncRunId: input.syncRunId,
        phase: planEngineSyncOccurrenceFinalization({
          hasPendingManualReview:
            finalization.value.hasPendingManualReview,
          hasIncompleteAction: finalization.value.hasIncompleteAction,
        }),
      });
      if (finalized.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} could not be completed`,
        );
      }
      const released = await storage.schedule.completeOccurrence({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
      });
      if (released.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} did not release its run`,
        );
      }
      const refreshed = await storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (refreshed.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Run ${input.syncRunId} disappeared after completion`,
        );
      }
      return genericResult(
        'COMPLETE_SYNC_RUN',
        'SYNC_RUN',
        input.syncRunId,
        refreshed.value.phase,
        refreshed.value,
      );
    }));
  }

  public async failSyncRun(
    input: FailSyncRunInput,
  ): Promise<SyncPersistenceOccurrenceResult> {
    return runAsyncSyncPersistenceOperation('FAIL_SYNC_RUN', () =>
      this.transaction(async (database) => {
      const storage = getSelectedSyncStorageCapabilities(database);
      const loaded = await storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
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
      const failed = await storage.syncOccurrence.fail({
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        errorMessage: input.errorMessage,
        now,
      });
      if (failed.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Run ${input.syncRunId} could not be failed`,
        );
      }
      const released = await storage.schedule.completeOccurrence({
        processName: loaded.value.processName,
        syncRunId: input.syncRunId,
      });
      if (released.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'LEASE_LOST',
          `Sync Schedule for run ${input.syncRunId} did not release its run`,
        );
      }
      const refreshed = await storage.syncOccurrence.load({
        syncRunId: input.syncRunId,
      });
      if (refreshed.kind === 'MISSING') {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Run ${input.syncRunId} disappeared after failure`,
        );
      }
      return genericResult(
        'FAIL_SYNC_RUN',
        'SYNC_RUN',
        input.syncRunId,
        refreshed.value.phase,
        refreshed.value,
      );
    }));
  }

  public async enableSyncSchedule(
    input: EnableSyncScheduleInput,
  ): Promise<SyncScheduleRegistration> {
    return this.setScheduleEnabled(input.processName, true, input.now);
  }

  public async disableSyncSchedule(
    input: DisableSyncScheduleInput,
  ): Promise<SyncScheduleRegistration> {
    return this.setScheduleEnabled(input.processName, false);
  }

  private async setScheduleEnabled(
    processName: string,
    enabled: boolean,
    now = new Date(),
  ): Promise<SyncScheduleRegistration> {
    return this.transaction(async (database) => {
      const storage = getSelectedSyncStorageCapabilities(database);
      await storage.schedule.lock({ processName });
      const current = await requireScheduleStorage(
        database,
        processName,
      );
      const required = await this.bootstrapRequired(database, processName);
      return await executeAsyncEngineSyncScheduleIntentTransition({
        bootstrapRequired: required,
        currentEnabled: current.enabled,
        storedBootstrapIntent: current.bootstrapWasEnabled,
        requestedEnabled: enabled,
      }, {
        apply: async (intent) => {
          await storage.schedule.applyIntent({
            processName,
            bootstrapWasEnabled: intent.bootstrapWasEnabled,
            enabled: intent.enabled,
            revisionIncrement: intent.revisionIncrement,
            ...(enabled && current.activeRunId === null
              ? {
                  nextDueAt: nextOccurrence(
                    current.recurrence as
                      SyncScheduleRegistration['recurrence'],
                    current.timeZone,
                    now,
                  ).toISOString(),
                }
              : {}),
          });
          return engineSyncScheduleRegistrationFromStorage(
            await this.requireScheduleIn(database, processName),
          );
        },
      });
    });
  }

  public async updateSyncScheduleRecurrence(
    input: UpdateSyncScheduleRecurrenceInput,
  ): Promise<SyncScheduleInspection> {
    const command = updateSyncScheduleRecurrenceInputSchema.parse(input);
    assertTimeZone(command.timeZone);
    const now = command.now ?? new Date();
    return this.transaction(async (database) => {
      const storage = getSelectedSyncStorageCapabilities(database);
      await storage.schedule.lock({ processName: command.processName });
      const row = await requireScheduleStorage(database, command.processName);
      if (String(row.revision) !== command.expectedRevision) {
        throw new SyncPersistenceCommandError(
          'STALE_REVISION',
          `Sync Schedule ${command.processName} has a stale revision`,
        );
      }
      if (
        JSON.stringify(row.recurrence) === JSON.stringify(command.recurrence) &&
        row.timeZone === command.timeZone
      ) {
        return this.scheduleInspection(row, now);
      }
      const mutation = await storage.schedule.updateRecurrence({
        processName: command.processName,
        recurrence: command.recurrence,
        timeZone: command.timeZone,
        nextDueAt: nextOccurrence(
          command.recurrence,
          command.timeZone,
          now,
        ).toISOString(),
        expectedRevision: row.revision,
      });
      if (mutation.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'STALE_REVISION',
          `Sync Schedule ${command.processName} has a stale revision`,
        );
      }
      const updated = await this.requireScheduleIn(
        database,
        command.processName,
      );
      return this.scheduleInspection(updated, now);
    });
  }

  public async requestManualSyncRun(
    input: RequestManualSyncRunInput,
  ): Promise<ManualSyncRunRequest> {
    return this.transaction(async (database) => {
      const storage = getSelectedSyncStorageCapabilities(database);
      await storage.schedule.lock({ processName: input.processName });
      const loaded = await storage.schedule.load({
        processName: input.processName,
      });
      const schedule = loaded.kind === 'FOUND' ? loaded.value : undefined;
      const requestedAt = input.requestedAt ?? new Date();
      const occurrenceAt = requestedAt.toISOString();
      const existing = schedule === undefined
        ? undefined
        : await storage.syncOccurrence.loadForOccurrence({
          processName: input.processName,
          scheduledOccurrenceAt: occurrenceAt,
        });
      return await executeAsyncEngineSyncManualRunAdmissionTransition({
        processName: input.processName,
        requestedAt,
        schedule: schedule === undefined ? undefined : {
          enabled: schedule.enabled,
          ...(schedule.activeRunId === null
            ? {}
            : { activeRunId: schedule.activeRunId }),
          sourceSystem: schedule.sourceSystem,
          eventType: schedule.eventType,
        },
        bootstrapRequired: schedule === undefined
          ? false
          : await this.bootstrapRequired(database, input.processName),
        existingRunId: existing?.kind === 'FOUND'
          ? existing.value.syncRunId
          : undefined,
      }, {
        create: async (occurrence) => {
          if (schedule === undefined) {
            throw new Error(
              'Manual Sync Schedule state was unexpectedly missing',
            );
          }
          const runId = randomUUID();
          const triggerId = randomUUID();
          const created = await storage.syncOccurrence.create({
            syncRunId: runId,
            triggerId,
            processName: input.processName,
            scheduledOccurrenceAt: occurrence.scheduledOccurrenceAt,
            sourceSystem: occurrence.sourceSystem,
            eventType: occurrence.eventType,
            sourceId: occurrence.identity.sourceId,
            rawPayload: occurrence.identity.rawPayload,
            idempotencyKey: `${triggerId}#trigger`,
            leaseOwner: null,
            leaseExpiresAt: null,
          });
          await storage.schedule.attachOccurrence({
            processName: input.processName,
            scheduledOccurrenceAt: occurrence.scheduledOccurrenceAt,
            syncRunId: runId,
            leaseOwner: null,
            leaseExpiresAt: null,
          });
          return { runId: created.syncRunId, triggerId: created.triggerId };
        },
      });
    });
  }

  public async resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): Promise<string | undefined> {
    const result = await getSelectedSyncStorageCapabilities(
      this.#database,
    ).identityDesiredState.resolveCanonicalIdentity({
      entityId,
      systemId,
      externalId,
    });
    return result.kind === 'FOUND' ? result.value.internalId : undefined;
  }

  public async observeDesire(
    observation: DesireObservation,
  ): Promise<SyncPersistenceDesireObservationResult> {
    const result = await this.transaction((database) =>
      getSelectedSyncStorageCapabilities(
        database,
      ).identityDesiredState.recordDesireObservation(observation));
    return {
      ...genericResult(
        'RECORD_DESIRE_OBSERVATION',
        'DESIRE_OBSERVATION',
        `${observation.entityId}:${observation.internalId ?? ''}:` +
          observation.targetSystemId,
        result.accepted
          ? `GENERATION_${result.generation}`
          : `REJECTED_${result.generation}`,
        result,
      ),
      kind: 'RECORD_DESIRE_OBSERVATION',
      desireObservation: result,
    };
  }

  public completeTriggerProcessing(
    input: CompleteSyncTriggerProcessingInput,
  ): Promise<void> {
    return this.transaction(async (database) => {
      await completeProcessedTrigger({
        logAction: async (
          transactionId,
          actionIndex,
          targetSystem,
          transformedPayload,
          operation,
          targetId,
          mappingIntent,
          dependencyActionIndexes,
        ) => getSelectedSyncStorageCapabilities(
          database,
        ).syncTarMaterialization.materializeAction({
          transactionId,
          actionIndex,
          action: {
            targetSystem,
            transformedPayload,
            ...(operation === undefined ? {} : { operation }),
            ...(targetId === undefined ? {} : { targetId }),
            ...(mappingIntent === undefined ? {} : { mappingIntent }),
            ...(dependencyActionIndexes === undefined
              ? {}
              : { dependencyActionIndexes }),
          },
        }),
        replaceTriggerMapping: async (mapping) => {
          await getSelectedSyncStorageCapabilities(
            database,
          ).identityDesiredState.replaceMapping(mapping);
        },
        linkActionToDesire: async (identity) => {
          await getSelectedSyncStorageCapabilities(
            database,
          ).syncTarMaterialization.linkActionToDesire(identity);
        },
        linkActionToCurrentDesire: async (link) => {
          await getSelectedSyncStorageCapabilities(
            database,
          ).syncTarMaterialization.linkActionToCurrentDesire(link);
        },
        completeTriggerLifecycle: (transactionId) =>
          this.completeSyncProcessIn(database, transactionId),
        updateTriggerStatus: async (transactionId) => {
          await getSelectedSyncStorageCapabilities(
            database,
          ).syncTarMaterialization.complete({ transactionId });
        },
      }, input);
    });
  }

  public async applyReconciliationContribution<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    contribution: string,
    occurrenceId: string,
    input: Input,
  ): Promise<SyncPersistenceContributionCommandResult<Invariant>> {
    return this.applyContribution(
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
    return this.applyContribution(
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
    return this.applyContribution(
      'APPLY_SYNC_FINALIZATION_CONTRIBUTION',
      contribution,
      occurrenceId,
      input,
    );
  }

  public async acquirePolling(
    input: AcquirePollingInput,
  ): Promise<SyncPersistencePollingResult> {
    const storage = getSelectedSyncStorageCapabilities(
      this.#database,
    ).pollingReconciliation;
    return acquireEnginePolling(input, {
      getCompletedPollingRun: async (systemId, entityId, syncRunId) => {
        const completed = await storage.loadCompleted({
          systemId,
          entityId,
          syncRunId,
        });
        return completed.kind === 'FOUND' ? completed.value : undefined;
      },
      listPollingEvidence: (pollingRunId) =>
        storage.listEvidence({ pollingRunId }),
      ensurePollingEntities: (system, entity) =>
        storage.ensureEntities({ system, entity }),
      beginPollingRun: (pollingRunId, systemId, entityId) =>
        storage.begin({ pollingRunId, systemId, entityId }),
      getPollingProgress: async (pollingRunId) => {
        if (storage.loadProgress === undefined) {
          throw new Error('Remote Polling progress storage is unavailable');
        }
        return storage.loadProgress({ pollingRunId });
      },
      stagePollingPage: async (
        pollingRunId,
        pageIndex,
        checkpointBefore,
        checkpointAfter,
        records,
      ) => {
        if (storage.stagePage === undefined) {
          throw new Error('Remote Polling page storage is unavailable');
        }
        await storage.stagePage({
          pollingRunId,
          pageIndex,
          checkpointBefore,
          checkpointAfter,
          records,
        });
      },
      completePollingRun: async (
        pollingRunId,
        systemId,
        entityId,
        syncRunId,
        records,
        options,
        verifyPublication,
      ) => {
        return this.transaction(async (database) => {
          const publication = await getSelectedSyncStorageCapabilities(database)
            .pollingReconciliation.publish({
              pollingRunId,
              systemId,
              entityId,
              syncRunId,
              records,
              ...(options === undefined ? {} : options),
            });
          verifyPublication?.(publication);
          return publication;
        });
      },
      failPollingRun: async (pollingRunId, message) => {
        await storage.fail({ pollingRunId, errorMessage: message });
      },
      retryPollingRun: async (
        pollingRunId,
        diagnostic,
        message,
        nextAttemptAt,
      ) => {
        await storage.retry({
          pollingRunId,
          diagnostic,
          errorMessage: message,
          nextAttemptAt,
        });
      },
      pollingResult: (kind, pollingRunId) =>
        this.pollingResult(kind, pollingRunId),
    });
  }

  public async getSyncProcessContributionEvidence(
    transactionId: string,
  ): Promise<SyncProcessContributionEvidence> {
    return this.syncProcessContributionEvidenceIn(
      this.#database,
      transactionId,
    );
  }

  private async syncProcessContributionEvidenceIn(
    database: SyncDatabase,
    transactionId: string,
  ): Promise<SyncProcessContributionEvidence> {
    let stored: SyncStorageSnapshot<SyncTarMaterializationStorageSnapshot>;
    try {
      stored = await getSelectedSyncStorageCapabilities(database)
        .syncTarMaterialization.load({ transactionId });
    } catch (error) {
      if (
        error instanceof SyncStorageOperationError &&
        error.cause instanceof SyntaxError
      ) {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Process occurrence ${transactionId} has malformed payload`,
          { cause: error.cause },
        );
      }
      throw error;
    }
    if (stored.kind === 'MISSING') {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Process occurrence ${transactionId} was not found`,
      );
    }
    const payload = stored.value.rawPayload;
    const parsed = z.object({
      processName: z.string(),
      syncRunId: z.string(),
      status: z.enum(['COMPLETE', 'PARTIAL']),
      recordCount: z.number().int().nonnegative(),
      reviewCount: z.number().int().nonnegative(),
    }).passthrough().safeParse(payload);
    if (!parsed.success) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Process occurrence ${transactionId} lacks contribution evidence`,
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

  public async getReconciliationContributionEvidence(
    reconciliationRunId: string,
  ): Promise<ReconciliationContributionEvidence> {
    return this.reconciliationContributionEvidenceIn(
      this.#database,
      reconciliationRunId,
    );
  }

  private async reconciliationContributionEvidenceIn(
    database: SyncDatabase,
    reconciliationRunId: string,
  ): Promise<ReconciliationContributionEvidence> {
    const loaded = await getSelectedSyncStorageCapabilities(database)
      .pollingReconciliation.loadReconciliation({ reconciliationRunId });
    if (
      loaded.kind === 'MISSING' ||
      (loaded.value.status !== 'SUCCESS' && loaded.value.status !== 'PARTIAL')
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

  public async getLatestBootstrapRun(
    processName: string,
  ): Promise<PersistedSyncBootstrapRun | undefined> {
    const stored = await getSelectedSyncStorageCapabilities(this.#database)
      .bootstrap.loadLatest({ processName });
    return stored.kind === 'MISSING'
      ? undefined
      : {
          id: stored.value.bootstrapRunId,
          syncRunId: stored.value.syncRunId,
          status: stored.value.status,
        };
  }

  public async getBootstrapSnapshots(
    bootstrapRunId: string,
  ): Promise<PersistedSyncBootstrapSnapshots | undefined> {
    const stored = await getSelectedSyncStorageCapabilities(this.#database)
      .bootstrap.loadSnapshots({ bootstrapRunId });
    return stored.kind === 'MISSING' ? undefined : { ...stored.value };
  }

  public isBootstrapRequired(processName: string): Promise<boolean> {
    return this.bootstrapRequired(this.#database, processName);
  }

  public async getCompletedPollingRun(
    systemId: string,
    entityId: string,
    syncRunId: string,
  ): Promise<{ pollingRunId: string; recordCount: number } | undefined> {
    const loaded = await getSelectedSyncStorageCapabilities(this.#database)
      .pollingReconciliation.loadCompleted({
        systemId,
        entityId,
        syncRunId,
      });
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  public async getLatestCompletePollingRunId(
    systemId: string,
    entityId: string,
  ): Promise<string | undefined> {
    const loaded = await getSelectedSyncStorageCapabilities(this.#database)
      .pollingReconciliation.loadLatestComplete({ systemId, entityId });
    return loaded.kind === 'FOUND'
      ? loaded.value.pollingRunId
      : undefined;
  }

  public async listLatestSyncLogs(
    systemId: string,
    entityId: string,
  ): Promise<PersistedSyncLog[]> {
    return [...await getSelectedSyncStorageCapabilities(this.#database)
      .pollingReconciliation.listLatestLogs({ systemId, entityId })];
  }

  public async listSyncLogsForPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): Promise<PersistedSyncLog[]> {
    return [...await getSelectedSyncStorageCapabilities(this.#database)
      .pollingReconciliation.listLogs({
        pollingRunId,
        systemId,
        entityId,
      })];
  }

  public async findReconciliationIdentity(
    entityId: string,
    log: PersistedSyncLog,
    state: ReconciliationState | 'ACTIVE' | 'ARCHIVED',
  ): Promise<string | undefined> {
    const stored = await getSelectedSyncStorageCapabilities(
      this.#database,
    ).identityDesiredState.findReconciliationIdentity({
      entityId,
      log,
      state,
    });
    return stored.kind === 'FOUND' ? stored.value.internalId : undefined;
  }

  public async countExclusiveMappingViolations(entityId: string): Promise<number> {
    return getSelectedSyncStorageCapabilities(this.#database)
      .identityDesiredState.countExclusiveMappingViolations({ entityId });
  }

  public async hasOtherMappedExternalRecord(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): Promise<boolean> {
    return getSelectedSyncStorageCapabilities(this.#database)
      .identityDesiredState.hasOtherMappedExternalRecord({
        entityId,
        log,
        internalId,
      });
  }

  public async hasActiveSyncMapping(
    entityId: string,
    internalId: string,
  ): Promise<boolean> {
    return getSelectedSyncStorageCapabilities(this.#database)
      .identityDesiredState.hasActiveMapping({ entityId, internalId });
  }

  public async isActionEligibleForDelivery(actionId: string): Promise<boolean> {
    return getSelectedSyncStorageCapabilities(this.#database)
      .syncTarMaterialization.isActionEligibleForDelivery({ actionId });
  }

  public async updateDeliveryStatus(transactionId: string): Promise<void> {
    await this.transaction(async (database) => {
      const storage = getSelectedSyncStorageCapabilities(database);
      const delivery = await storage.syncTarMaterialization.loadDelivery({
        transactionId,
      });
      if (delivery.actionCount > 0) {
        const allSuccess =
          delivery.successCount === delivery.actionCount;
        const anyFailed = delivery.failedCount > 0;
        const status = allSuccess
          ? 'SUCCESS'
          : anyFailed
            ? 'FAILED'
            : 'PENDING';
        await storage.bootstrap.updateDeliveryStatus({
          bootstrapRunId: transactionId,
          status,
        });
      }
      if (
        delivery.triggerStatus !== undefined &&
        delivery.pendingCount === 0
      ) {
        await storage.syncTarMaterialization.updateTriggerDeliveryStatus({
          transactionId,
          status: delivery.triggerStatus,
        });
      }
      const occurrence =
        await storage.syncOccurrence.loadFinalization({
          triggerId: transactionId,
        });
      if (occurrence.kind === 'FOUND') {
        await storage.syncOccurrence.updateFinalPhase({
          syncRunId: occurrence.value.syncRunId,
          phase: planEngineSyncOccurrenceFinalization({
            hasPendingManualReview: occurrence.value.hasPendingManualReview,
            hasIncompleteAction: occurrence.value.hasIncompleteAction,
          }),
        });
      }
    });
  }

  public async loadSyncSchedule(
    processName: string,
  ): Promise<SyncScheduleRegistration | undefined> {
    return runAsyncSyncPersistenceOperation(
      'LOAD_SYNC_SCHEDULE',
      async () => await this.loadSchedule(this.#database, processName),
    );
  }

  public async claimSyncSchedule(
    input: ClaimSyncScheduleInput,
  ): Promise<SyncRunClaim | undefined> {
    return runAsyncSyncPersistenceOperation(
      'CLAIM_SYNC_SCHEDULE',
      async () => {
        const now = input.now ?? new Date();
        const leaseDurationMs = input.leaseDurationMs ?? 5 * 60_000;
        return await this.#database.transaction(async (database) => {
          await getSelectedSyncStorageCapabilities(database).schedule.lock({
            processName: input.processName,
          });
          return await claimSyncSchedule(
            this.createScheduleClaimAdapter(database),
            {
              processName: input.processName,
              owner: input.leaseOwner,
              now,
              leaseDurationMs,
            },
          );
        });
      },
    );
  }

  private createScheduleClaimAdapter(
    database: SyncDatabase,
  ): SyncScheduleClaimAdapter {
    return {
      loadSchedule: (processName) =>
        this.loadSchedule(database, processName),
      isBootstrapRequired: (processName) =>
        this.bootstrapRequired(database, processName),
      loadRun: async (runId, processName) => {
        const run = await this.loadRun(database, runId);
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
      loadClaim: async (runId) =>
        this.toScheduleClaim(await this.loadRunOrThrow(database, runId)),
      claimExpiredRun: async (
        runId,
        owner,
        now,
        leaseExpiresAt,
        processName,
      ) => {
        const storage = getSelectedSyncStorageCapabilities(database);
        const claimed = await storage.syncOccurrence.claim({
          syncRunId: runId,
          leaseOwner: owner,
          leaseExpiresAt,
          now: now.toISOString(),
        });
        if (claimed.kind === 'CONFLICT') return false;
        await storage.schedule.claimLease({
          processName,
          syncRunId: runId,
          leaseOwner: owner,
          leaseExpiresAt,
        });
        return true;
      },
      loadRunForOccurrence: async (
        processName,
        scheduledOccurrenceAt,
      ) => {
        const run = await this.loadRunForOccurrence(
          database,
          processName,
          scheduledOccurrenceAt,
        );
        return run === undefined
          ? undefined
          : { id: run.syncRunId, completedAt: run.completedAt };
      },
      createClaimedOccurrence: async (schedule, occurrence) =>
        this.toScheduleClaim(
          await this.persistScheduleOccurrence(database, schedule, {
            occurrenceAt: occurrence.occurrenceAt,
            sourceKind: 'schedule',
            owner: occurrence.owner,
            leaseExpiresAt: occurrence.leaseExpiresAt,
            nextDueAt: occurrence.nextDueAt,
          }),
        ),
      preserveOccurrence: async (processName, nextDueAt) => {
        await getSelectedSyncStorageCapabilities(database)
          .schedule.preserveOccurrence({
            processName,
            nextDueAt,
          });
      },
      attachOccurrence: async (processName, runId) => {
        const run = await this.loadRunOrThrow(database, runId);
        await getSelectedSyncStorageCapabilities(database)
          .schedule.attachOccurrence({
            processName,
            scheduledOccurrenceAt: run.scheduledOccurrenceAt,
            syncRunId: runId,
            leaseOwner: run.leaseOwner,
            leaseExpiresAt: run.leaseExpiresAt,
          });
      },
    };
  }

  private async persistScheduleOccurrence(
    database: SyncDatabase,
    schedule: SyncScheduleRegistration,
    occurrence: {
      occurrenceAt: string;
      sourceKind: 'schedule' | 'manual';
      owner?: string;
      leaseExpiresAt?: string;
      nextDueAt?: string;
    },
  ): Promise<SyncOccurrenceStorageSnapshot> {
    const identity = planEngineSyncOccurrenceIdentity({
      processName: schedule.processName,
      scheduledOccurrenceAt: occurrence.occurrenceAt,
      sourceKind: occurrence.sourceKind,
    });
    const existingRun = await this.loadRunForOccurrence(
      database,
      schedule.processName,
      occurrence.occurrenceAt,
    );
    if (existingRun !== undefined) return existingRun;

    const runId = randomUUID();
    const run = await getSelectedSyncStorageCapabilities(database)
      .syncOccurrence.create({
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
      });
    await getSelectedSyncStorageCapabilities(database)
      .schedule.attachOccurrence({
        processName: schedule.processName,
        scheduledOccurrenceAt: occurrence.occurrenceAt,
        syncRunId: runId,
        leaseOwner: occurrence.owner ?? null,
        leaseExpiresAt: occurrence.leaseExpiresAt ?? null,
        ...(occurrence.nextDueAt === undefined
          ? {}
          : { nextDueAt: occurrence.nextDueAt }),
      });
    return run;
  }

  private async loadSchedule(
    database: SyncDatabase,
    processName: string,
  ): Promise<SyncScheduleRegistration | undefined> {
    const row = await this.loadScheduleStorage(database, processName);
    return row === undefined
      ? undefined
      : engineSyncScheduleRegistrationFromStorage(row);
  }

  private async loadScheduleStorage(
    database: SyncDatabase,
    processName: string,
  ): Promise<SyncScheduleStorageSnapshot | undefined> {
    const loaded = await getSelectedSyncStorageCapabilities(database)
      .schedule.load({ processName });
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private async loadRun(
    database: SyncDatabase,
    runId: string,
  ): Promise<SyncOccurrenceStorageSnapshot | undefined> {
    const loaded = await getSelectedSyncStorageCapabilities(database)
      .syncOccurrence.load({ syncRunId: runId });
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private async loadRunOrThrow(
    database: SyncDatabase,
    runId: string,
  ): Promise<SyncOccurrenceStorageSnapshot> {
    const run = await this.loadRun(database, runId);
    if (run === undefined) throw new Error(`Sync Run ${runId} does not exist`);
    return run;
  }

  private async loadRunForOccurrence(
    database: SyncDatabase,
    processName: string,
    scheduledOccurrenceAt: string,
  ): Promise<SyncOccurrenceStorageSnapshot | undefined> {
    const loaded = await getSelectedSyncStorageCapabilities(database)
      .syncOccurrence.loadForOccurrence({
        processName,
        scheduledOccurrenceAt,
      });
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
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

  public async advanceSyncProcess(
    input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
  ): Promise<SyncPersistenceOccurrenceResult> {
    return runAsyncSyncPersistenceOperation(
      'ADVANCE_SYNC_PROCESS',
      () => this.transaction((database) =>
        advancePostgresSyncProcess(database, input)),
    );
  }

  public async completeSyncClaim(
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): Promise<SyncPersistenceOccurrenceResult> {
    return runAsyncSyncPersistenceOperation(
      'COMPLETE_SYNC_CLAIM',
      () => executeAsyncEngineSyncReconciliationTransition(input, {
        runInTransaction: (apply) =>
          this.transaction(async (database) => {
          const storage = getSelectedSyncStorageCapabilities(
            database,
          ).pollingReconciliation;
          return apply(
            await this.reconciliationHandoffSnapshot(database, input),
            {
              advanceSyncProcess: (advance) =>
                advancePostgresSyncProcess(database, advance),
              beginReconciliation: (begin) =>
                storage.beginReconciliation(begin),
              completeReconciliation: (complete) =>
                storage.completeReconciliation(complete),
              reconciliationEvidence: (reconciliationRunId) =>
                this.reconciliationContributionEvidenceIn(
                  database,
                  reconciliationRunId,
                ),
              pollingEvidenceRevision: async () =>
                engineSyncReconciliationPollingEvidenceRevision(
                  await this.reconciliationHandoffSnapshot(database, input),
                ),
            },
          );
        }),
      recordFailure: (failure) =>
        this.transaction(async (database) => {
          const storage = getSelectedSyncStorageCapabilities(
            database,
          ).pollingReconciliation;
          if (failure.pollingRunId !== undefined) {
            await storage.fail({
              pollingRunId: failure.pollingRunId,
              errorMessage: failure.message,
            });
          }
          await storage.failReconciliation({
            reconciliationRunId: input.reconciliationRunId,
            sourceSystemId: input.sourceSystemId,
            targetSystemId: input.targetSystemId,
            entityId: input.entityId,
            message: failure.message,
          });
          }),
      }),
    );
  }

  private async reconciliationHandoffSnapshot(
    database: SyncDatabase,
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): Promise<EngineSyncReconciliationHandoffSnapshot> {
    const capabilities = getSelectedSyncStorageCapabilities(database);
    await capabilities.syncOccurrence.lock({ syncRunId: input.syncRunId });
    const loaded = await capabilities.syncOccurrence.load({
      syncRunId: input.syncRunId,
    });
    const run = loaded.kind === 'FOUND' ? loaded.value : undefined;
    const handoff = await capabilities.pollingReconciliation.loadHandoff({
      pollingRunId: input.pollingRunId,
      syncRunId: input.syncRunId,
      systemId: input.sourceSystemId,
      entityId: input.entityId,
    });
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

  public async getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): Promise<{
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined> {
    const loaded = await getSelectedSyncStorageCapabilities(
      this.#database,
    ).identityDesiredState.loadMappedTarget({
      entityId,
      internalId,
      targetSystemId,
    });
    return loaded.kind === 'FOUND' ? {
      externalId: loaded.value.externalId,
      deliveredProjection: loaded.value.deliveredProjection,
    } : undefined;
  }

  public async inspectBootstrap(
    input: InspectSyncBootstrapInput,
  ): Promise<SyncPersistenceBootstrapInspection> {
    return this.inspectBootstrapIn(this.#database, input);
  }

  public async beginBootstrap(
    input: Omit<BeginSyncBootstrapCommand, 'kind'>,
  ): Promise<SyncPersistenceBootstrapInspection> {
    return this.executeBootstrap({ kind: 'BEGIN_BOOTSTRAP', ...input });
  }

  public async executeBootstrapOperatorCommand(
    command: ResolvedSyncBootstrapOperatorCommand,
  ): Promise<SyncBootstrapOperatorPersistenceResult> {
    const persistenceCommand =
      resolveEngineSyncBootstrapOperatorCommand(command);
    let inspection: SyncPersistenceBootstrapInspection |
      SyncPersistenceBootstrapRefreshInspection;
    if (persistenceCommand.kind === 'ACTIVATE_BOOTSTRAP') {
      const outcome = await this.transaction(async (database) => {
        const checkpoint = await database.checkpoint(() =>
          this.executeBootstrapIn(database, persistenceCommand)
        );
        return executeEngineSyncBootstrapActivationCommand(
          checkpoint,
          {
            recordFailure: async (failureMessage) => {
              await this.failBootstrapIn(
                database,
                persistenceCommand,
                failureMessage,
                ['AWAITING_REVIEW', 'AWAITING_ACTIVATION'],
              );
            },
          },
        );
      });
      if (outcome.kind === 'FAILED') throw outcome.error;
      inspection = outcome.value;
    } else {
      inspection = persistenceCommand.kind === 'REFRESH_BOOTSTRAP'
        ? await this.refreshBootstrapIn(persistenceCommand)
        : await this.executeBootstrap(persistenceCommand);
    }
    return { kind: command.kind, inspection } as
      SyncBootstrapOperatorPersistenceResult;
  }

  public async completeBootstrap(
    input: Omit<CompleteSyncBootstrapCommand, 'kind'>,
  ): Promise<SyncPersistenceBootstrapInspection> {
    return this.executeBootstrap({ kind: 'COMPLETE_BOOTSTRAP', ...input });
  }

  public async failBootstrap(
    input: Omit<FailSyncBootstrapCommand, 'kind'>,
  ): Promise<SyncPersistenceBootstrapInspection> {
    return this.executeBootstrap({ kind: 'FAIL_BOOTSTRAP', ...input });
  }

  private async inspectBootstrapIn(
    database: SyncDatabase,
    input: InspectSyncBootstrapInput,
  ): Promise<SyncPersistenceBootstrapInspection> {
    const inspection = await getSelectedSyncStorageCapabilities(database)
      .bootstrap.inspect(input);
    if (inspection.kind === 'MISSING') {
      throw new Error(
        input.bootstrapRunId === undefined
          ? `No ${input.processName} Sync Bootstrap run exists`
          : `Sync Bootstrap run ${input.bootstrapRunId} was not found`,
      );
    }
    const { run, reviewCases, schedule, activation } = inspection.value;
    if (run.processName !== input.processName) {
      throw new Error(
        `Sync Bootstrap run ${run.bootstrapRunId} belongs to ` +
          `${run.processName}, ` +
          `not ${input.processName}`,
      );
    }
    const cases = reviewCases.flatMap((
      review,
    ): SyncBootstrapInspectionReviewCase[] => {
      if (review.snapshotStatus !== 'CURRENT') {
        return [];
      }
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
        snapshotStatus: 'CURRENT',
        proposalKind: review.proposal.kind,
      }];
    });
    return {
      revision: digest({ run, reviewCases, schedule, activation }),
      bootstrapRunId: run.bootstrapRunId,
      processName: run.processName,
      phase: run.status,
      syncRunId: run.syncRunId,
      startedAt: run.startedAt,
      completedAt: run.completedAt === null
        ? undefined
        : run.completedAt,
      errorMessage: run.errorMessage ?? undefined,
      sourceSystemId: run.sourceSystemId,
      targetSystemId: run.targetSystemId ?? undefined,
      sourceSnapshotId: run.sourcePollingRunId ?? undefined,
      targetSnapshotId: run.targetPollingRunId ?? undefined,
      ...(activation === undefined
        ? {}
        : {
            deliveryStatus: run.deliveryStatus ?? undefined,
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
        enabled: schedule === undefined
          ? undefined
          : schedule.enabled,
        nextDueAt: schedule === undefined
          ? undefined
          : schedule.nextDueAt,
        wasEnabledBeforeBootstrap: run.scheduleWasEnabled === null
          ? undefined
          : run.scheduleWasEnabled,
      },
    };
  }

  private async executeBootstrap(
    command: ImmediateSyncBootstrapCommand,
  ): Promise<SyncPersistenceBootstrapInspection> {
    return this.transaction((database) =>
      this.executeBootstrapIn(database, command)
    );
  }

  private async executeBootstrapIn(
    database: SyncDatabase,
    command: ImmediateSyncBootstrapCommand,
  ): Promise<SyncPersistenceBootstrapInspection> {
      if (command.kind === 'BEGIN_BOOTSTRAP') {
        const bootstrapStorage = getSelectedSyncStorageCapabilities(database)
          .bootstrap;
        const latestStored = await bootstrapStorage.loadLatestForUpdate({
          processName: command.processName,
        });
        const latest = latestStored.kind === 'FOUND'
          ? latestStored.value
          : undefined;
        if (
          latest !== undefined &&
          latest.bootstrapRunId === command.bootstrapRunId &&
          ['AWAITING_START', 'AWAITING_REVIEW', 'AWAITING_ACTIVATION',
            'SUCCESS'].includes(latest.status)
        ) {
          return this.inspectBootstrapIn(database, command);
        }
        if (
          latest !== undefined &&
          latest.bootstrapRunId !== command.bootstrapRunId
        ) {
          if (latest.status !== 'FAILED') {
            throw new SyncPersistenceCommandError(
              'INVALID_PHASE',
              `Sync Bootstrap run ${latest.bootstrapRunId} has phase ` +
                `${latest.status} ` +
                'and cannot be replaced',
            );
          }
          const schedule = await requireOptionalScheduleStorage(
            database,
            command.processName,
          );
          await bootstrapStorage.admitForStart({
            bootstrapRunId: command.bootstrapRunId,
            processName: command.processName,
            sourceSystemId: command.sourceSystemId,
            targetSystemId: command.targetSystemId,
            entityId: command.entityId,
            syncRunId: command.syncRunId,
            scheduleWasEnabled: schedule?.enabled === undefined
              ? null
              : schedule.bootstrapWasEnabled ?? schedule.enabled,
          });
          return this.inspectBootstrapIn(database, command);
        }
        await getSelectedSyncStorageCapabilities(database).schedule.lock({
          processName: command.processName,
        });
        const schedule = await requireOptionalScheduleStorage(
          database,
          command.processName,
        );
        await bootstrapStorage.beginPolling({
          bootstrapRunId: command.bootstrapRunId,
          processName: command.processName,
          sourceSystemId: command.sourceSystemId,
          targetSystemId: command.targetSystemId,
          entityId: command.entityId,
          syncRunId: command.syncRunId,
          scheduleWasEnabled: schedule === undefined
            ? null
            : schedule.bootstrapWasEnabled ?? schedule.enabled,
        });
        await getSelectedSyncStorageCapabilities(database)
          .schedule.applyBootstrapGate({
            processName: command.processName,
            required: true,
          });
        return this.inspectBootstrapIn(database, command);
      }
      if (
        command.kind === 'APPROVE_BOOTSTRAP_PAIRING' ||
        command.kind === 'REJECT_BOOTSTRAP_PAIRING' ||
        command.kind === 'CLASSIFY_BOOTSTRAP_TARGET_ONLY' ||
        command.kind === 'ACCEPT_BOOTSTRAP_PROPOSALS' ||
        command.kind === 'ACTIVATE_BOOTSTRAP' ||
        command.kind === 'FAIL_BOOTSTRAP'
      ) {
        const lockedRun = await getSelectedSyncStorageCapabilities(database)
          .bootstrap.loadForUpdate({
            bootstrapRunId: command.bootstrapRunId,
          });
        if (lockedRun.kind === 'MISSING') {
          throw new Error(
            `Sync Bootstrap run ${command.bootstrapRunId} was not found`,
          );
        }
      }
      const inspection = await this.inspectBootstrapIn(database, command);
      if (
        command.kind === 'COMPLETE_BOOTSTRAP' ||
        command.kind === 'FAIL_BOOTSTRAP'
      ) {
        assertEngineSyncBootstrapRevision(
          inspection,
          command.expectedRevision,
        );
      }
      if (command.kind === 'START_BOOTSTRAP') {
        const latest = await getSelectedSyncStorageCapabilities(database)
          .bootstrap.loadLatestForUpdate({
            processName: command.processName,
          });
        await executeEngineSyncBootstrapStartTransition({
          command,
          inspection,
          latestBootstrapRunId: latest.kind === 'FOUND'
            ? latest.value.bootstrapRunId
            : undefined,
        }, {
          start: async () => {
            const started = await getSelectedSyncStorageCapabilities(database)
              .bootstrap.start({
                bootstrapRunId: command.bootstrapRunId,
              });
            if (started.kind === 'CONFLICT') {
              throw new SyncPersistenceCommandError(
                'INVALID_PHASE',
                `Sync Bootstrap run ${inspection.bootstrapRunId} ` +
                  'could not start',
              );
            }
          },
          result: () => undefined,
        });
      } else if (command.kind === 'COMPLETE_BOOTSTRAP') {
        assertEngineSyncBootstrapPhase(
          inspection,
          ['BOOTSTRAPPING'],
          'complete',
        );
        assertEngineSyncBootstrapReport(command.report, command, inspection);
        await this.completeBootstrapReport(database, command.report);
      } else if (command.kind === 'FAIL_BOOTSTRAP') {
        assertEngineSyncBootstrapPhase(
          inspection,
          ['BOOTSTRAPPING'],
          'fail',
        );
        await this.failBootstrapIn(
          database,
          command,
          command.message,
          ['BOOTSTRAPPING'],
        );
      } else if (
        command.kind === 'APPROVE_BOOTSTRAP_PAIRING' ||
        command.kind === 'REJECT_BOOTSTRAP_PAIRING'
      ) {
        await this.reviewPairingIn(database, command, inspection);
      } else if (command.kind === 'CLASSIFY_BOOTSTRAP_TARGET_ONLY') {
        await this.classifyTargetOnlyIn(database, command, inspection);
      } else if (command.kind === 'ACCEPT_BOOTSTRAP_PROPOSALS') {
        return this.acceptBootstrapProposalsIn(
          database,
          command,
          inspection,
        );
      } else if (command.kind === 'ACTIVATE_BOOTSTRAP') {
        await this.activateBootstrapIn(database, command, inspection);
      }
      return this.inspectBootstrapIn(database, command);
  }

  private async acceptBootstrapProposalsIn(
    database: SyncDatabase,
    command: Extract<
      ImmediateSyncBootstrapCommand,
      { kind: 'ACCEPT_BOOTSTRAP_PROPOSALS' }
    >,
    inspection: SyncPersistenceBootstrapInspection,
  ): Promise<SyncBootstrapProposalAcceptanceResult> {
    const latest = await getSelectedSyncStorageCapabilities(database)
      .bootstrap.loadLatestForUpdate({
        processName: command.processName,
      });
    const storage = getSelectedSyncStorageCapabilities(database).bootstrap;
    const evidence = await storage.loadProposalEvidence({
      bootstrapRunId: command.bootstrapRunId,
      requiredForActivationOnly: false,
    });
    const proposals = evidence.outcomes.map((outcome) => ({
      ...outcome,
      candidateRecordIds: [...outcome.candidateRecordIds],
    }));
    const reviewCases = evidence.reviewCases.map((reviewCase) => ({
      ...reviewCase,
      candidateRecordIds: [...reviewCase.candidateRecordIds],
    }));
    return await executeEngineSyncBootstrapProposalAcceptanceTransition({
      command,
      inspection,
      latestBootstrapRunId: latest.kind === 'FOUND'
        ? latest.value.bootstrapRunId
        : undefined,
      proposals,
      reviewCases,
    }, {
      apply: async ({
        plan,
        reviewer,
        reason,
        acceptedAt,
      }) => {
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
                  'Bootstrap proposal plan requested a duplicate review case',
                );
              }
              await storage.insertAcceptedReviewCase({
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
                sourcePollingRunId: command.expectedSourcePollingRunId,
                targetPollingRunId: command.expectedTargetPollingRunId,
              });
            } else {
              if (existingCase === undefined) {
                throw new SyncPersistenceCommandError(
                  'CORRUPT_STATE',
                  'Bootstrap proposal plan is missing its review case',
                );
              }
              await storage.updateAcceptedReviewCase({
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
                sourcePollingRunId: command.expectedSourcePollingRunId,
                targetPollingRunId: command.expectedTargetPollingRunId,
              });
            }
            await storage.persistOutcomeProposal({
              bootstrapRunId: command.bootstrapRunId,
              identity: effect.record.identity,
              proposal: effect.outcomeProposal,
            });
          }
        }
        await this.advanceBootstrapIfReady(database, command.bootstrapRunId);
        return {
          ...await this.inspectBootstrapIn(database, command),
          reviewer,
          reason,
          acceptedAt,
          acceptedProposalGroupCount: plan.acceptedGroups.length,
          acceptedCounts: plan.acceptedCounts,
          userDecidedSkipCount: plan.userDecidedSkipCount,
          ambiguousSkipCount: plan.ambiguousSkipCount,
        };
      },
    });
  }

  private async reviewPairingIn(
    database: SyncDatabase,
    command: Extract<
      ImmediateSyncBootstrapCommand,
      { kind: 'APPROVE_BOOTSTRAP_PAIRING' | 'REJECT_BOOTSTRAP_PAIRING' }
    >,
    inspection: SyncPersistenceBootstrapInspection,
  ): Promise<void> {
    const latest = await getSelectedSyncStorageCapabilities(database)
      .bootstrap.loadLatestForUpdate({
        processName: command.processName,
      });
    const storage = getSelectedSyncStorageCapabilities(database).bootstrap;
    const evidence = await storage.loadProposalEvidence({
      bootstrapRunId: command.bootstrapRunId,
      requiredForActivationOnly: true,
    });
    const proposals = evidence.outcomes.map((outcome) => ({
      ...outcome,
      candidateRecordIds: [...outcome.candidateRecordIds],
    }));
    const rows = evidence.reviewCases.map((reviewCase) => ({
      ...reviewCase,
      candidateRecordIds: [...reviewCase.candidateRecordIds],
    }));
    await executeEngineSyncBootstrapPairingReviewTransition({
      command,
      inspection,
      latestBootstrapRunId: latest.kind === 'FOUND'
        ? latest.value.bootstrapRunId
        : undefined,
      proposals,
      reviewCases: rows,
    }, {
      apply: async (plan) => {
        const caseIds = new Map(rows.map((row) => [
          bootstrapProposalRecordKey({
            systemId: row.identity.systemId,
            externalId: row.identity.externalId,
          }),
          row.reviewCaseId,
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
          await storage.persistReviewDecision({
            reviewCaseId: caseId,
            state: effect.state,
            decision: effect.decision,
            reason: effect.reason,
            reviewer: effect.reviewer,
            reviewedAt: effect.reviewedAt,
            sourcePollingRunId: command.expectedSourcePollingRunId,
            targetPollingRunId: command.expectedTargetPollingRunId,
            approvalValid: effect.approvalValid,
            proposal: effect.proposal,
          });
        }
        for (const outcome of plan.outcomes) {
          await storage.persistOutcomeProposal({
            bootstrapRunId: command.bootstrapRunId,
            identity: outcome.identity,
            proposal: outcome.proposal,
          });
        }
        await this.advanceBootstrapIfReady(database, command.bootstrapRunId);
      },
    });
  }

  private async classifyTargetOnlyIn(
    database: SyncDatabase,
    command: Extract<
      ImmediateSyncBootstrapCommand,
      { kind: 'CLASSIFY_BOOTSTRAP_TARGET_ONLY' }
    >,
    inspection: SyncPersistenceBootstrapInspection,
  ): Promise<void> {
    const latest = await getSelectedSyncStorageCapabilities(database)
      .bootstrap.loadLatestForUpdate({
        processName: command.processName,
      });
    const storage = getSelectedSyncStorageCapabilities(database).bootstrap;
    const evidence = await storage.loadProposalEvidence({
      bootstrapRunId: command.bootstrapRunId,
      requiredForActivationOnly: true,
    });
    const proposals = evidence.outcomes.map((outcome) => ({
      ...outcome,
      candidateRecordIds: [...outcome.candidateRecordIds],
    }));
    const reviews = evidence.reviewCases.map((reviewCase) => ({
      ...reviewCase,
      candidateRecordIds: [...reviewCase.candidateRecordIds],
    }));
    await executeEngineSyncBootstrapTargetClassificationTransition({
      command,
      inspection,
      latestBootstrapRunId: latest.kind === 'FOUND'
        ? latest.value.bootstrapRunId
        : undefined,
      proposals,
      reviewCases: reviews,
    }, {
      apply: async (plan) => {
        if (plan.reviewCase === undefined || plan.outcome === undefined) {
          return;
        }
        const reviewId = reviews.find((review) =>
          review.identity.systemId === plan.reviewCase?.identity.systemId &&
          review.identity.externalId === plan.reviewCase?.identity.externalId
        )?.reviewCaseId;
        if (reviewId === undefined) {
          throw new SyncPersistenceCommandError(
            'CORRUPT_STATE',
            'Bootstrap classification plan is missing its review case',
          );
        }
        await storage.classifyTargetOnly({
          reviewCaseId: reviewId,
          state: plan.reviewCase.state,
          decision: plan.reviewCase.decision,
          reason: plan.reviewCase.reason,
          reviewer: plan.reviewCase.reviewer,
          reviewedAt: plan.reviewCase.reviewedAt,
          sourcePollingRunId: command.expectedSourcePollingRunId,
          targetPollingRunId: command.expectedTargetPollingRunId,
          approvalValid: plan.reviewCase.approvalValid,
          proposal: plan.reviewCase.proposal,
        });
        await storage.persistOutcomeProposal({
          bootstrapRunId: command.bootstrapRunId,
          identity: plan.outcome.identity,
          proposal: plan.outcome.proposal,
        });
        await this.advanceBootstrapIfReady(database, command.bootstrapRunId);
      },
    });
  }

  private async failBootstrapIn(
    database: SyncDatabase,
    command: Pick<ImmediateSyncBootstrapCommand, 'bootstrapRunId' |
      'processName'>,
    message: string,
    allowedStatuses: readonly PersistedSyncBootstrapRun['status'][],
  ): Promise<void> {
    const loaded = await getSelectedSyncStorageCapabilities(database)
      .bootstrap.loadForUpdate({
        bootstrapRunId: command.bootstrapRunId,
      });
    const run = loaded.kind === 'FOUND' ? loaded.value : undefined;
    if (
      run === undefined ||
      run.processName !== command.processName ||
      !allowedStatuses.includes(run.status)
    ) {
      return;
    }
    const failed = await getSelectedSyncStorageCapabilities(database)
      .bootstrap.fail({
        bootstrapRunId: command.bootstrapRunId,
        errorMessage: message,
      });
    if (failed.kind === 'CONFLICT') {
      throw new SyncPersistenceCommandError(
        'INVALID_PHASE',
        `Sync Bootstrap run ${command.bootstrapRunId} could not fail`,
      );
    }
    await this.restoreBootstrapScheduleIn(database, run);
  }

  private async restoreBootstrapScheduleIn(
    database: SyncDatabase,
    run: {
      readonly processName: string;
      readonly scheduleWasEnabled: boolean | null;
    },
  ): Promise<void> {
    const storage = getSelectedSyncStorageCapabilities(database);
    await storage.schedule.lock({ processName: run.processName });
    const loaded = await storage.schedule.load({
      processName: run.processName,
    });
    if (loaded.kind === 'MISSING') return;
    const schedule = loaded.value;
    const restoreEnabled = resolveEngineSyncBootstrapScheduleRestoration({
      storedBootstrapIntent: schedule.bootstrapWasEnabled,
      scheduleWasEnabledBeforeBootstrap:
        run.scheduleWasEnabled === null
          ? undefined
          : run.scheduleWasEnabled,
      currentEnabled: schedule.enabled,
    });
    await storage.schedule.applyIntent({
      processName: run.processName,
      bootstrapWasEnabled: null,
      enabled: restoreEnabled,
      revisionIncrement: 0,
    });
  }

  private async activateBootstrapIn(
    database: SyncDatabase,
    command: Extract<ImmediateSyncBootstrapCommand, {
      kind: 'ACTIVATE_BOOTSTRAP';
    }>,
    inspection: SyncPersistenceBootstrapInspection,
  ): Promise<void> {
    await executeEngineSyncBootstrapActivationTransition({
      command,
      inspection,
      contribution: this.#contributions.bootstrapActivation,
    }, {
      activationReviewCases: () =>
        getSelectedSyncStorageCapabilities(database)
          .bootstrap.loadActivationReviewState({
            bootstrapRunId: command.bootstrapRunId,
          }),
      latestBootstrapRunId: async () =>
        (await this.latestBootstrapIn(database, command.processName))?.id,
      pollingCompletedAt: async () => {
        const storage = getSelectedSyncStorageCapabilities(
          database,
        ).pollingReconciliation;
        return Promise.all([
          command.expectedSourcePollingRunId,
          command.expectedTargetPollingRunId,
        ].map(async (pollingRunId) => {
          const loaded = await storage.load({ pollingRunId });
          return loaded.kind === 'MISSING' ||
              loaded.value.status !== 'SUCCESS' ||
              loaded.value.completedAt === null
            ? null
            : loaded.value.completedAt;
        }));
      },
      activationPlan: () =>
        this.bootstrapActivationPlan(database, command.bootstrapRunId),
      applyMapping: async (mapping) => {
        await getSelectedSyncStorageCapabilities(
          database,
        ).identityDesiredState.replaceMapping(mapping);
      },
      applyDesiredProjection: (desired) =>
        this.upsertDesiredProjection(
          database,
          desired.entityId,
          desired.desired,
        ),
      recordActivation: async (record) => {
        const storage = getSelectedSyncStorageCapabilities(database);
        await materializeSyncBootstrapActivationTar(
          storage.syncTarMaterialization,
          record,
        );
      },
      completeLifecycle: async (completion) => {
        const completed = await getSelectedSyncStorageCapabilities(database)
          .bootstrap.completeActivation({
            ...completion,
            activatedAt: completion.activatedAt.toISOString(),
          });
        if (completed.kind === 'NO_CHANGE') {
          throw new Error('Sync Bootstrap run is not awaiting activation');
        }
      },
      restoreSchedule: () =>
        this.restoreBootstrapScheduleIn(database, {
          processName: command.processName,
          scheduleWasEnabled:
            inspection.schedule.wasEnabledBeforeBootstrap === undefined
              ? null
              : inspection.schedule.wasEnabledBeforeBootstrap,
        }),
      result: () => undefined,
    });
  }

  private async refreshBootstrapIn(
    command: RefreshSyncBootstrapCommand,
  ): Promise<SyncPersistenceBootstrapRefreshInspection> {
    const before = await this.inspectBootstrap(command);
    const latest = await this.latestBootstrapIn(
      this.#database,
      command.processName,
    );
    return executeEngineSyncBootstrapRefreshTransition({
      command,
      inspection: before,
      latestBootstrapRunId: latest?.id,
      contribution: this.#contributions.bootstrapRefresh,
    }, {
      handoff: (report, complete) =>
        this.transaction(async (database) =>
          await complete({
            inspection: () => this.inspectBootstrapIn(database, command),
            latestBootstrapRunId: async () =>
              (await this.latestBootstrapIn(database, command.processName))?.id,
            complete: (refreshed) =>
              this.completeBootstrapReport(database, refreshed),
            result: async (refreshed) => bootstrapRefreshInspection(
              await this.inspectBootstrapIn(database, command),
              command,
              refreshed,
            ),
          })
        ),
    });
  }

  private async applyContribution<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    kind: SyncPersistenceContributionKind,
    contributionName: string,
    occurrenceId: string,
    input: Input,
  ): Promise<SyncPersistenceContributionCommandResult<Invariant>> {
    const contribution = this.#registrations.get(
      contributionKey(kind, contributionName),
    );
    if (contribution === undefined) {
      throw new SyncPersistenceCommandError(
        'MISSING_CONTRIBUTION',
        `No ${kind} contribution is registered as ${contributionName}`,
      );
    }
    const plan = contribution.plan(input);
    if (
      kind === 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION' &&
      plan.beginReconciliation === undefined
    ) {
      throw new SyncPersistenceCommandError(
        'CONTRIBUTION_FAILED',
        `Sync contribution ${contributionName} did not declare ` +
          'a reconciliation lifecycle plan',
      );
    }
    if (
      kind === 'APPLY_SYNC_FINALIZATION_CONTRIBUTION' &&
      plan.finalizeDesiredAbsence === undefined
    ) {
      throw new SyncPersistenceCommandError(
        'CONTRIBUTION_FAILED',
        `Sync contribution ${contributionName} did not declare ` +
          'a finalization lifecycle plan',
      );
    }
    if (plan.beginReconciliation !== undefined) {
      await this.beginReconciliation(plan.beginReconciliation);
    }
    try {
      return await this.transaction(async (database) => {
        if (plan.finalizeDesiredAbsence !== undefined) {
          await this.finalizeDesiredAbsence(
            plan.finalizeDesiredAbsence,
            database,
          );
        }
        let outcome: SyncPersistenceContributionOutcome;
        try {
          const execution = contribution.apply(input);
          if (isIterator(execution)) {
            let step = await execution.next();
            while (!step.done) {
              const effectResult = await this.applyContributionEffect(
                step.value,
                database,
              );
              step = await execution.next(effectResult);
            }
            outcome = await step.value as SyncPersistenceContributionOutcome;
          } else {
            outcome = await execution as SyncPersistenceContributionOutcome;
          }
        } catch (error) {
          throw new SyncPersistenceCommandError(
            'CONTRIBUTION_FAILED',
            errorMessage(error),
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
            `Sync contribution ${contributionName} returned an invalid ` +
              'durable outcome',
          );
        }
        if (outcome.effects?.recordSyncProcess !== undefined) {
          if (kind !== 'APPLY_SYNC_PROCESS_CONTRIBUTION') {
            throw new SyncPersistenceCommandError(
              'CONTRIBUTION_FAILED',
              `Sync contribution ${contributionName} returned an ` +
                'inapplicable process effect',
            );
          }
          await this.recordSyncProcess(
            outcome.effects.recordSyncProcess,
            database,
          );
          await this.verifyProcessEffect(
            outcome,
            outcome.effects.recordSyncProcess.transactionId,
            database,
          );
        }
        if (outcome.effects?.completeReconciliation !== undefined) {
          if (kind !== 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION') {
            throw new SyncPersistenceCommandError(
              'CONTRIBUTION_FAILED',
              `Sync contribution ${contributionName} returned an ` +
                'inapplicable reconciliation effect',
            );
          }
          const effect = outcome.effects.completeReconciliation;
          await this.completeReconciliation(effect, database);
          await this.verifyReconciliationEffect(outcome, effect, database);
        }
        return {
          ...genericResult(
            kind,
            'SYNC_CONTRIBUTION',
            occurrenceId,
            outcome.state,
            outcome.invariant,
          ),
          invariant: outcome.invariant as Invariant,
        };
      });
    } catch (error) {
      if (plan.beginReconciliation !== undefined) {
        await getSelectedSyncStorageCapabilities(
          this.#database,
        ).pollingReconciliation.failReconciliation({
          ...plan.beginReconciliation,
          reconciliationRunId:
            plan.beginReconciliation.reconciliationRunId,
          message: `Reconciliation failed: ${errorMessage(error)}`,
        });
      }
      throw error;
    }
  }

  private async verifyProcessEffect(
    outcome: SyncPersistenceContributionOutcome,
    transactionId: string,
    database: SyncDatabase,
  ): Promise<void> {
    const effect = outcome.effects?.recordSyncProcess;
    if (effect === undefined) return;
    const evidence = await this.syncProcessContributionEvidenceIn(
      database,
      transactionId,
    );
    const payload = parseJsonObject(effect.payload, 'process payload');
    assertEngineSyncProcessContributionEvidence({
      outcome,
      effect,
      evidence,
      payload,
    });
  }

  private async verifyReconciliationEffect(
    outcome: SyncPersistenceContributionOutcome,
    effect: NonNullable<
      SyncPersistenceContributionOutcome['effects']
    >['completeReconciliation'] & {},
    database: SyncDatabase,
  ): Promise<void> {
    const evidence = await this.reconciliationContributionEvidenceIn(
      database,
      effect.reconciliationRunId,
    );
    assertEngineReconciliationContributionEvidence({
      outcome,
      effect,
      evidence,
    });
  }

  private async applyContributionEffect(
    effect: SyncPersistenceContributionEffect,
    database: SyncDatabase,
  ): Promise<
    | SyncPersistenceOccurrenceResult
    | SyncPersistenceDesireObservationResult
    | SyncPersistenceAbsentProjectionsResult
  > {
    switch (effect.effect) {
      case 'observeDesire': {
        const result = await getSelectedSyncStorageCapabilities(
          database,
        ).identityDesiredState.recordDesireObservation(effect.observation);
        return {
          ...genericResult(
            'RECORD_DESIRE_OBSERVATION',
            'DESIRE_OBSERVATION',
            `${effect.observation.entityId}:` +
              `${effect.observation.internalId ?? ''}:` +
              effect.observation.targetSystemId,
            result.accepted
              ? `GENERATION_${result.generation}`
              : `REJECTED_${result.generation}`,
            result,
          ),
          kind: 'RECORD_DESIRE_OBSERVATION',
          desireObservation: result,
        };
      }
      case 'markDesiredProjectionsAbsent':
        return this.markDesiredProjectionsAbsent(effect, database);
      case 'upsertDesiredProjection': {
        const changed = await this.upsertDesiredProjection(
          database,
          effect.entityId,
          effect.desired,
        );
        return genericResult(
          'UPSERT_DESIRED_PROJECTION',
          'DESIRED_PROJECTION',
          `${effect.entityId}:${effect.desired.internalId}:` +
            effect.desired.targetSystemId,
          changed ? 'UPDATED' : 'UNCHANGED',
        );
      }
      case 'upsertReconciliationMapping':
        await this.upsertReconciliationMapping(
          effect.entityId,
          effect.mapping,
          database,
        );
        return genericResult(
          'UPSERT_RECONCILIATION_MAPPING',
          'RECONCILIATION_MAPPING',
          `${effect.entityId}:${effect.mapping.log.id}`,
          effect.mapping.state,
        );
      case 'replaceReconciliationMapping':
        await getSelectedSyncStorageCapabilities(
          database,
        ).identityDesiredState.replaceMapping({
          entityId: effect.entityId,
          internalId: effect.internalId,
          systemId: effect.log.system_id,
          externalId: effect.log.external_id,
        });
        return genericResult(
          'REPLACE_RECONCILIATION_MAPPING',
          'RECONCILIATION_MAPPING',
          `${effect.entityId}:${effect.log.id}`,
          'MAPPED',
        );
      case 'archiveSupersededReconciliationMappings':
        await this.archiveSupersededMappings(
          effect.entityId,
          effect.logs,
          effect.desiredMappings,
          effect.outcomes,
          database,
        );
        return genericResult(
          'ARCHIVE_SUPERSEDED_RECONCILIATION_MAPPINGS',
          'RECONCILIATION_MAPPING',
          `${effect.entityId}:${effect.logs.length}`,
          'ARCHIVED',
        );
      case 'markSyncLogsState':
        await getSelectedSyncStorageCapabilities(
          database,
        ).pollingReconciliation.markLogsState({
          logs: effect.logs,
          state: effect.state,
        });
        return genericResult(
          'MARK_SYNC_LOGS_STATE',
          'SYNC_LOG',
          effect.logs.map(({ id }) => id).join(','),
          effect.state,
        );
      case 'replaceMapping':
        await getSelectedSyncStorageCapabilities(
          database,
        ).identityDesiredState.replaceMapping({
          entityId: effect.entityId,
          internalId: effect.internalId,
          systemId: effect.systemId,
          externalId: effect.externalId,
        });
        return genericResult(
          'REPLACE_MAPPING',
          'MAPPING',
          `${effect.entityId}:${effect.systemId}:${effect.externalId}`,
          'MAPPED',
        );
    }
  }

  private async beginReconciliation(
    input: {
      reconciliationRunId: string;
      syncRunId?: string;
      pollingRunId?: string;
      sourceSystemId: string;
      targetSystemId: string;
      entityId: string;
    },
  ): Promise<void> {
    const storage = getSelectedSyncStorageCapabilities(
      this.#database,
    ).pollingReconciliation;
    const prerequisite = await storage.loadPrerequisite({
      ...(input.pollingRunId === undefined
        ? {}
        : { pollingRunId: input.pollingRunId }),
      ...(input.syncRunId === undefined ? {} : { syncRunId: input.syncRunId }),
      systemId: input.sourceSystemId,
      entityId: input.entityId,
    });
    const polling = prerequisite.kind === 'FOUND'
      ? prerequisite.value.polling
      : undefined;
    let pollingComplete = polling?.status === 'SUCCESS';
    if (pollingComplete && prerequisite.kind === 'FOUND') {
      try {
        assertEnginePersistedPollingEvidence({
          pollingRunId: polling!.pollingRunId,
          systemId: input.sourceSystemId,
          entityId: input.entityId,
          syncRunId: polling!.syncRunId ?? '',
          recordCount: polling!.recordCount,
          persisted: prerequisite.value.evidence,
        });
      } catch (error) {
        await storage.fail({
          pollingRunId: polling!.pollingRunId,
          errorMessage: errorMessage(error),
        });
        pollingComplete = false;
      }
    }
    if (!pollingComplete) {
      await storage.failReconciliation({
        reconciliationRunId: input.reconciliationRunId,
        sourceSystemId: input.sourceSystemId,
        targetSystemId: input.targetSystemId,
        entityId: input.entityId,
        message: 'Reconciliation requires a complete source snapshot',
      });
      throw new SyncPersistenceCommandError(
        'INVALID_PHASE',
        `Reconciliation requires a complete source snapshot for run ` +
          input.reconciliationRunId,
      );
    }
    await storage.beginReconciliation({
      reconciliationRunId: input.reconciliationRunId,
      sourceSystemId: input.sourceSystemId,
      targetSystemId: input.targetSystemId,
      entityId: input.entityId,
    });
  }

  private async completeReconciliation(
    effect: {
      reconciliationRunId: string;
      result: {
        matchedCount: number;
        unmappedCount: number;
        pendingManualReviewCount: number;
        status: 'SUCCESS' | 'PARTIAL';
        policySatisfied: boolean;
      };
    },
    database: SyncDatabase = this.#database,
  ): Promise<void> {
    await getSelectedSyncStorageCapabilities(database)
      .pollingReconciliation.completeReconciliation(effect);
  }

  private async recordSyncProcess(input: {
    transactionId: string;
    sourceSystem: string;
    eventType: string;
    sourceId: string;
    payload: unknown;
    createTrigger: boolean;
  }, database: SyncDatabase): Promise<void> {
    const storage = getSelectedSyncStorageCapabilities(
      database,
    ).syncTarMaterialization;
    if (input.createTrigger) {
      await storage.materializeTrigger({
        transactionId: input.transactionId,
        sourceSystem: input.sourceSystem,
        eventType: input.eventType,
        sourceId: input.sourceId,
        rawPayload: input.payload,
        status: 'pending',
      });
      return;
    }
    const updated = await storage.updateTriggerPayload({
      transactionId: input.transactionId,
      rawPayload: input.payload,
    });
    if (updated.kind === 'CONFLICT') {
      throw new Error(`Trigger ${input.transactionId} was not found`);
    }
  }

  private async completeSyncProcessIn(
    database: SyncDatabase,
    transactionId: string,
  ): Promise<void> {
    const storage = getSelectedSyncStorageCapabilities(database);
    const occurrence =
      await storage.syncOccurrence.loadFinalization({
        triggerId: transactionId,
      });
    if (occurrence.kind === 'MISSING') return;
    const phase = planEngineSyncOccurrenceFinalization({
      hasPendingManualReview:
        occurrence.value.hasPendingManualReview,
      hasIncompleteAction: occurrence.value.hasIncompleteAction,
    });
    await storage.syncOccurrence.finalize({
      syncRunId: occurrence.value.syncRunId,
      phase,
    });
    await storage.schedule.completeOccurrence({
      processName: occurrence.value.processName,
      syncRunId: occurrence.value.syncRunId,
    });
  }

  private async finalizeDesiredAbsence(
    input: {
      entityId: string;
      internalId: string;
      sourceSystemId: string;
      sourceExternalId: string;
      targetSystemId: string;
      targetExternalId: string;
    },
    database: SyncDatabase,
  ): Promise<SyncPersistenceFinalizedAbsenceResult> {
    const finalized = await getSelectedSyncStorageCapabilities(
      database,
    ).identityDesiredState.finalizeDesiredAbsence(input);
    if (finalized.kind === 'MISSING') {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Entity ${input.internalId} is not in a delivered-absence state`,
      );
    }
    const { hasActiveMappings } = finalized.value;
    return {
      ...genericResult(
        'FINALIZE_DESIRED_ABSENCE',
        'DESIRED_PROJECTION',
        `${input.entityId}:${input.internalId}:${input.targetSystemId}`,
        'ABSENCE_FINALIZED',
        { hasActiveMappings },
      ),
      kind: 'FINALIZE_DESIRED_ABSENCE',
      hasActiveMappings,
    };
  }

  private async markDesiredProjectionsAbsent(
    input: {
      entityId: string;
      sourceSystemId: string;
      targetSystemId: string;
      pollingRunId: string;
      presentExternalIds: readonly string[];
    },
    database: SyncDatabase,
  ): Promise<SyncPersistenceAbsentProjectionsResult> {
    const absences = await getSelectedSyncStorageCapabilities(
      database,
    ).identityDesiredState.markDesiredProjectionsAbsent(input);
    return {
      ...genericResult(
        'MARK_DESIRED_PROJECTIONS_ABSENT',
        'DESIRED_PROJECTION',
        `${input.entityId}:${input.pollingRunId}`,
        'ABSENCES_RECORDED',
        absences,
      ),
      kind: 'MARK_DESIRED_PROJECTIONS_ABSENT',
      absences,
    };
  }

  private async upsertReconciliationMapping(
    entityId: string,
    mapping: ReconciliationMappingUpdate,
    database: SyncDatabase,
  ): Promise<void> {
    await getSelectedSyncStorageCapabilities(
      database,
    ).identityDesiredState.upsertReconciliationMapping({
      entityId,
      mapping,
    });
  }

  private async archiveSupersededMappings(
    entityId: string,
    logs: readonly PersistedSyncLog[],
    desiredMappings: ReadonlyMap<
      string,
      readonly ReconciliationMappingUpdate[]
    >,
    outcomes: ReadonlyMap<string, ReconciliationState>,
    database: SyncDatabase,
  ): Promise<void> {
    await getSelectedSyncStorageCapabilities(
      database,
    ).identityDesiredState.archiveSupersededMappings({
      entityId,
      logs,
      desiredMappings,
      outcomes,
    });
  }

  private async upsertDesiredProjection(
    database: SyncDatabase,
    entityId: string,
    desired: ReconciliationDesiredProjection,
  ): Promise<boolean> {
    const outcome = await getSelectedSyncStorageCapabilities(
      database,
    ).identityDesiredState.upsertDesiredProjection({ entityId, desired });
    return outcome.kind === 'APPLIED';
  }

  private async pollingResult(
    kind: SyncPersistencePollingResult['kind'],
    pollingRunId: string,
  ): Promise<SyncPersistencePollingResult> {
    const loaded = await getSelectedSyncStorageCapabilities(this.#database)
      .pollingReconciliation.load({ pollingRunId });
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
      revision: digest(loaded.value),
    };
  }

  private async completeBootstrapReport(
    database: SyncDatabase,
    report: SyncBootstrapReport,
  ): Promise<void> {
    const storage = getSelectedSyncStorageCapabilities(database).bootstrap;
    const { priorReviews, logs } = await storage.loadRefreshEvidence({
      bootstrapRunId: report.bootstrapRunId,
      sourcePollingRunId: report.sourcePollingRunId,
      targetPollingRunId: report.targetPollingRunId,
    });
    const outcomes: Array<{
      readonly bootstrapRunId: string;
      readonly identity: {
        readonly systemId: string;
        readonly externalId: string;
      };
      readonly outcome: SyncBootstrapOutcome;
      readonly reason: string;
      readonly candidateRecordIds: readonly string[];
      readonly evidence: Readonly<Record<string, unknown>>;
      readonly proposal: Readonly<Record<string, unknown>>;
    }> = [];
    const reviewCases: Array<{
      readonly reviewCaseId: string;
      readonly bootstrapRunId: string;
      readonly identity: {
        readonly systemId: string;
        readonly externalId: string;
      };
      readonly reason: string;
      readonly candidateRecordIds: readonly string[];
      readonly evidence: Readonly<Record<string, unknown>>;
      readonly proposal: Readonly<Record<string, unknown>>;
      readonly outcome: SyncBootstrapOutcome;
      readonly requiredForActivation: boolean;
      readonly state: 'OPEN' | 'RESOLVED';
      readonly decision: SyncBootstrapReviewDecision | null;
      readonly decisionReason: string | null;
      readonly reviewer: string | null;
      readonly decidedAt: string | null;
      readonly sourcePollingRunId: string | null;
      readonly targetPollingRunId: string | null;
      readonly approvalValid: boolean;
    }> = [];
    for (const record of report.records) {
      const own = logs.find(({ systemId, externalId }) =>
        systemId === record.systemId && externalId === record.externalId
      );
      if (own === undefined) {
        throw new Error(
          `Bootstrap Sync Log ${record.systemId}:${record.externalId} was not found`,
        );
      }
      const candidates = logs
        .filter(({ systemId, externalId }) =>
          systemId !== record.systemId &&
          record.candidateIds.includes(externalId)
        )
        .map((candidate) => ({
          systemId: candidate.systemId,
          systemRecordId: candidate.externalId,
          syncLogId: candidate.id,
          pollingRunId: candidate.pollingRunId,
          normalized: candidate.identityProjection,
        }));
      const evidence = {
        systemId: own.systemId,
        systemRecordId: own.externalId,
        syncLogId: own.id,
        pollingRunId: own.pollingRunId,
        normalized: own.identityProjection,
        candidates,
      };
      const proposal = buildProposal(
        record,
        evidence,
        logs,
        report.sourceSystemId,
        report.targetSystemId,
      );
      const previous = priorReviews.find((review) =>
        review.identity.systemId === record.systemId &&
          review.identity.externalId === record.externalId
      );
      const retained = planEngineSyncBootstrapReviewHandoff({
        previous,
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
    await storage.persistRefresh({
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
  }

  private async bootstrapActivationPlan(
    database: SyncDatabase,
    bootstrapRunId: string,
  ): Promise<{
    sourceSystemId: string;
    targetSystemId: string;
    entityId: string;
    records: Array<{
      sourceSystemRecordId: string;
      sourcePayload: Record<string, unknown>;
      desiredProjection: Record<string, unknown>;
      targetSystemRecordId?: string;
      deliveredProjection?: Record<string, unknown>;
      sourcePollingRunId: string;
      targetPollingRunId: string;
    }>;
  }> {
    const evidence = await getSelectedSyncStorageCapabilities(database)
      .bootstrap.loadActivationEvidence({ bootstrapRunId });
    if (evidence.kind === 'MISSING') {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Bootstrap run ${bootstrapRunId} lacks activation evidence`,
      );
    }
    return planEngineSyncBootstrapActivationEvidence(evidence.value);
  }

  private async advanceBootstrapIfReady(
    database: SyncDatabase,
    bootstrapRunId: string,
  ): Promise<void> {
    const storage = getSelectedSyncStorageCapabilities(database).bootstrap;
    const snapshots = await storage.loadSnapshots({ bootstrapRunId });
    if (snapshots.kind === 'MISSING') return;
    const reviewCases = await storage.loadActivationReviewState({
      bootstrapRunId,
    });
    await storage.setPhase({
      bootstrapRunId,
      phase: resolveEngineSyncBootstrapReviewPhase({
        ...snapshots.value,
        reviewCases,
      }),
    });
  }

  private async latestBootstrapIn(
    database: SyncDatabase,
    processName: string,
  ): Promise<{ id: string } | undefined> {
    const latest = await getSelectedSyncStorageCapabilities(database)
      .bootstrap.loadLatestForUpdate({ processName });
    return latest.kind === 'MISSING'
      ? undefined
      : { id: latest.value.bootstrapRunId };
  }

  private async bootstrapRequired(
    database: SyncDatabase,
    processName: string,
  ): Promise<boolean> {
    const state = await getSelectedSyncStorageCapabilities(database)
      .bootstrap.loadRequirement({ processName });
    return engineSyncBootstrapRequired({
      policy: state.policy,
      latestStatus: state.latestStatus,
      hasActiveRun: state.latestStatus !== undefined &&
        ['BOOTSTRAPPING', 'AWAITING_REVIEW', 'AWAITING_ACTIVATION']
          .includes(state.latestStatus),
      hasSuccessfulRun: state.hasSuccessfulRun,
    });
  }

  private async requireSchedule(
    processName: string,
  ): Promise<SyncScheduleStorageSnapshot> {
    return this.requireScheduleIn(this.#database, processName);
  }

  private async requireScheduleIn(
    database: SyncDatabase,
    processName: string,
  ): Promise<SyncScheduleStorageSnapshot> {
    return requireScheduleStorage(database, processName);
  }

  private async scheduleInspection(
    row: SyncScheduleStorageSnapshot,
    now: Date,
  ): Promise<SyncScheduleInspection> {
    return {
      processName: row.processName,
      revision: String(row.revision),
      enabled: row.enabled,
      recurrence: row.recurrence as SyncScheduleInspection['recurrence'],
      timeZone: row.timeZone,
      nextDueAt: row.nextDueAt,
      due: row.enabled &&
        Date.parse(row.nextDueAt) <= now.getTime(),
      ...(row.lastOccurrenceAt === null
        ? {}
        : { lastOccurrenceAt: row.lastOccurrenceAt }),
      ...(row.activeRunId === null
        ? {}
        : { activeRunId: row.activeRunId }),
      bootstrapGate: {
        policy: row.bootstrapPolicy,
        required: await this.bootstrapRequired(
          this.#database,
          row.processName,
        ),
      },
    };
  }

  private async transaction<Result>(
    operation: (database: SyncDatabase) => Promise<Result>,
  ): Promise<Result> {
    const transaction = (
      this.#database as Partial<RemoteSyncPersistenceDatabase>
    ).transaction;
    if (typeof transaction !== 'function') {
      throw new Error(
        'Remote Sync persistence requires an active APP Database transaction',
      );
    }
    return transaction.call(this.#database, operation);
  }
}

function contributionKey(
  kind: SyncPersistenceContributionKind,
  name: string,
): string {
  return `${kind}:${name}`;
}

function genericResult(
  kind: SyncPersistenceOccurrenceResult['kind'],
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
    revision: digest({
      kind,
      occurrenceType,
      occurrenceId,
      state,
      durableState,
    }),
  };
}

async function runAsyncSyncPersistenceOperation<Result>(
  operation:
    import('../contracts/sync-persistence.js').SyncPersistenceOperation,
  execute: () => Promise<Result>,
): Promise<Result> {
  try {
    return await execute();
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

function remoteSyncRunInspection(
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

function remoteSyncRunClaim(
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

async function advancePostgresSyncProcess(
  database: SyncDatabase,
  input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
): Promise<SyncPersistenceOccurrenceResult> {
  const storage = getSelectedSyncStorageCapabilities(database).syncOccurrence;
  await storage.lock({ syncRunId: input.syncRunId });
  const loaded = await storage.load({ syncRunId: input.syncRunId });
  const run = loaded.kind === 'FOUND' ? loaded.value : undefined;
  assertEngineSyncRunLease({
    syncRunId: input.syncRunId,
    phase: run?.phase,
    leaseOwner: run?.leaseOwner,
    leaseExpiresAt: run?.leaseExpiresAt,
    completedAt: run?.completedAt,
    expectedLeaseOwner: input.leaseOwner,
    ...(input.leaseFenceAt === undefined
      ? {}
      : { leaseFenceAt: input.leaseFenceAt }),
  });
  if (run === undefined) {
    throw new SyncPersistenceCommandError(
      'INVALID_PHASE',
      `Sync Run ${input.syncRunId} was not found`,
    );
  }
  const pollingComplete = input.phase === 'RECONCILING'
    ? await getSelectedSyncStorageCapabilities(database)
      .pollingReconciliation.isCompleteForPhase({
        pollingRunId: input.pollingRunId ?? '',
        syncRunId: input.syncRunId,
      })
    : false;
  const reconciliationComplete = input.phase === 'ACTIONS_READY' &&
    input.pollingRunId !== undefined &&
    input.reconciliationRunId !== undefined
    ? await getSelectedSyncStorageCapabilities(database)
      .pollingReconciliation.isReconciliationCompleteForPhase({
        pollingRunId: input.pollingRunId,
        syncRunId: input.syncRunId,
        reconciliationRunId: input.reconciliationRunId,
      })
    : false;
  assertEngineSyncOccurrenceTransition({
    syncRunId: input.syncRunId,
    currentPhase: run.phase,
    requestedPhase: input.phase,
    pollingComplete,
    reconciliationComplete,
  });
  const claimed = await storage.claimPhase({
    syncRunId: input.syncRunId,
    leaseOwner: input.leaseOwner,
    leaseFenceAt: input.leaseFenceAt ?? null,
    phase: input.phase,
  });
  if (claimed.kind === 'CONFLICT') {
    throw new SyncPersistenceCommandError(
      input.leaseFenceAt === undefined ? 'INVALID_PHASE' : 'LEASE_LOST',
      `Sync Run ${input.syncRunId} has no active lease for ` +
        input.leaseOwner,
    );
  }
  return genericResult(
    'SET_SYNC_PROCESS_PHASE',
    'SYNC_RUN',
    input.syncRunId,
    input.phase,
    input,
  );
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

async function requireScheduleStorage(
  database: SyncDatabase,
  processName: string,
): Promise<SyncScheduleStorageSnapshot> {
  const loaded =
    await getSelectedSyncStorageCapabilities(database).schedule.load({
      processName,
    });
  if (loaded.kind === 'MISSING') {
    throw new Error(`Sync Schedule ${processName} was not found`);
  }
  return loaded.value;
}

async function requireOptionalScheduleStorage(
  database: SyncDatabase,
  processName: string,
): Promise<SyncScheduleStorageSnapshot | undefined> {
  const loaded =
    await getSelectedSyncStorageCapabilities(database).schedule.load({
      processName,
    });
  return loaded.kind === 'MISSING' ? undefined : loaded.value;
}

function buildProposal(
  record: SyncBootstrapReport['records'][number],
  evidence: Record<string, unknown>,
  logs: readonly {
    systemId: string;
    externalId: string;
    transferProjection: Readonly<Record<string, unknown>>;
  }[],
  sourceSystemId: string,
  targetSystemId: string,
): Record<string, unknown> {
  if (record.outcome === 'UNMANAGED') {
    return {
      kind: 'CLASSIFY_TARGET',
      classification: 'UNMANAGED',
      systemRecordId: record.externalId,
      stale: true,
      staleLabel: 'LAST_OBSERVED_CANDIDATE_EVIDENCE',
    };
  }
  if (record.outcome === 'PLANNED_CREATE') {
    const source = logs.find(({ systemId, externalId }) =>
      systemId === sourceSystemId && externalId === record.externalId
    );
    return {
      kind: 'CREATE',
      sourceSystemRecordId: record.externalId,
      payload: source === undefined
        ? {}
        : source.transferProjection,
    };
  }
  const candidates = evidence.candidates as Array<{
    systemId: string;
    systemRecordId: string;
  }>;
  const sourceCandidates = candidates
    .filter(({ systemId }) => systemId === sourceSystemId)
    .map(({ systemRecordId }) => systemRecordId);
  const targetCandidates = candidates
    .filter(({ systemId }) => systemId === targetSystemId)
    .map(({ systemRecordId }) => systemRecordId);
  const isSource = record.systemId === sourceSystemId;
  const sourceRecordId = isSource ? record.externalId : sourceCandidates[0];
  const source = logs.find(({ systemId, externalId }) =>
    systemId === sourceSystemId && externalId === sourceRecordId
  );
  return {
    kind: record.outcome === 'AUTO_MATCH'
      ? 'APPROVE_MAPPING'
      : 'REVIEW_MAPPING',
    sourceSystemRecordId: sourceRecordId,
    targetSystemRecordId: isSource
      ? targetCandidates[0]
      : record.externalId,
    candidateSystemRecordIds: isSource ? targetCandidates : sourceCandidates,
    mappingKey: 'System Record ID',
    payload: source === undefined
      ? {}
      : source.transferProjection,
  };
}

function parseJsonValue(
  value: string | unknown,
  description: string,
): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch (error) {
    throw new SyncPersistenceCommandError(
      'CORRUPT_STATE',
      `${description} contains malformed JSON`,
      { cause: error },
    );
  }
}

function parseJsonObject(
  value: string | Record<string, unknown> | unknown,
  description: string,
): Record<string, unknown> {
  const parsed = parseJsonValue(value, description);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new SyncPersistenceCommandError(
      'CORRUPT_STATE',
      `${description} is not a JSON object`,
    );
  }
  return parsed as Record<string, unknown>;
}

function assertTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
  } catch (error) {
    throw new Error(`Invalid IANA time zone "${timeZone}"`, { cause: error });
  }
}


function errorMessage(error: unknown): string {
  if (error instanceof SyncStorageOperationError) {
    return error.cause instanceof Error
      ? error.cause.message
      : String(error.cause ?? error);
  }
  return error instanceof Error ? error.message : String(error);
}

function isIterator(
  value: unknown,
): value is AsyncIterator<
  SyncPersistenceContributionEffect,
  SyncPersistenceContributionOutcome | Promise<SyncPersistenceContributionOutcome>,
  SyncPersistenceOccurrenceResult
    | SyncPersistenceDesireObservationResult
    | SyncPersistenceAbsentProjectionsResult
> {
  return typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<AsyncIterator<unknown>>).next === 'function';
}

export type PostgresSyncPersistence =
  AsyncPersistenceModule<SyncPersistenceModule>;

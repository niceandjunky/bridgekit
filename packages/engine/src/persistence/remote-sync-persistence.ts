// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { validateActionDependencies } from '../contracts/action-dependency.js';
import {
  EntityPersistenceRegistry,
  emptyAsyncEntityPersistenceContribution,
  type AsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import {
  compareSourceVersions,
  parseObservationMetadata,
  sourceVersionFromObservation,
  type DesireActionIdentity,
  type DesireObservation,
  type DesireObservationResult,
} from '../contracts/desire-generation.js';
import {
  isSyncPersistenceContributionRegistration,
  SyncPersistenceCommandError,
  type AcquirePollingInput,
  type BeginSyncBootstrapCommand,
  type CompleteSyncBootstrapCommand,
  type CompleteSyncTriggerProcessingInput,
  type DisableSyncScheduleInput,
  type EnableSyncScheduleInput,
  type FailSyncBootstrapCommand,
  type ImmediateSyncBootstrapCommand,
  type InspectSyncBootstrapInput,
  type InspectSyncScheduleInput,
  type ManualSyncRunRequest,
  type PersistedSyncBootstrapRun,
  type PersistedSyncBootstrapSnapshots,
  type PersistedSyncLog,
  type PollingEntityRegistration,
  type PollingRecord,
  type PollingSystemRegistration,
  type ReconciliationContributionEvidence,
  type ReconciliationDesiredProjection,
  type ReconciliationMappingUpdate,
  type ReconciliationState,
  type RefreshSyncBootstrapCommand,
  type ResolvedSyncBootstrapOperatorCommand,
  type RequestManualSyncRunInput,
  type SyncBootstrapActivationContribution,
  type SyncBootstrapInspectionReviewCase,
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
  type UpdateSyncScheduleRecurrenceInput,
  updateSyncScheduleRecurrenceInputSchema,
} from '../contracts/sync-persistence.js';
import {
  selectEngineSupersededMappingIds,
} from './engine-identity-state.js';
import { nextOccurrence } from '../sync/schedule.js';
import {
  bootstrapProposalRecordKey,
} from '../sync/bootstrap-proposal-acceptance.js';
import {
  decodeBootstrapProposalAcceptanceEvidence,
  type BootstrapProposalOutcomeRow,
  type BootstrapProposalReviewCaseRow,
} from './bootstrap-proposal-acceptance-storage.js';
import { normalizeRemoteTimestamp } from './remote-values.js';
import {
  acquireEnginePolling,
  assertEnginePersistedPollingEvidence,
  assertEnginePollingEvidence,
  assertEngineReconciliationContributionEvidence,
  assertEngineSyncBootstrapEvidence,
  assertEngineSyncBootstrapStart,
  assertEngineSyncBootstrapCurrent,
  assertEngineSyncBootstrapPhase,
  assertEngineSyncBootstrapRefreshEvidence,
  assertEngineSyncBootstrapReport,
  assertEngineSyncBootstrapReviewable,
  assertEngineSyncBootstrapRevision,
  assertEngineSyncOccurrenceTransition,
  assertEngineSyncRunLease,
  assertEngineSyncProcessContributionEvidence,
  engineBootstrapReviewEvidenceMatches,
  engineManualSyncRunOccurrenceAt,
  engineManualSyncRunRejection,
  engineSyncReconciliationPollingEvidenceRevision,
  engineSyncBootstrapRequired,
  evaluateEngineSyncBootstrapActivation,
  executeAsyncEngineSyncReconciliationHandoff,
  normalizeEngineSyncBootstrapReview,
  planEngineSyncReconciliationHandoff,
  planEngineSyncReconciliationHandoffFailure,
  planEngineSyncBootstrapProposalAcceptance,
  planEngineSyncOccurrenceIdentity,
  planEngineSyncScheduleIntent,
  resolveEngineSyncBootstrapOperatorCommand,
  resolveEngineSyncBootstrapScheduleRestoration,
} from './engine-sync-lifecycle.js';
import type { SyncScheduleRegistration } from '../contracts/sync-schedule.js';
import type {
  AsyncPersistenceModule,
  CompleteSyncClaimCommand,
  SetSyncProcessPhaseCommand,
  SyncPersistenceContributionsProvider,
} from './app-persistence-contract.js';
import {
  completeProcessedTrigger,
  type CurrentDesireActionLink,
} from './engine-tar.js';
import type {
  RemoteSyncPersistenceDatabase,
} from './remote-app-persistence-execution-contract.js';
import {
  remoteSyncStatements,
  type RemoteSyncPersistenceReadStatement,
  type RemoteSyncPersistenceWriteStatement,
} from './remote-sync-persistence-statements.js';

type SyncDatabase = RemoteSyncPersistenceDatabase;

type Row = Record<string, unknown>;

interface ScheduleRow extends Row {
  process_name: string;
  source_system: string;
  event_type: string;
  bootstrap_policy: 'none' | 'required-once';
  recurrence: string;
  time_zone: string;
  enabled: number | boolean;
  next_due_at: string | Date;
  last_occurrence_at: string | Date | null;
  active_run_id: string | null;
  bootstrap_was_enabled: number | boolean | null;
  revision: number;
}

interface BootstrapRunRow extends Row {
  id: string;
  process_name: string;
  status: PersistedSyncBootstrapRun['status'];
  sync_run_id: string;
  started_at: string | Date;
  completed_at: string | Date | null;
  error_message: string | null;
  source_system_id: string;
  target_system_id: string | null;
  source_polling_run_id: string | null;
  target_polling_run_id: string | null;
  schedule_was_enabled: number | boolean | null;
  delivery_status: 'PENDING' | 'SUCCESS' | 'FAILED';
  report: string | Record<string, unknown> | null;
}

interface BootstrapReviewDecisionRow extends Row {
  system_id: string;
  external_id: string;
  evidence: string | Record<string, unknown>;
  proposal: string | Record<string, unknown>;
  decision: string | null;
  decision_reason: string | null;
  reviewer: string | null;
  decided_at: string | Date | null;
  approved_source_polling_run_id: string | null;
  approved_target_polling_run_id: string | null;
  approval_valid: number | boolean;
}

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
      const current = await requireOne<ScheduleRow>(
        database,
        remoteSyncStatements.lockSyncSchedule,
        [processName],
        `Sync Schedule ${processName} was not found`,
      );
      const required = await this.bootstrapRequired(database, processName);
      const intent = planEngineSyncScheduleIntent({
        bootstrapRequired: required,
        currentEnabled: booleanValue(current.enabled),
        storedBootstrapIntent: current.bootstrap_was_enabled === null
          ? null
          : booleanValue(current.bootstrap_was_enabled),
        requestedEnabled: enabled,
      });
      await execute(database, remoteSyncStatements.updateSyncSchedulesSetBootstrapWasEnabledByProcessName, [
        intent.bootstrapWasEnabled === null
          ? null
          : Number(intent.bootstrapWasEnabled),
        Number(intent.enabled),
        intent.revisionIncrement,
        processName,
      ]);
      if (enabled && current.active_run_id === null) {
        const recurrence = parseJsonObject(
          current.recurrence,
          'schedule recurrence',
        ) as SyncScheduleRegistration['recurrence'];
        await execute(database, remoteSyncStatements.updateSyncSchedulesSetNextDueAtByProcessName, [
          nextOccurrence(recurrence, current.time_zone, now).toISOString(),
          processName,
        ]);
      }
      return scheduleRegistration(
        await this.requireScheduleIn(database, processName),
      );
    });
  }

  public async updateSyncScheduleRecurrence(
    input: UpdateSyncScheduleRecurrenceInput,
  ): Promise<SyncScheduleInspection> {
    const command = updateSyncScheduleRecurrenceInputSchema.parse(input);
    assertTimeZone(command.timeZone);
    const now = command.now ?? new Date();
    return this.transaction(async (database) => {
      const row = await requireOne<ScheduleRow>(
        database,
        remoteSyncStatements.lockSyncSchedule,
        [command.processName],
        `Sync Schedule ${command.processName} was not found`,
      );
      if (scheduleRevision(row) !== command.expectedRevision) {
        throw new SyncPersistenceCommandError(
          'STALE_REVISION',
          `Sync Schedule ${command.processName} has a stale revision`,
        );
      }
      if (
        row.recurrence === JSON.stringify(command.recurrence) &&
        row.time_zone === command.timeZone
      ) {
        return this.scheduleInspection(row, now);
      }
      await execute(database, remoteSyncStatements.updateSyncSchedulesSetRecurrenceByProcessName, [
        JSON.stringify(command.recurrence),
        command.timeZone,
        nextOccurrence(command.recurrence, command.timeZone, now).toISOString(),
        command.processName,
      ]);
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
      const schedule = await selectOne<ScheduleRow>(
        database,
        remoteSyncStatements.lockSyncSchedule,
        [input.processName],
      );
      const occurrenceAt = engineManualSyncRunOccurrenceAt(input);
      const existing = schedule === undefined
        ? undefined
        : await selectOne<{ id: string }>(
        database,
        remoteSyncStatements.selectSyncRunsByProcessNameAndScheduledOccurrenceAt,
        [input.processName, occurrenceAt],
      );
      const rejection = engineManualSyncRunRejection({
        scheduleRegistered: schedule !== undefined,
        bootstrapRequired: schedule === undefined
          ? false
          : await this.bootstrapRequired(database, input.processName),
        enabled: schedule === undefined
          ? false
          : booleanValue(schedule.enabled),
        activeRunId: schedule?.active_run_id ?? undefined,
        existingRunId: existing?.id,
      });
      if (rejection !== undefined) {
        return rejectedRun(input.processName, rejection, {
          ...(rejection !== 'ACTIVE_RUN' ||
              schedule?.active_run_id === null ||
              schedule?.active_run_id === undefined
            ? {}
            : { activeRunId: schedule.active_run_id }),
          ...(rejection !== 'OCCURRENCE_EXISTS' || existing === undefined
            ? {}
            : { existingRunId: existing.id }),
        });
      }
      if (schedule === undefined) {
        throw new Error('Manual Sync Schedule state was unexpectedly missing');
      }
      const runId = randomUUID();
      const triggerId = randomUUID();
      const identity = planEngineSyncOccurrenceIdentity({
        processName: input.processName,
        scheduledOccurrenceAt: occurrenceAt,
        sourceKind: 'manual',
      });
      await execute(database, remoteSyncStatements.insertTriggers, [
        triggerId,
        schedule.source_system,
        schedule.event_type,
        identity.sourceId,
        JSON.stringify(identity.rawPayload),
        `${triggerId}#trigger`,
      ]);
      await execute(database, remoteSyncStatements.insertSyncRuns, [runId, input.processName, occurrenceAt, triggerId]);
      await execute(database, remoteSyncStatements.updateSyncSchedulesSetActiveRunIdByProcessName, [runId, input.processName]);
      return {
        accepted: true,
        status: 'ACCEPTED',
        processName: input.processName,
        runId,
        triggerId,
        scheduledOccurrenceAt: occurrenceAt,
      };
    });
  }

  public async resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): Promise<string | undefined> {
    return this.#database.identity.resolveCanonicalIdentity({
      entityId,
      systemId,
      externalId,
    });
  }

  public async observeDesire(
    observation: DesireObservation,
  ): Promise<SyncPersistenceDesireObservationResult> {
    const result = await this.recordDesireObservation(observation);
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
        ) => {
          const id = `${transactionId}:${actionIndex}`;
          await execute(database, remoteSyncStatements.upsertSyncAction, [
            id,
            transactionId,
            actionIndex,
            targetSystem,
            stringifyJson(transformedPayload),
            `${transactionId}#${actionIndex}#action`,
            operation,
            targetId ?? null,
            mappingIntent === undefined
              ? null
              : stringifyJson(mappingIntent),
            dependencyActionIndexes === undefined
              ? null
              : JSON.stringify(dependencyActionIndexes),
          ]);
          return id;
        },
        replaceTriggerMapping: (mapping) =>
          database.identity.replaceMapping(mapping),
        linkActionToDesire: (identity) =>
          this.linkActionToDesireIn(database, identity),
        linkActionToCurrentDesire: (
          link,
        ) => this.linkActionToCurrentDesireIn(
          database,
          link,
        ),
        completeTriggerLifecycle: (transactionId) =>
          this.completeSyncProcessIn(database, transactionId),
        updateTriggerStatus: async (transactionId) => {
          await execute(
            database,
            remoteSyncStatements.completeBootstrapActivationTrigger,
            [transactionId],
          );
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
    return acquireEnginePolling(input, {
      getCompletedPollingRun: (systemId, entityId, syncRunId) =>
        this.getCompletedPollingRun(systemId, entityId, syncRunId),
      listPollingEvidence: (pollingRunId) =>
        selectAll(
          this.#database,
          remoteSyncStatements.selectPollingEvidenceByPollingRunId,
          [pollingRunId],
        ),
      ensurePollingEntities: (system, entity) =>
        this.ensurePollingEntities(system, entity),
      beginPollingRun: async (pollingRunId, systemId, entityId) => {
        await execute(
          this.#database,
          remoteSyncStatements.insertPollingRunsOnConflict,
          [pollingRunId, systemId, entityId],
        );
        await requireOne(
          this.#database,
          remoteSyncStatements.selectPollingRunsByIdAndSystemId,
          [pollingRunId, systemId, entityId],
          `Poll Run ${pollingRunId} cannot be resumed`,
        );
      },
      completePollingRun: async (
        pollingRunId,
        systemId,
        entityId,
        syncRunId,
        records,
        options,
      ) => {
        return this.transaction(async (database) => {
          await requireOne(
            database,
            remoteSyncStatements.selectPollingRunsByIdAndSystemIdForUpdate,
            [pollingRunId, systemId, entityId],
            `Poll Run ${pollingRunId} cannot publish its snapshot`,
          );
          const existing = await selectOne<{ id: string }>(
            database,
            remoteSyncStatements.selectPublishedPollingRunForSync,
            [systemId, entityId, syncRunId],
          );
          if (existing !== undefined) return existing.id;
          await this.publishPollingRun(
            database,
            {
              ...input,
              pollingRunId,
              system: { ...input.system, id: systemId },
              entity: { ...input.entity, id: entityId },
              syncRunId,
              ...(options === undefined
                ? {}
                : { preserveMappings: options.preserveMappings }),
            },
            records,
          );
          return pollingRunId;
        });
      },
      failPollingRun: async (pollingRunId, message) => {
        await execute(
          this.#database,
          remoteSyncStatements.updatePollingRunsSetStatusById,
          [message, pollingRunId],
        );
      },
      pollingResult: (kind, pollingRunId) =>
        this.pollingResult(kind, pollingRunId),
    });
  }

  public async getSyncProcessContributionEvidence(
    transactionId: string,
  ): Promise<SyncProcessContributionEvidence> {
    const row = await requireOne<{ raw_payload: string }>(
      this.#database,
      remoteSyncStatements.selectSyncProcessPayload,
      [transactionId],
      `Sync Process occurrence ${transactionId} was not found`,
      'CORRUPT_STATE',
    );
    const payload = parseJsonObject(row.raw_payload, 'Sync Process payload');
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
    const row = await requireOne<{
      status: string;
      matched_count: number;
      unmapped_count: number;
      pending_manual_review_count: number;
      policy_satisfied: number | boolean | null;
    }>(
      database,
      remoteSyncStatements.selectReconciliationRunsById,
      [reconciliationRunId],
      `Reconciliation occurrence ${reconciliationRunId} was not complete`,
      'CORRUPT_STATE',
    );
    if (row.status !== 'SUCCESS' && row.status !== 'PARTIAL') {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Reconciliation occurrence ${reconciliationRunId} was not complete`,
      );
    }
    return {
      reconciliationRunId,
      state: row.status,
      matchedCount: row.matched_count,
      unmappedCount: row.unmapped_count,
      pendingManualReviewCount: row.pending_manual_review_count,
      policySatisfied: booleanValue(row.policy_satisfied),
    };
  }

  public async getLatestBootstrapRun(
    processName: string,
  ): Promise<PersistedSyncBootstrapRun | undefined> {
    const row = await selectOne<{
      id: string;
      sync_run_id: string;
      status: PersistedSyncBootstrapRun['status'];
    }>(
      this.#database,
      remoteSyncStatements.selectLatestBootstrapSummary,
      [processName],
    );
    return row === undefined
      ? undefined
      : { id: row.id, syncRunId: row.sync_run_id, status: row.status };
  }

  public async getBootstrapSnapshots(
    bootstrapRunId: string,
  ): Promise<PersistedSyncBootstrapSnapshots | undefined> {
    const row = await selectOne<{
      source_polling_run_id: string | null;
      target_polling_run_id: string | null;
    }>(
      this.#database,
      remoteSyncStatements.selectBootstrapSnapshots,
      [bootstrapRunId],
    );
    return row === undefined
      ? undefined
      : {
          sourcePollingRunId: row.source_polling_run_id!,
          targetPollingRunId: row.target_polling_run_id!,
        };
  }

  public isBootstrapRequired(processName: string): Promise<boolean> {
    return this.bootstrapRequired(this.#database, processName);
  }

  public async getCompletedPollingRun(
    systemId: string,
    entityId: string,
    syncRunId: string,
  ): Promise<{ pollingRunId: string; recordCount: number } | undefined> {
    const row = await selectOne<{ id: string; record_count: number }>(
      this.#database,
      remoteSyncStatements.selectCompletedPollingRunSummary,
      [systemId, entityId, syncRunId],
    );
    return row === undefined
      ? undefined
      : { pollingRunId: row.id, recordCount: row.record_count };
  }

  public async getLatestCompletePollingRunId(
    systemId: string,
    entityId: string,
  ): Promise<string | undefined> {
    const row = await selectOne<{ id: string }>(
      this.#database,
      remoteSyncStatements.selectLatestCompletePollingRun,
      [systemId, entityId],
    );
    return row?.id;
  }

  public async listLatestSyncLogs(
    systemId: string,
    entityId: string,
  ): Promise<PersistedSyncLog[]> {
    return selectAll<PersistedSyncLog>(
      this.#database,
      remoteSyncStatements.selectLatestSyncLogs,
      [systemId, entityId],
    );
  }

  public listSyncLogsForPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): Promise<PersistedSyncLog[]> {
    return selectAll<PersistedSyncLog>(
      this.#database,
      remoteSyncStatements.selectSyncLogsForPollingRun,
      [pollingRunId, systemId, entityId],
    );
  }

  public async findReconciliationIdentity(
    entityId: string,
    log: PersistedSyncLog,
    state: ReconciliationState | 'ACTIVE' | 'ARCHIVED',
  ): Promise<string | undefined> {
    const parameters: unknown[] = [entityId, log.system_id, log.external_id];
    const operation = state === 'ACTIVE'
      ? remoteSyncStatements.selectActiveReconciliationMapping
      : remoteSyncStatements.selectSpecificReconciliationMapping;
    if (state !== 'ACTIVE') parameters.push(state);
    const row = await selectOne<{ internal_id: string }>(
      this.#database,
      operation,
      parameters,
    );
    return row?.internal_id;
  }

  public async countExclusiveMappingViolations(entityId: string): Promise<number> {
    const row = await requireOne<{ count: number | string }>(
      this.#database,
      remoteSyncStatements.selectMappingsByEntityId,
      [entityId],
      `Unable to count mapping violations for ${entityId}`,
    );
    return Number(row.count);
  }

  public async hasOtherMappedExternalRecord(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): Promise<boolean> {
    return (await selectOne(
      this.#database,
      remoteSyncStatements.selectOtherMappedExternalRecord,
      [entityId, log.system_id, internalId, log.external_id],
    )) !== undefined;
  }

  public async hasActiveSyncMapping(
    entityId: string,
    internalId: string,
  ): Promise<boolean> {
    return (await selectOne(
      this.#database,
      remoteSyncStatements.selectActiveIdentityMapping,
      [entityId, internalId],
    )) !== undefined;
  }

  public async isActionEligibleForDelivery(actionId: string): Promise<boolean> {
    const action = await selectOne<{
      desire_entity_id: string | null;
      desire_source_system_id: string | null;
      desire_source_external_id: string | null;
      desire_target_system_id: string | null;
      desire_generation: number | null;
      status: string;
      delivery_phase: string;
    }>(
      this.#database,
      remoteSyncStatements.selectActionsById,
      [actionId],
    );
    if (action === undefined) return false;
    if (
      action.desire_entity_id === null ||
      action.desire_source_system_id === null ||
      action.desire_source_external_id === null ||
      action.desire_target_system_id === null ||
      action.desire_generation === null
    ) return true;
    const current = await selectOne<{ generation: number }>(
      this.#database,
      remoteSyncStatements.selectDesireObservationsByEntityIdAndSourceSystemId,
      [
        action.desire_entity_id,
        action.desire_source_system_id,
        action.desire_source_external_id,
        action.desire_target_system_id,
      ],
    );
    if (
      current !== undefined &&
      current.generation !== action.desire_generation
    ) {
      if (
        action.status === 'PROCESSING' ||
        action.delivery_phase === 'MAPPING_PERSISTENCE'
      ) return true;
      const latest = await selectOne<{ ambiguous: number | boolean }>(
        this.#database,
        remoteSyncStatements.selectActionDeliveryAttemptsByActionId,
        [actionId],
      );
      return booleanValue(latest?.ambiguous);
    }
    return (await selectOne(
      this.#database,
      remoteSyncStatements.selectActionsByDesireEntityIdAndDesireSourceSystemId,
      [
        action.desire_entity_id,
        action.desire_source_system_id,
        action.desire_source_external_id,
        action.desire_target_system_id,
        action.desire_generation,
      ],
    )) === undefined;
  }

  public async updateDeliveryStatus(transactionId: string): Promise<void> {
    await this.transaction(async (database) => {
      await selectAll(
        database,
        remoteSyncStatements.selectActionsByTransactionIdForUpdate,
        [transactionId],
      );
      const result = await selectOne<{
        total: number | string;
        success: number | string;
        failed: number | string;
      }>(
        database,
        remoteSyncStatements.selectActionsByTransactionId,
        [transactionId],
      );
      if (result !== undefined && Number(result.total) > 0) {
        const allSuccess = Number(result.success) === Number(result.total);
        const anyFailed = Number(result.failed) > 0;
        const status = allSuccess
          ? 'SUCCESS'
          : anyFailed
            ? 'FAILED'
            : 'PENDING';
        await execute(database, remoteSyncStatements.updateBootstrapDeliveryStatus, [status, transactionId]);
      }
      const trigger = await selectOne<{
        trigger_status: string;
        action_count: number | string;
        pending: number | string;
      }>(
        database,
        remoteSyncStatements.selectTriggerDeliverySummary,
        [transactionId],
      );
      if (trigger !== undefined && Number(trigger.pending ?? 0) === 0) {
        await execute(database, remoteSyncStatements.updateTriggerStatusFromActionResult, [trigger.trigger_status, transactionId]);
      }
      const syncRun = await selectOne<{ id: string }>(
        database,
        remoteSyncStatements.selectSyncRunsByTriggerIdAndPhase,
        [transactionId],
      );
      if (syncRun !== undefined) {
        const aggregate = await selectOne<{
          has_review: number | boolean;
          has_incomplete_action: number | boolean;
        }>(
          database,
          remoteSyncStatements.selectSyncLogsBySyncRunIdAndTransactionId,
          [syncRun.id, transactionId],
        );
        await execute(database, remoteSyncStatements.updateSyncRunsSetPhaseById, [
          booleanValue(aggregate?.has_review) ||
          booleanValue(aggregate?.has_incomplete_action)
            ? 'PARTIAL'
            : 'COMPLETE',
          syncRun.id,
        ]);
      }
    });
  }

  public async lockSyncSchedule(processName: string): Promise<void> {
    await selectOne(
      this.#database,
      remoteSyncStatements.lockSyncSchedulePresence,
      [processName],
    );
  }

  public async advanceSyncProcess(
    input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
  ): Promise<SyncPersistenceOccurrenceResult> {
    return this.transaction((database) =>
      advancePostgresSyncProcess(database, input),
    );
  }

  public async completeSyncClaim(
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): Promise<SyncPersistenceOccurrenceResult> {
    let snapshot:
      | Parameters<typeof planEngineSyncReconciliationHandoff>[1]
      | undefined;
    try {
      return await this.transaction(async (database) => {
        snapshot = await this.reconciliationHandoffSnapshot(database, input);
        const plan = planEngineSyncReconciliationHandoff(input, snapshot);
        return executeAsyncEngineSyncReconciliationHandoff(plan, {
          advanceSyncProcess: (advance) =>
            advancePostgresSyncProcess(database, advance),
          beginReconciliation: async (begin) => {
            await execute(
              database,
              remoteSyncStatements.insertReconciliationRuns,
              [
                begin.reconciliationRunId,
                begin.sourceSystemId,
                begin.targetSystemId,
                begin.entityId,
              ],
            );
          },
          completeReconciliation: (complete) =>
            this.completeReconciliation(complete, database),
          reconciliationEvidence: (reconciliationRunId) =>
            this.reconciliationContributionEvidenceIn(
              database,
              reconciliationRunId,
            ),
          pollingEvidenceRevision: async () =>
            engineSyncReconciliationPollingEvidenceRevision(
              await this.reconciliationHandoffSnapshot(database, input),
            ),
        });
      });
    } catch (error) {
      if (snapshot !== undefined) {
        const failure = planEngineSyncReconciliationHandoffFailure({
          command: input,
          snapshot,
          error,
        });
        if (failure !== undefined) {
          try {
            await this.transaction(async (database) => {
              if (failure.pollingRunId !== undefined) {
                await execute(
                  database,
                  remoteSyncStatements.updatePollingRunsSetStatusById,
                  [failure.message, failure.pollingRunId],
                );
              }
              await execute(
                database,
                remoteSyncStatements.failIncompleteReconciliationRun,
                [
                  input.reconciliationRunId,
                  input.sourceSystemId,
                  input.targetSystemId,
                  input.entityId,
                  failure.message,
                ],
              );
            });
          } catch (loggingError) {
            const loggingMessage = errorMessage(loggingError);
            throw new Error(
              `${failure.message}; reconciliation failure logging failed: ` +
                loggingMessage,
              { cause: loggingError },
            );
          }
        }
      }
      throw error;
    }
  }

  private async reconciliationHandoffSnapshot(
    database: SyncDatabase,
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): Promise<Parameters<typeof planEngineSyncReconciliationHandoff>[1]> {
    const run = await database.syncLifecycle.loadRunForUpdate(input.syncRunId);
    const polling = await selectOne<{
      id: string;
      status: string;
      record_count: number | string;
      sync_run_id: string | null;
      system_id: string;
      entity_id: string;
    }>(
      database,
      remoteSyncStatements.selectPollingRunForHandoff,
      [
        input.pollingRunId,
        input.syncRunId,
        input.sourceSystemId,
        input.entityId,
      ],
    );
    const current = await selectOne<{ id: string }>(
      database,
      remoteSyncStatements.selectCurrentPollingRunForReconciliation,
      [input.syncRunId, input.sourceSystemId, input.entityId],
    );
    const persisted = await selectAll<{
      id: string;
      system_id: string;
      entity_id: string;
      external_id: string;
      sync_run_id: string;
      polling_run_id: string;
    }>(
      database,
      remoteSyncStatements.selectPollingEvidenceByPollingRunIdForUpdate,
      [input.pollingRunId],
    );
    return {
      run: run === undefined
        ? undefined
        : {
            phase: run.phase,
            lease_owner: run.lease_owner,
            lease_expires_at:
              run.lease_expires_at === null ||
              run.lease_expires_at === undefined
                ? run.lease_expires_at
                : timestamp(run.lease_expires_at),
            completed_at:
              run.completed_at === null ||
              run.completed_at === undefined
                ? run.completed_at
                : timestamp(run.completed_at),
          },
      currentPollingRunId: current?.id,
      polling: polling === undefined
        ? undefined
        : {
            ...polling,
            record_count: Number(polling.record_count),
          },
      pollingEvidence: persisted,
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
    return this.#database.identity.loadMappedTargetState({
      entityId,
      internalId,
      targetSystemId,
    });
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
    const inspection = persistenceCommand.kind === 'REFRESH_BOOTSTRAP'
      ? await this.refreshBootstrapIn(persistenceCommand)
      : await this.executeBootstrap(persistenceCommand);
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
    const run = await selectOne<BootstrapRunRow>(
      database,
      input.bootstrapRunId === undefined
        ? remoteSyncStatements.selectLatestBootstrapRun
        : remoteSyncStatements.selectBootstrapRunById,
      [input.bootstrapRunId ?? input.processName],
    );
    if (run === undefined) {
      throw new Error(
        input.bootstrapRunId === undefined
          ? `No ${input.processName} Sync Bootstrap run exists`
          : `Sync Bootstrap run ${input.bootstrapRunId} was not found`,
      );
    }
    if (run.process_name !== input.processName) {
      throw new Error(
        `Sync Bootstrap run ${run.id} belongs to ${run.process_name}, ` +
          `not ${input.processName}`,
      );
    }
    const reviewRows = await selectAll<{
      id: string;
      bootstrap_run_id: string;
      system_id: string;
      external_id: string;
      reason: string;
      outcome: string | null;
      state: 'OPEN' | 'RESOLVED';
      candidate_ids: string | string[];
      snapshot_status: string;
      proposal: string | Record<string, unknown>;
    }>(
      database,
      remoteSyncStatements.selectBootstrapInspectionReviewCases,
      [run.id],
    );
    const cases = reviewRows.flatMap((
      review,
    ): SyncBootstrapInspectionReviewCase[] => {
      if (review.snapshot_status !== 'CURRENT') {
        return [];
      }
      const proposal = parseJsonObject(review.proposal, 'bootstrap proposal');
      const candidates = parseJsonValue(review.candidate_ids, 'candidate IDs');
      if (
        typeof proposal.kind !== 'string' ||
        !Array.isArray(candidates) ||
        !candidates.every((id) => typeof id === 'string')
      ) {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Sync Bootstrap review case ${review.id} has malformed proposal data`,
        );
      }
      return [{
        caseId: review.id,
        bootstrapRunId: review.bootstrap_run_id,
        systemId: review.system_id,
        externalId: review.external_id,
        reason: review.reason,
        outcome: review.outcome ?? undefined,
        state: review.state,
        candidateRecordIds: candidates,
        snapshotStatus: 'CURRENT',
        proposalKind: proposal.kind,
      }];
    });
    const schedule = await selectOne<{
      enabled: number | boolean;
      next_due_at: string | Date;
    }>(
      database,
      remoteSyncStatements.selectScheduleInspectionState,
      [input.processName],
    );
    const activation = await selectOne<{
      id: string;
      action_count: number | string;
      pending_count: number | string;
      processing_count: number | string;
      success_count: number | string;
      failed_count: number | string;
    }>(
      database,
      remoteSyncStatements.selectBootstrapActivationActionCounts,
      [run.id],
    );
    return {
      revision: digest({ run, reviewRows, schedule, activation }),
      bootstrapRunId: run.id,
      processName: run.process_name,
      phase: run.status,
      syncRunId: run.sync_run_id,
      startedAt: timestamp(run.started_at),
      completedAt: run.completed_at === null
        ? undefined
        : timestamp(run.completed_at),
      errorMessage: run.error_message ?? undefined,
      sourceSystemId: run.source_system_id,
      targetSystemId: run.target_system_id ?? undefined,
      sourceSnapshotId: run.source_polling_run_id ?? undefined,
      targetSnapshotId: run.target_polling_run_id ?? undefined,
      ...(activation === undefined
        ? {}
        : {
            deliveryStatus: run.delivery_status,
            triggerId: activation.id,
            actionCount: Number(activation.action_count),
            actionCounts: {
              pending: Number(activation.pending_count),
              processing: Number(activation.processing_count),
              success: Number(activation.success_count),
              failed: Number(activation.failed_count),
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
          : booleanValue(schedule.enabled),
        nextDueAt: schedule === undefined
          ? undefined
          : timestamp(schedule.next_due_at),
        wasEnabledBeforeBootstrap: run.schedule_was_enabled === null
          ? undefined
          : booleanValue(run.schedule_was_enabled),
      },
    };
  }

  private async executeBootstrap(
    command: ImmediateSyncBootstrapCommand,
  ): Promise<SyncPersistenceBootstrapInspection> {
    return this.transaction(async (database) => {
      if (command.kind === 'BEGIN_BOOTSTRAP') {
        const latest = await selectOne<BootstrapRunRow>(
          database,
          remoteSyncStatements.selectSyncBootstrapRunsByProcessNameForUpdate,
          [command.processName],
        );
        if (
          latest !== undefined &&
          latest.id === command.bootstrapRunId &&
          ['AWAITING_START', 'AWAITING_REVIEW', 'AWAITING_ACTIVATION',
            'SUCCESS'].includes(latest.status)
        ) {
          return this.inspectBootstrapIn(database, command);
        }
        if (latest !== undefined && latest.id !== command.bootstrapRunId) {
          if (latest.status !== 'FAILED') {
            throw new SyncPersistenceCommandError(
              'INVALID_PHASE',
              `Sync Bootstrap run ${latest.id} has phase ${latest.status} ` +
                'and cannot be replaced',
            );
          }
          const schedule = await selectOne<{ enabled: number | boolean }>(
            database,
            remoteSyncStatements.selectEffectiveScheduleEnabled,
            [command.processName],
          );
          await execute(database, remoteSyncStatements.insertSyncBootstrapRuns, [
            command.bootstrapRunId,
            command.processName,
            command.sourceSystemId,
            command.targetSystemId,
            command.entityId,
            command.syncRunId,
            schedule?.enabled === undefined
              ? null
              : Number(booleanValue(schedule.enabled)),
          ]);
          return this.inspectBootstrapIn(database, command);
        }
        const schedule = await selectOne<{ enabled: number | boolean }>(
          database,
          remoteSyncStatements.lockEffectiveScheduleEnabled,
          [command.processName],
        );
        await execute(database, remoteSyncStatements.insertSyncBootstrapRunsOnConflict, [
          command.bootstrapRunId,
          command.processName,
          command.sourceSystemId,
          command.targetSystemId,
          command.entityId,
          command.syncRunId,
          schedule?.enabled === undefined
            ? null
            : Number(booleanValue(schedule.enabled)),
        ]);
        await execute(database, remoteSyncStatements.disableSyncScheduleForBootstrap, [command.processName]);
        return this.inspectBootstrapIn(database, command);
      }
      if (
        command.kind === 'APPROVE_BOOTSTRAP_PAIRING' ||
        command.kind === 'REJECT_BOOTSTRAP_PAIRING' ||
        command.kind === 'CLASSIFY_BOOTSTRAP_TARGET_ONLY' ||
        command.kind === 'ACCEPT_BOOTSTRAP_PROPOSALS'
      ) {
        const lockedRun = await selectOne<BootstrapRunRow>(
          database,
          remoteSyncStatements.selectSyncBootstrapRunByIdForUpdate,
          [command.bootstrapRunId],
        );
        if (lockedRun === undefined) {
          throw new Error(
            `Sync Bootstrap run ${command.bootstrapRunId} was not found`,
          );
        }
      }
      if (command.kind === 'ACCEPT_BOOTSTRAP_PROPOSALS') {
        const latest = await selectOne<BootstrapRunRow>(
          database,
          remoteSyncStatements.selectSyncBootstrapRunsByProcessNameForUpdate,
          [command.processName],
        );
        if (latest?.id !== command.bootstrapRunId) {
          throw new SyncPersistenceCommandError(
            'STALE_EVIDENCE',
            `Sync Bootstrap run ${command.bootstrapRunId} is not the latest run`,
          );
        }
      }
      const inspection = await this.inspectBootstrapIn(database, command);
      if (command.kind !== 'START_BOOTSTRAP') {
        assertEngineSyncBootstrapRevision(
          inspection,
          command.expectedRevision,
        );
      }
      if (
        command.kind === 'APPROVE_BOOTSTRAP_PAIRING' ||
        command.kind === 'REJECT_BOOTSTRAP_PAIRING' ||
        command.kind === 'CLASSIFY_BOOTSTRAP_TARGET_ONLY'
      ) {
        const latest = await selectOne<BootstrapRunRow>(
          database,
          remoteSyncStatements.selectSyncBootstrapRunsByProcessNameForUpdate,
          [command.processName],
        );
        assertEngineSyncBootstrapCurrent(inspection, latest?.id);
      }
      if (command.kind === 'START_BOOTSTRAP') {
        const latest = await selectOne<{ id: string }>(
          database,
          remoteSyncStatements.selectSyncBootstrapRunsByProcessNameForUpdate,
          [command.processName],
        );
        assertEngineSyncBootstrapStart(
          inspection,
          latest?.id,
          command.expectedRevision,
        );
        const updated = await execute(database, remoteSyncStatements.startBootstrapRun, [command.bootstrapRunId]);
        if (updated.affectedRows !== 1) {
          throw new SyncPersistenceCommandError(
            'INVALID_PHASE',
            `Sync Bootstrap run ${inspection.bootstrapRunId} could not start`,
          );
        }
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
        await execute(database, remoteSyncStatements.failBootstrapRun, [command.message, command.bootstrapRunId]);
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
    });
  }

  private async acceptBootstrapProposalsIn(
    database: SyncDatabase,
    command: Extract<
      ImmediateSyncBootstrapCommand,
      { kind: 'ACCEPT_BOOTSTRAP_PROPOSALS' }
    >,
    inspection: SyncPersistenceBootstrapInspection,
  ): Promise<SyncBootstrapProposalAcceptanceResult> {
    assertEngineSyncBootstrapReviewable(
      inspection,
      {
        sourcePollingRunId: command.expectedSourcePollingRunId,
        targetPollingRunId: command.expectedTargetPollingRunId,
      },
    );
    if (inspection.targetSystemId === undefined) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Bootstrap run ${inspection.bootstrapRunId} has no target system`,
      );
    }
    const outcomes = await selectAll<BootstrapProposalOutcomeRow>(
      database,
      remoteSyncStatements.selectBootstrapProposalOutcomesForUpdate,
      [command.bootstrapRunId],
    );
    const reviewCases = await selectAll<BootstrapProposalReviewCaseRow>(
      database,
      remoteSyncStatements.selectBootstrapProposalReviewCasesForUpdate,
      [command.bootstrapRunId],
    );
    const evidence = decodeBootstrapProposalAcceptanceEvidence({
      outcomes,
      reviewCases,
    });
    const {
      plan,
      reviewer,
      reason,
      acceptedAt,
      acceptedDate,
    } = planEngineSyncBootstrapProposalAcceptance({
      ...evidence,
      sourceSystemId: inspection.sourceSystemId,
      targetSystemId: inspection.targetSystemId,
      sourcePollingRunId: command.expectedSourcePollingRunId,
      targetPollingRunId: command.expectedTargetPollingRunId,
      reviewer: command.reviewer,
      reason: command.reason,
      now: command.now,
    });
    const casesByRecord = new Map(
      reviewCases.map((reviewCase) => [
        bootstrapProposalRecordKey({
          systemId: reviewCase.system_id,
          externalId: reviewCase.external_id,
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
          await execute(
            database,
            remoteSyncStatements.insertAcceptedBootstrapReviewCase,
            [
              randomUUID(),
              command.bootstrapRunId,
              effect.record.identity.systemId,
              effect.record.identity.externalId,
              effect.record.reason,
              JSON.stringify(effect.record.candidateRecordIds),
              JSON.stringify(effect.record.evidence),
              JSON.stringify(effect.reviewCaseProposal),
              effect.record.outcome,
              effect.requiredForActivation ? 1 : 0,
              effect.decision,
              reason,
              reviewer,
              acceptedDate,
              command.expectedSourcePollingRunId,
              command.expectedTargetPollingRunId,
              acceptedDate,
            ],
          );
        } else {
          if (existingCase === undefined) {
            throw new SyncPersistenceCommandError(
              'CORRUPT_STATE',
              'Bootstrap proposal plan is missing its review case',
            );
          }
          await execute(
            database,
            remoteSyncStatements.updateAcceptedBootstrapReviewCase,
            [
              effect.decision,
              reason,
              reviewer,
              acceptedDate,
              command.expectedSourcePollingRunId,
              command.expectedTargetPollingRunId,
              JSON.stringify(effect.reviewCaseProposal),
              acceptedDate,
              existingCase.id,
            ],
          );
        }
        await execute(
          database,
          remoteSyncStatements
            .updateSyncBootstrapOutcomesSetProposalByBootstrapRunIdAndSystemId,
          [
            JSON.stringify(effect.outcomeProposal),
            command.bootstrapRunId,
            effect.record.identity.systemId,
            effect.record.identity.externalId,
          ],
        );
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
  }

  private async reviewPairingIn(
    database: SyncDatabase,
    command: Extract<
      ImmediateSyncBootstrapCommand,
      { kind: 'APPROVE_BOOTSTRAP_PAIRING' | 'REJECT_BOOTSTRAP_PAIRING' }
    >,
    inspection: SyncPersistenceBootstrapInspection,
  ): Promise<void> {
    assertEngineSyncBootstrapReviewable(
      inspection,
      {
        sourcePollingRunId: command.expectedSourcePollingRunId,
        targetPollingRunId: command.expectedTargetPollingRunId,
      },
    );
    const { reviewer, reason } =
      normalizeEngineSyncBootstrapReview(command);
    const rows = await selectAll<{
      id: string;
      system_id: string;
      external_id: string;
      proposal: string | Record<string, unknown>;
      candidate_ids: string | string[];
    }>(
      database,
      remoteSyncStatements.selectSyncBootstrapReviewCasesByBootstrapRunIdForUpdate,
      [command.bootstrapRunId],
    );
    const selected = rows.filter((row) => {
      const candidates = parseJsonValue(row.candidate_ids, 'candidate IDs');
      return (
        row.system_id === inspection.sourceSystemId &&
        row.external_id === command.sourceSystemRecordId &&
        Array.isArray(candidates) &&
        candidates.includes(command.targetSystemRecordId)
      ) || (
        row.system_id === inspection.targetSystemId &&
        row.external_id === command.targetSystemRecordId &&
        Array.isArray(candidates) &&
        candidates.includes(command.sourceSystemRecordId)
      );
    });
    if (selected.length !== 2) {
      throw new Error(
        `Bootstrap mapping ${command.sourceSystemRecordId} -> ` +
          `${command.targetSystemRecordId} is not a current review pairing`,
      );
    }
    const decision = command.kind === 'APPROVE_BOOTSTRAP_PAIRING'
      ? 'APPROVE_MAPPING'
      : 'REJECT_PAIRING';
    for (const row of selected) {
      const proposal = parseJsonObject(row.proposal, 'bootstrap proposal');
      const prior = Array.isArray(proposal.pairingDecisions)
        ? proposal.pairingDecisions as Array<Record<string, unknown>>
        : [];
      const pairing = {
        sourceSystemRecordId: command.sourceSystemRecordId,
        targetSystemRecordId: command.targetSystemRecordId,
        decision,
        reviewer,
        reason,
        sourcePollingRunId: command.expectedSourcePollingRunId,
        targetPollingRunId: command.expectedTargetPollingRunId,
        reviewedAt: new Date().toISOString(),
      };
      const pairingDecisions = [
        ...prior.filter((entry) =>
          entry.sourceSystemRecordId !== pairing.sourceSystemRecordId ||
          entry.targetSystemRecordId !== pairing.targetSystemRecordId
        ),
        pairing,
      ];
      proposal.pairingDecisions = pairingDecisions;
      const approved = pairingDecisions.filter(
        ({ decision: value }) => value === 'APPROVE_MAPPING',
      );
      if (
        decision === 'APPROVE_MAPPING' &&
        approved.length > 1
      ) {
        throw new Error(
          'Bootstrap record already has a different approved generated-ID mapping',
        );
      }
      const candidates = parseJsonValue(row.candidate_ids, 'candidate IDs');
      const allResolved = Array.isArray(candidates) && candidates.every(
        (candidateId) =>
          pairingDecisions.some((entry) => {
            const sourceRecordId = row.system_id === inspection.sourceSystemId
              ? row.external_id
              : String(candidateId);
            const targetRecordId = row.system_id === inspection.targetSystemId
              ? row.external_id
              : String(candidateId);
            return entry.sourceSystemRecordId === sourceRecordId &&
              entry.targetSystemRecordId === targetRecordId;
          }),
      );
      const resolved = allResolved && approved.length <= 1;
      if (approved[0] === undefined) {
        delete proposal.approvedSourceSystemRecordId;
        delete proposal.approvedTargetSystemRecordId;
      } else {
        proposal.approvedSourceSystemRecordId =
          approved[0].sourceSystemRecordId;
        proposal.approvedTargetSystemRecordId =
          approved[0].targetSystemRecordId;
      }
      await execute(database, remoteSyncStatements.recordBootstrapPairingDecision, [
        resolved ? 'RESOLVED' : 'OPEN',
        decision,
        reason,
        reviewer,
        command.expectedSourcePollingRunId,
        command.expectedTargetPollingRunId,
        Number(resolved),
        JSON.stringify(proposal),
        row.id,
      ]);
    }
    const outcomeRows = await selectAll<{
      system_id: string;
      external_id: string;
      proposal: string | Record<string, unknown>;
    }>(
      database,
      remoteSyncStatements.selectSyncBootstrapOutcomesByBootstrapRunIdAndExternalIdForUpdate,
      [
        command.bootstrapRunId,
        inspection.sourceSystemId,
        command.sourceSystemRecordId,
        inspection.targetSystemId,
        command.targetSystemRecordId,
      ],
    );
    for (const outcome of outcomeRows) {
      const proposal = parseJsonObject(
        outcome.proposal,
        'bootstrap outcome proposal',
      );
      if (decision === 'APPROVE_MAPPING') {
        proposal.approvedMapping = {
          sourceSystemRecordId: command.sourceSystemRecordId,
          targetSystemRecordId: command.targetSystemRecordId,
          mappingKey: 'System Record ID',
        };
      } else {
        delete proposal.approvedMapping;
      }
      await execute(database, remoteSyncStatements.updateSyncBootstrapOutcomesSetProposalByBootstrapRunIdAndSystemId, [
        JSON.stringify(proposal),
        command.bootstrapRunId,
        outcome.system_id,
        outcome.external_id,
      ]);
    }
    await this.advanceBootstrapIfReady(database, command.bootstrapRunId);
  }

  private async classifyTargetOnlyIn(
    database: SyncDatabase,
    command: Extract<
      ImmediateSyncBootstrapCommand,
      { kind: 'CLASSIFY_BOOTSTRAP_TARGET_ONLY' }
    >,
    inspection: SyncPersistenceBootstrapInspection,
  ): Promise<void> {
    assertEngineSyncBootstrapReviewable(
      inspection,
      {
        sourcePollingRunId: command.expectedSourcePollingRunId,
        targetPollingRunId: command.expectedTargetPollingRunId,
      },
    );
    const { reviewer, reason } =
      normalizeEngineSyncBootstrapReview(command);
    const review = await selectOne<{
      id: string;
      proposal: string | Record<string, unknown>;
    }>(
      database,
      remoteSyncStatements.selectSyncBootstrapReviewCasesByBootstrapRunIdAndSystemIdForUpdate,
      [
        command.bootstrapRunId,
        inspection.targetSystemId,
        command.targetSystemRecordId,
      ],
    );
    if (review === undefined) {
      throw new Error(
        `Target-only record ${command.targetSystemRecordId} is not a current ` +
          'bootstrap review case',
      );
    }
    const proposal = parseJsonObject(review.proposal, 'bootstrap proposal');
    proposal.approvedClassification = 'UNMANAGED';
    proposal.reviewer = reviewer;
    proposal.reason = reason;
    proposal.reviewedAt = new Date().toISOString();
    await execute(database, remoteSyncStatements.classifyBootstrapTargetOnly, [
      reason,
      reviewer,
      JSON.stringify(proposal),
      command.expectedSourcePollingRunId,
      command.expectedTargetPollingRunId,
      review.id,
    ]);
    const outcome = await selectOne<{
      proposal: string | Record<string, unknown>;
    }>(
      database,
      remoteSyncStatements.selectSyncBootstrapOutcomesByBootstrapRunIdAndSystemId,
      [
        command.bootstrapRunId,
        inspection.targetSystemId,
        command.targetSystemRecordId,
      ],
    );
    const outcomeProposal = outcome === undefined
      ? {}
      : parseJsonObject(outcome.proposal, 'bootstrap outcome proposal');
    outcomeProposal.approvedClassification = 'UNMANAGED';
    await execute(database, remoteSyncStatements.updateSyncBootstrapOutcomesSetProposalByBootstrapRunIdAndSystemId, [
      JSON.stringify(outcomeProposal),
      command.bootstrapRunId,
      inspection.targetSystemId,
      command.targetSystemRecordId,
    ]);
    await this.advanceBootstrapIfReady(database, command.bootstrapRunId);
  }

  private async activateBootstrapIn(
    database: SyncDatabase,
    command: Extract<ImmediateSyncBootstrapCommand, {
      kind: 'ACTIVATE_BOOTSTRAP';
    }>,
    inspection: SyncPersistenceBootstrapInspection,
  ): Promise<void> {
    assertEngineSyncBootstrapPhase(
      inspection,
      ['AWAITING_REVIEW', 'AWAITING_ACTIVATION'],
      'activated',
    );
    assertEngineSyncBootstrapEvidence(
      inspection,
      {
        sourcePollingRunId: command.expectedSourcePollingRunId,
        targetPollingRunId: command.expectedTargetPollingRunId,
      },
    );
    if (inspection.reviewCounts.open !== 0) {
      throw new SyncPersistenceCommandError(
        'UNRESOLVED_REVIEW',
        `Sync Bootstrap run ${inspection.bootstrapRunId} has ` +
          `${inspection.reviewCounts.open} unresolved review cases`,
      );
    }
    const contribution = this.#contributions.bootstrapActivation;
    if (
      contribution === undefined ||
      contribution.processName !== command.processName
    ) {
      throw new SyncPersistenceCommandError(
        'MISSING_CONTRIBUTION',
        `No Bootstrap activation contribution is registered for ` +
          command.processName,
      );
    }
    const latest = await this.latestBootstrapIn(database, command.processName);
    const pollingRuns = await selectAll<{
      id: string;
      completed_at: string | Date | null;
    }>(
      database,
      remoteSyncStatements.selectPollingRunsByIdForUpdate,
      [
        command.expectedSourcePollingRunId,
        command.expectedTargetPollingRunId,
      ],
    );
    const { reviewer, reason, now } =
      evaluateEngineSyncBootstrapActivation({
        inspection,
        sourcePollingRunId: command.expectedSourcePollingRunId,
        targetPollingRunId: command.expectedTargetPollingRunId,
        reviewer: command.reviewer,
        reason: command.reason,
        maximumSnapshotAgeMs: command.maximumSnapshotAgeMs,
        now: command.now,
        latestBootstrapRunId: latest?.id,
        pollingCompletedAt: pollingRuns.map(({ completed_at }) =>
          completed_at === null ? null : timestamp(completed_at)),
      });
    const activated = await execute(database, remoteSyncStatements.activateBootstrapRun, [
      reviewer,
      reason,
      command.expectedSourcePollingRunId,
      command.expectedTargetPollingRunId,
      command.maximumSnapshotAgeMs,
      now.toISOString(),
      now.toISOString(),
      command.bootstrapRunId,
    ]);
    if (activated.affectedRows !== 1) {
      throw new Error('Sync Bootstrap run is not awaiting activation');
    }
    const plan = await this.bootstrapActivationPlan(
      database,
      command.bootstrapRunId,
    );
    let effects: Awaited<ReturnType<
      SyncBootstrapActivationContribution['contribute']
    >>;
    try {
      effects = await contribution.contribute(plan, {
        bootstrapRunId: command.bootstrapRunId,
        sourcePollingRunId: command.expectedSourcePollingRunId,
        targetPollingRunId: command.expectedTargetPollingRunId,
      });
    } catch (error) {
      throw new SyncPersistenceCommandError(
        'CONTRIBUTION_FAILED',
        `Bootstrap activation contribution failed for ${command.processName}`,
        { cause: error },
      );
    }
    validateActionDependencies(effects.actions);
    for (const mapping of effects.mappingEffects ?? []) {
      await database.identity.replaceMapping(mapping);
    }
    for (const desired of effects.desiredProjectionEffects ?? []) {
      await this.upsertDesiredProjection(database, desired.entityId, desired.desired);
    }
    const triggerId = command.bootstrapRunId;
    await execute(database, remoteSyncStatements.recordProcessedSyncTrigger, [
      triggerId,
      effects.sourceSystem,
      effects.eventType,
      effects.sourceId,
      stringifyJson(effects.payload),
    ]);
    for (const action of effects.actions) {
      await execute(database, remoteSyncStatements.upsertBootstrapActivationAction, [
        `${triggerId}:${action.actionIndex}`,
        triggerId,
        action.actionIndex,
        action.targetSystem,
        stringifyJson(action.transformedPayload),
        `${triggerId}#${action.actionIndex}#action`,
        action.operation,
        action.targetId ?? null,
        action.mappingIntent === undefined
          ? null
          : stringifyJson(action.mappingIntent),
        action.dependencyActionIndexes === undefined
          ? null
          : JSON.stringify(action.dependencyActionIndexes),
      ]);
    }
    await execute(database, remoteSyncStatements.resetBootstrapDeliveryError, [
      effects.actions.length === 0 ? 'SUCCESS' : 'PENDING',
      command.bootstrapRunId,
    ]);
    const schedule = await selectOne<{
      bootstrap_was_enabled: number | boolean | null;
      enabled: number | boolean;
    }>(
      database,
      remoteSyncStatements.lockBootstrapScheduleIntent,
      [command.processName],
    );
    if (schedule !== undefined) {
      const restoreEnabled = resolveEngineSyncBootstrapScheduleRestoration({
        storedBootstrapIntent: schedule.bootstrap_was_enabled === null
          ? null
          : booleanValue(schedule.bootstrap_was_enabled),
        scheduleWasEnabledBeforeBootstrap:
          inspection.schedule.wasEnabledBeforeBootstrap,
        currentEnabled: booleanValue(schedule.enabled),
      });
      await execute(database, remoteSyncStatements.restoreSyncScheduleAfterBootstrap, [Number(restoreEnabled), command.processName]);
    }
  }

  private async refreshBootstrapIn(
    command: RefreshSyncBootstrapCommand,
  ): Promise<SyncPersistenceBootstrapRefreshInspection> {
    const before = await this.inspectBootstrap(command);
    assertEngineSyncBootstrapRevision(before, command.expectedRevision);
    assertEngineSyncBootstrapPhase(
      before,
      ['AWAITING_REVIEW', 'AWAITING_ACTIVATION'],
      'refreshed',
    );
    const contribution = this.#contributions.bootstrapRefresh;
    if (
      contribution === undefined ||
      contribution.processName !== command.processName
    ) {
      throw new SyncPersistenceCommandError(
        'MISSING_CONTRIBUTION',
        `No Bootstrap refresh contribution is registered for ` +
          command.processName,
      );
    }
    let report: SyncBootstrapReport;
    try {
      report = await contribution.refresh({
        bootstrapRunId: command.bootstrapRunId,
        snapshot: command.snapshot,
      });
    } catch (error) {
      throw new SyncPersistenceCommandError(
        'CONTRIBUTION_FAILED',
        `Bootstrap refresh contribution failed for ${command.processName}`,
        { cause: error },
      );
    }
    assertEngineSyncBootstrapReport(report, command, before);
    assertEngineSyncBootstrapRefreshEvidence(report, command, before);
    return this.transaction(async (database) => {
      const current = await this.inspectBootstrapIn(database, command);
      assertEngineSyncBootstrapRevision(current, command.expectedRevision);
      const latest = await this.latestBootstrapIn(database, command.processName);
      if (latest?.id !== command.bootstrapRunId) {
        throw new SyncPersistenceCommandError(
          'STALE_EVIDENCE',
          `Sync Bootstrap run ${command.bootstrapRunId} is not the latest run`,
        );
      }
      await this.completeBootstrapReport(database, report);
      return {
        ...await this.inspectBootstrapIn(database, command),
        refresh: { snapshot: command.snapshot, counts: report.counts },
      };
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
          await this.finalizeDesiredAbsence(plan.finalizeDesiredAbsence);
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
          await this.recordSyncProcess(outcome.effects.recordSyncProcess);
          await this.verifyProcessEffect(
            outcome,
            outcome.effects.recordSyncProcess.transactionId,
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
          await this.completeReconciliation(effect);
          await this.verifyReconciliationEffect(outcome, effect);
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
        await execute(this.#database, remoteSyncStatements.failReconciliationRun, [
          `Reconciliation failed: ${errorMessage(error)}`,
          plan.beginReconciliation.reconciliationRunId,
        ]);
      }
      throw error;
    }
  }

  private async verifyProcessEffect(
    outcome: SyncPersistenceContributionOutcome,
    transactionId: string,
  ): Promise<void> {
    const effect = outcome.effects?.recordSyncProcess;
    if (effect === undefined) return;
    const evidence = await this.getSyncProcessContributionEvidence(transactionId);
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
  ): Promise<void> {
    const evidence = await this.getReconciliationContributionEvidence(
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
      case 'observeDesire':
        return this.observeDesire(effect.observation);
      case 'markDesiredProjectionsAbsent':
        return this.markDesiredProjectionsAbsent(effect);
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
        );
        return genericResult(
          'UPSERT_RECONCILIATION_MAPPING',
          'RECONCILIATION_MAPPING',
          `${effect.entityId}:${effect.mapping.log.id}`,
          effect.mapping.state,
        );
      case 'replaceReconciliationMapping':
        await database.identity.replaceMapping({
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
        );
        return genericResult(
          'ARCHIVE_SUPERSEDED_RECONCILIATION_MAPPINGS',
          'RECONCILIATION_MAPPING',
          `${effect.entityId}:${effect.logs.length}`,
          'ARCHIVED',
        );
      case 'markSyncLogsState':
        for (const log of effect.logs) {
          await execute(this.#database, remoteSyncStatements.updateSyncLogsSetReconciliationStateById, [effect.state, effect.state, log.id]);
        }
        return genericResult(
          'MARK_SYNC_LOGS_STATE',
          'SYNC_LOG',
          effect.logs.map(({ id }) => id).join(','),
          effect.state,
        );
      case 'replaceMapping':
        await database.identity.replaceMapping({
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
    const polling = input.pollingRunId === undefined
      ? await selectOne<{
          id: string;
          status: string;
          record_count: number;
          sync_run_id: string | null;
        }>(
          this.#database,
          remoteSyncStatements.selectLatestPollingStatus,
          [input.sourceSystemId, input.entityId],
        )
      : await selectOne<{
          id: string;
          status: string;
          record_count: number;
          sync_run_id: string | null;
        }>(
          this.#database,
          remoteSyncStatements.selectPollingRunForReconciliation,
          [
            input.pollingRunId,
            input.syncRunId,
            input.sourceSystemId,
            input.entityId,
          ],
        );
    let pollingComplete = polling?.status === 'SUCCESS';
    if (pollingComplete && polling !== undefined) {
      try {
        const persisted = await selectAll<{
          id: string;
          system_id: string;
          entity_id: string;
          external_id: string;
          sync_run_id: string;
          polling_run_id: string;
        }>(
          this.#database,
          remoteSyncStatements.selectPollingEvidenceByPollingRunId,
          [polling.id],
        );
        assertEnginePersistedPollingEvidence({
          pollingRunId: polling.id,
          systemId: input.sourceSystemId,
          entityId: input.entityId,
          syncRunId: polling.sync_run_id ?? '',
          recordCount: polling.record_count,
          persisted,
        });
      } catch (error) {
        await execute(
          this.#database,
          remoteSyncStatements.updatePollingRunsSetStatusById,
          [errorMessage(error), polling.id],
        );
        pollingComplete = false;
      }
    }
    if (!pollingComplete) {
      await execute(this.#database, remoteSyncStatements.failIncompleteReconciliationRun, [
        input.reconciliationRunId,
        input.sourceSystemId,
        input.targetSystemId,
        input.entityId,
        'Reconciliation requires a complete source snapshot',
      ]);
      throw new SyncPersistenceCommandError(
        'INVALID_PHASE',
        `Reconciliation requires a complete source snapshot for run ` +
          input.reconciliationRunId,
      );
    }
    await execute(this.#database, remoteSyncStatements.insertReconciliationRuns, [
      input.reconciliationRunId,
      input.sourceSystemId,
      input.targetSystemId,
      input.entityId,
    ]);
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
    const result = effect.result;
    await execute(database, remoteSyncStatements.completeReconciliationRunResult, [
      result.matchedCount,
      result.unmappedCount,
      result.pendingManualReviewCount,
      result.status,
      Number(result.policySatisfied),
      result.policySatisfied
        ? `Reconciliation completed: ${result.matchedCount} matched, ` +
          `${result.unmappedCount} unmapped, ` +
          `${result.pendingManualReviewCount} pending manual review; policy satisfied`
        : `Reconciliation completed: ${result.matchedCount} matched, ` +
          `${result.unmappedCount} unmapped, ` +
          `${result.pendingManualReviewCount} pending manual review; policy unsatisfied`,
      effect.reconciliationRunId,
    ]);
  }

  private async recordSyncProcess(input: {
    transactionId: string;
    sourceSystem: string;
    eventType: string;
    sourceId: string;
    payload: unknown;
    createTrigger: boolean;
  }): Promise<void> {
    if (input.createTrigger) {
      await execute(this.#database, remoteSyncStatements.upsertSyncProcessTrigger, [
        input.transactionId,
        input.sourceSystem,
        input.eventType,
        input.sourceId,
        stringifyJson(input.payload),
      ]);
    } else {
      const updated = await execute(this.#database, remoteSyncStatements.updateTriggersSetRawPayloadById, [stringifyJson(input.payload), input.transactionId]);
      if (updated.affectedRows !== 1) {
        throw new Error(`Trigger ${input.transactionId} was not found`);
      }
    }
  }

  private async completeSyncProcessIn(
    database: SyncDatabase,
    transactionId: string,
  ): Promise<void> {
    await execute(database, remoteSyncStatements.updateSyncRunsSetPhaseByTriggerId, [transactionId]);
    await execute(database, remoteSyncStatements.updateSyncSchedulesSetActiveRunIdByActiveRunIdAndTriggerId, [transactionId]);
  }

  private async finalizeDesiredAbsence(input: {
    entityId: string;
    internalId: string;
    sourceSystemId: string;
    sourceExternalId: string;
    targetSystemId: string;
    targetExternalId: string;
  }): Promise<SyncPersistenceFinalizedAbsenceResult> {
    await requireOne(
      this.#database,
      remoteSyncStatements.selectDesiredProjectionsByEntityIdAndInternalIdForUpdate,
      [
        input.entityId,
        input.internalId,
        input.sourceSystemId,
        input.sourceExternalId,
        input.targetSystemId,
      ],
      `Entity ${input.internalId} is not in a delivered-absence state`,
      'CORRUPT_STATE',
    );
    for (const [systemId, externalId] of [
      [input.sourceSystemId, input.sourceExternalId],
      [input.targetSystemId, input.targetExternalId],
    ] as const) {
      await execute(this.#database, remoteSyncStatements.updateMappingsSetStateByEntityIdAndInternalId, [input.entityId, input.internalId, systemId, externalId]);
    }
    await execute(this.#database, remoteSyncStatements.updateDesiredProjectionsSetDeliveredProjectionByEntityIdAndInternalId, [
      input.entityId,
      input.internalId,
      input.sourceSystemId,
      input.sourceExternalId,
      input.targetSystemId,
    ]);
    const hasActiveMappings = await selectOne(
      this.#database,
      remoteSyncStatements.selectActiveIdentityMapping,
      [input.entityId, input.internalId],
    ) !== undefined;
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

  private async markDesiredProjectionsAbsent(input: {
    entityId: string;
    sourceSystemId: string;
    targetSystemId: string;
    pollingRunId: string;
    presentExternalIds: readonly string[];
  }): Promise<SyncPersistenceAbsentProjectionsResult> {
    await execute(this.#database,
      input.presentExternalIds.length === 0
        ? remoteSyncStatements.updateDesiredProjectionsSetSourcePresentByEntityIdAndSourceSystemId
        : remoteSyncStatements.markMissingDesiredProjectionsAbsent,
    [
      input.pollingRunId,
      input.entityId,
      input.sourceSystemId,
      input.targetSystemId,
      ...input.presentExternalIds,
    ]);
    const rows = await selectAll<{
      internal_id: string;
      source_external_id: string;
      target_external_id: string | null;
    }>(
      this.#database,
      remoteSyncStatements.selectDesiredProjectionsByEntityIdAndSourceSystemId,
      [
        input.entityId,
        input.sourceSystemId,
        input.targetSystemId,
        input.pollingRunId,
      ],
    );
    const absences = rows.map((row) => ({
      internalId: row.internal_id,
      sourceExternalId: row.source_external_id,
      targetExternalId: row.target_external_id ?? undefined,
    }));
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
  ): Promise<void> {
    return this.transaction(async (database) => {
      const existing = await selectOne<{ internal_id: string }>(
        database,
        remoteSyncStatements.lockMappedIdentity,
        [entityId, mapping.log.system_id, mapping.log.external_id],
      );
      if (existing !== undefined) {
        if (
          mapping.state === 'MAPPED' &&
          existing.internal_id !== mapping.internalId
        ) {
          throw new Error(
            `Mapped identity conflict for ${mapping.log.system_id}:` +
              mapping.log.external_id,
          );
        }
        return;
      }
      await execute(database, remoteSyncStatements.upsertReconciliationMapping, [
        randomUUID(),
        entityId,
        mapping.log.system_id,
        mapping.internalId,
        mapping.log.external_id,
        mapping.log.identifier,
        mapping.state,
      ]);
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
  ): Promise<void> {
    for (const log of logs) {
      const desired = new Set(
        (desiredMappings.get(log.id) ?? []).map(({ internalId }) => internalId),
      );
      const rows = await selectAll<{ id: string; internal_id: string }>(
        this.#database,
        remoteSyncStatements.lockUnresolvedIdentityMapping,
        [entityId, log.system_id, log.external_id],
      );
      for (const mappingId of selectEngineSupersededMappingIds(
        rows.map((row) => ({
          id: row.id,
          internalId: row.internal_id,
        })),
        desired,
        outcomes.has(log.id),
      )) {
        await execute(
          this.#database,
          remoteSyncStatements.updateMappingsSetStateById,
          [mappingId],
        );
      }
    }
  }

  private async upsertDesiredProjection(
    database: SyncDatabase,
    entityId: string,
    desired: ReconciliationDesiredProjection,
  ): Promise<boolean> {
    const metadata = parseObservationMetadata(desired.log.observation_metadata);
    const sourceVersion = sourceVersionFromObservation(metadata);
    const observed = desired.desireGeneration !== undefined
      ? {
          accepted: true,
          generation: desired.desireGeneration,
          superseded: false,
        } satisfies DesireObservationResult
      : metadata === undefined
        ? undefined
        : await this.recordDesireObservation({
            entityId,
            internalId: desired.internalId,
            sourceSystemId: desired.log.system_id,
            sourceExternalId: desired.log.external_id,
            targetSystemId: desired.targetSystemId,
            ...(sourceVersion === undefined ? {} : { sourceVersion }),
            observedAt: new Date().toISOString(),
            completeSnapshot: true,
            desiredSignature: JSON.stringify({
              sourcePresent: desired.sourcePresent,
              projection: desired.projection,
            }),
          });
    if (observed?.accepted === false) return false;
    if (desired.desireGeneration !== undefined) {
      const bound = await execute(database, remoteSyncStatements.supersedeDesireObservationInternalId, [
        desired.internalId,
        entityId,
        desired.log.system_id,
        desired.log.external_id,
        desired.targetSystemId,
        desired.desireGeneration,
        desired.internalId,
      ]);
      if (bound.affectedRows !== 1) return false;
    }
    await database.identity.updateDesiredProjection({
      entityId,
      internalId: desired.internalId,
      sourceSystemId: desired.log.system_id,
      sourceExternalId: desired.log.external_id,
      targetSystemId: desired.targetSystemId,
      projection: desired.projection,
      sourcePresent: desired.sourcePresent,
      pollingRunId: desired.log.polling_run_id,
      ...(sourceVersion === undefined
        ? {}
        : {
            sourceVersionKind: sourceVersion.kind,
            sourceVersion: sourceVersion.value,
          }),
      desireGeneration: observed?.generation ?? 1,
      ...(desired.deliveredProjection === undefined
        ? {}
        : { deliveredProjection: desired.deliveredProjection }),
    });
    return true;
  }

  private async recordDesireObservation(
    observation: DesireObservation,
  ): Promise<DesireObservationResult> {
    return this.transaction(async (database) => {
      const current = await selectOne<{
        internal_id: string | null;
        source_version_kind: 'timestamp' | 'integer' | null;
        source_version: string | null;
        observed_at: string | Date;
        complete_snapshot: number | boolean;
        desired_signature: string;
        generation: number;
      }>(
        database,
        remoteSyncStatements.selectDesireObservationsByEntityIdAndSourceSystemIdForUpdate,
        [
          observation.entityId,
          observation.sourceSystemId,
          observation.sourceExternalId,
          observation.targetSystemId,
        ],
      );
      if (current === undefined) {
        await execute(database, remoteSyncStatements.insertDesireObservationsOnConflict, [
          observation.entityId,
          observation.internalId ?? null,
          observation.sourceSystemId,
          observation.sourceExternalId,
          observation.targetSystemId,
          observation.sourceVersion?.kind ?? null,
          observation.sourceVersion?.value ?? null,
          observation.observedAt,
          Number(observation.completeSnapshot),
          observation.desiredSignature,
        ]);
        return { accepted: true, generation: 1, superseded: false };
      }
      if (
        current.internal_id !== null &&
        observation.internalId !== undefined &&
        current.internal_id !== observation.internalId
      ) {
        return rejectedObservation(current.generation);
      }
      if (
        observation.sourceVersion !== undefined &&
        current.source_version_kind !== null &&
        current.source_version !== null
      ) {
        if (observation.sourceVersion.kind !== current.source_version_kind) {
          return rejectedObservation(current.generation);
        }
        const comparison = compareSourceVersions(
          observation.sourceVersion,
          {
            kind: current.source_version_kind,
            value: current.source_version,
          },
        );
        if (
          comparison === 0 &&
          current.desired_signature === observation.desiredSignature
        ) {
          if (
            observation.internalId !== undefined &&
            current.internal_id === null
          ) {
            await execute(database, remoteSyncStatements.backfillDesireObservationInternalId, [
              observation.internalId,
              observation.entityId,
              observation.sourceSystemId,
              observation.sourceExternalId,
              observation.targetSystemId,
            ]);
          }
          return {
            accepted: true,
            generation: current.generation,
            superseded: false,
          };
        }
        if (comparison <= 0) return rejectedObservation(current.generation);
      } else if (
        observation.sourceVersion === undefined &&
        !observation.completeSnapshot
      ) {
        if (
          booleanValue(current.complete_snapshot) ||
          current.source_version_kind !== null
        ) return rejectedObservation(current.generation);
      } else if (
        observation.sourceVersion !== undefined &&
        (current.source_version === null ||
          current.source_version_kind === null) &&
        booleanValue(current.complete_snapshot) &&
        observation.sourceVersion.kind === 'timestamp' &&
        Date.parse(observation.sourceVersion.value) <=
          Date.parse(timestamp(current.observed_at))
      ) {
        return rejectedObservation(current.generation);
      }
      const superseded =
        current.desired_signature !== observation.desiredSignature;
      const generation = current.generation + Number(superseded);
      await execute(database, remoteSyncStatements.advanceDesireObservation, [
        observation.internalId ?? null,
        observation.sourceVersion?.kind ?? null,
        observation.sourceVersion?.value ?? null,
        observation.observedAt,
        Number(observation.completeSnapshot),
        observation.desiredSignature,
        generation,
        observation.entityId,
        observation.sourceSystemId,
        observation.sourceExternalId,
        observation.targetSystemId,
      ]);
      if (superseded) {
        await execute(database, remoteSyncStatements.updateActionsSetStatusByDesireEntityIdAndDesireSourceSystemId, [
          observation.entityId,
          observation.sourceSystemId,
          observation.sourceExternalId,
          observation.targetSystemId,
          generation,
        ]);
      }
      return { accepted: true, generation, superseded };
    });
  }

  private async linkActionToDesireIn(
    database: SyncDatabase,
    identity: DesireActionIdentity,
  ): Promise<void> {
    const updated = await execute(database, remoteSyncStatements.updateActionsSetDesireEntityIdByTransactionIdAndActionIndex, [
      identity.entityId,
      identity.internalId,
      identity.sourceSystemId,
      identity.sourceExternalId,
      identity.targetSystemId,
      identity.generation,
      identity.transactionId,
      identity.actionIndex,
    ]);
    if (updated.affectedRows !== 1) {
      throw new Error(
        `Action ${identity.transactionId}#${identity.actionIndex} was not found`,
      );
    }
  }

  private async linkActionToCurrentDesireIn(
    database: SyncDatabase,
    link: CurrentDesireActionLink,
  ): Promise<void> {
    const current = await selectOne<{
      source_system_id: string;
      source_external_id: string;
      generation: number;
    }>(
      database,
      remoteSyncStatements.selectDesireObservationsByEntityIdAndInternalId,
      [link.entityId, link.internalId, link.targetSystemId],
    );
    if (current !== undefined) {
      await this.linkActionToDesireIn(database, {
        transactionId: link.transactionId,
        actionIndex: link.actionIndex,
        entityId: link.entityId,
        internalId: link.internalId,
        sourceSystemId: current.source_system_id,
        sourceExternalId: current.source_external_id,
        targetSystemId: link.targetSystemId,
        generation: current.generation,
      });
    }
  }

  private async ensurePollingEntities(
    system: PollingSystemRegistration,
    entity: PollingEntityRegistration,
  ): Promise<void> {
    await execute(this.#database, remoteSyncStatements.insertSystemsOnConflict, [system.id, system.name, system.connectionType]);
    await execute(this.#database, remoteSyncStatements.insertEntitiesOnConflict, [entity.id, entity.name, JSON.stringify(entity.schema)]);
  }

  private async publishPollingRun(
    database: SyncDatabase,
    input: AcquirePollingInput,
    records: readonly PollingRecord[],
  ): Promise<void> {
    const externalIds = records.map(({ externalId }) => externalId);
    await execute(database, remoteSyncStatements.deleteSyncLogsByPollingRunId, [
      input.pollingRunId,
    ]);
    for (const record of records) {
      const sourceVersion = sourceVersionFromObservation(
        record.observationMetadata,
      );
      await execute(database, remoteSyncStatements.insertSyncLogsOnConflict, [
        record.id,
        input.system.id,
        input.entity.id,
        record.externalId,
        record.identifier,
        JSON.stringify(record.sourceRepresentation),
        JSON.stringify(record.identityProjection),
        JSON.stringify(record.transferProjection),
        JSON.stringify(record.sourceRepresentation),
        JSON.stringify(record.observationMetadata),
        input.syncRunId,
        input.pollingRunId,
        sourceVersion?.kind ?? null,
        sourceVersion?.value ?? null,
      ]);
    }
    const persistedEvidence = await selectAll<{
      id: string;
      system_id: string;
      entity_id: string;
      external_id: string;
      sync_run_id: string;
      polling_run_id: string;
    }>(
      database,
      remoteSyncStatements.selectPollingEvidenceByPollingRunId,
      [input.pollingRunId],
    );
    assertEnginePollingEvidence({
      pollingRunId: input.pollingRunId,
      systemId: input.system.id,
      entityId: input.entity.id,
      syncRunId: input.syncRunId,
      records,
      persisted: persistedEvidence,
    });
    if (input.preserveMappings !== true && externalIds.length > 0) {
      await execute(
        database,
        remoteSyncStatements.archiveUnseenSyncMappings,
        [input.entity.id, input.system.id, ...externalIds],
      );
    } else if (input.preserveMappings !== true) {
      await execute(database, remoteSyncStatements.archiveUnpresentedMappings, [input.entity.id, input.system.id]);
    }
    await execute(database, remoteSyncStatements.updatePollingRunsSetRecordCountById, [records.length, input.syncRunId, input.pollingRunId]);
  }

  private async pollingResult(
    kind: SyncPersistencePollingResult['kind'],
    pollingRunId: string,
  ): Promise<SyncPersistencePollingResult> {
    const row = await requireOne<{
      id: string;
      status: string;
      completed_at: string | Date | null;
      record_count: number;
      error_message: string | null;
    }>(
      this.#database,
      remoteSyncStatements.selectPollingRunsById,
      [pollingRunId],
      `Polling run ${pollingRunId} was not found after command ${kind}`,
      'CORRUPT_STATE',
    );
    return {
      kind,
      occurrenceType: 'POLLING_RUN',
      occurrenceId: row.id,
      state: row.status,
      recordCount: row.record_count,
      revision: digest(row),
    };
  }

  private async completeBootstrapReport(
    database: SyncDatabase,
    report: SyncBootstrapReport,
  ): Promise<void> {
    const updated = await execute(database, remoteSyncStatements.updateSyncBootstrapRunsSetSourcePollingRunIdById, [
      report.sourcePollingRunId,
      report.targetPollingRunId,
      report.status === 'SUCCESS' ? 'AWAITING_ACTIVATION' : 'AWAITING_REVIEW',
      JSON.stringify(report),
      report.bootstrapRunId,
    ]);
    if (updated.affectedRows !== 1) {
      throw new Error(`Sync Bootstrap run ${report.bootstrapRunId} was not found`);
    }
    await execute(database, remoteSyncStatements.deleteSyncBootstrapOutcomesByBootstrapRunId, [report.bootstrapRunId]);
    const priorReviews = await selectAll<BootstrapReviewDecisionRow>(
      database,
      remoteSyncStatements.selectBootstrapReviewDecisions,
      [report.bootstrapRunId],
    );
    await execute(database, remoteSyncStatements.updateSyncBootstrapReviewCasesSetRequiredForActivationByBootstrapRunId, [report.bootstrapRunId]);
    const logs = await selectAll<{
      id: string;
      system_id: string;
      external_id: string;
      identity_projection: string | Record<string, unknown>;
      transfer_projection: string | Record<string, unknown>;
      polling_run_id: string;
    }>(
      database,
      remoteSyncStatements.selectSyncLogsByPollingRunId,
      [report.sourcePollingRunId, report.targetPollingRunId],
    );
    for (const record of report.records) {
      const own = logs.find(({ system_id, external_id }) =>
        system_id === record.systemId && external_id === record.externalId
      );
      if (own === undefined) {
        throw new Error(
          `Bootstrap Sync Log ${record.systemId}:${record.externalId} was not found`,
        );
      }
      const candidates = logs
        .filter(({ system_id, external_id }) =>
          system_id !== record.systemId &&
          record.candidateIds.includes(external_id)
        )
        .map((candidate) => ({
          systemId: candidate.system_id,
          systemRecordId: candidate.external_id,
          syncLogId: candidate.id,
          pollingRunId: candidate.polling_run_id,
          normalized: parseJsonObject(
            candidate.identity_projection,
            'identity projection',
          ),
        }));
      const evidence = {
        systemId: own.system_id,
        systemRecordId: own.external_id,
        syncLogId: own.id,
        pollingRunId: own.polling_run_id,
        normalized: parseJsonObject(
          own.identity_projection,
          'identity projection',
        ),
        candidates,
      };
      const proposal = buildProposal(
        record,
        evidence,
        logs,
        report.sourceSystemId,
        report.targetSystemId,
      );
      const retained = retainBootstrapReviewDecision(
        priorReviews.find((review) =>
          review.system_id === record.systemId &&
          review.external_id === record.externalId
        ),
        evidence,
        proposal,
        report,
        record,
      );
      if (retained.approvedMapping !== undefined) {
        proposal.approvedMapping = retained.approvedMapping;
      }
      if (retained.approvedClassification !== undefined) {
        proposal.approvedClassification = retained.approvedClassification;
      }
      await execute(database, remoteSyncStatements.insertSyncBootstrapOutcomes, [
        report.bootstrapRunId,
        record.systemId,
        record.externalId,
        record.outcome,
        record.reason,
        JSON.stringify(record.candidateIds),
        JSON.stringify(evidence),
        JSON.stringify(proposal),
      ]);
      if (
        record.outcome === 'PENDING_MANUAL_REVIEW' ||
        record.outcome === 'UNMANAGED'
      ) {
        await execute(database, remoteSyncStatements.insertSyncBootstrapReviewCasesOnConflict, [
          randomUUID(),
          report.bootstrapRunId,
          record.systemId,
          record.externalId,
          record.reason,
          JSON.stringify(record.candidateIds),
          JSON.stringify(evidence),
          JSON.stringify(retained.proposal),
          record.outcome,
          retained.state,
          retained.decision,
          retained.decisionReason,
          retained.reviewer,
          retained.decidedAt,
          retained.sourcePollingRunId,
          retained.targetPollingRunId,
          Number(retained.valid),
        ]);
      }
    }
    await this.advanceBootstrapIfReady(database, report.bootstrapRunId);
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
    const run = await requireOne<{
      source_system_id: string;
      target_system_id: string | null;
      entity_id: string | null;
      source_polling_run_id: string | null;
      target_polling_run_id: string | null;
    }>(
      database,
      remoteSyncStatements.selectBootstrapActivationEvidence,
      [bootstrapRunId],
      `Sync Bootstrap run ${bootstrapRunId} was not found`,
    );
    if (
      run.target_system_id === null ||
      run.entity_id === null ||
      run.source_polling_run_id === null ||
      run.target_polling_run_id === null
    ) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Sync Bootstrap run ${bootstrapRunId} lacks activation evidence`,
      );
    }
    const sourceLogs = await selectAll<{
      external_id: string;
      payload: string | Record<string, unknown>;
      transfer_projection: string | Record<string, unknown>;
    }>(
      database,
      remoteSyncStatements.selectBootstrapActivationLogs,
      [run.source_polling_run_id, run.source_system_id, run.entity_id],
    );
    const sourceLogsByExternalId = new Map(
      sourceLogs.map((log) => [log.external_id, log]),
    );
    const targetLogs = await selectAll<{
      external_id: string;
      transfer_projection: string | Record<string, unknown>;
    }>(
      database,
      remoteSyncStatements.selectBootstrapActivationProjections,
      [run.target_polling_run_id, run.target_system_id, run.entity_id],
    );
    const targetLogsByExternalId = new Map(
      targetLogs.map((log) => [log.external_id, log]),
    );
    const outcomes = await selectAll<{
      system_id: string;
      external_id: string;
      outcome: string;
      proposal: string | Record<string, unknown>;
    }>(
      database,
      remoteSyncStatements.selectSyncBootstrapOutcomesByBootstrapRunId,
      [bootstrapRunId],
    );
    const records = outcomes.flatMap((outcome) => {
      if (outcome.system_id !== run.source_system_id) return [];
      const sourceLog = sourceLogsByExternalId.get(outcome.external_id);
      if (sourceLog === undefined) return [];
      const proposal = parseJsonObject(outcome.proposal, 'bootstrap proposal');
      const approvedMapping = asOptionalObject(proposal.approvedMapping);
      const targetSystemRecordId =
        typeof approvedMapping?.targetSystemRecordId === 'string'
          ? approvedMapping.targetSystemRecordId
          : typeof proposal.approvedTargetSystemRecordId === 'string'
            ? proposal.approvedTargetSystemRecordId
            : typeof proposal.targetSystemRecordId === 'string'
              ? proposal.targetSystemRecordId
              : undefined;
      if (
        outcome.outcome !== 'PLANNED_CREATE' &&
        outcome.outcome !== 'AUTO_MATCH' &&
        targetSystemRecordId === undefined
      ) return [];
      const targetLog = targetSystemRecordId === undefined
        ? undefined
        : targetLogsByExternalId.get(targetSystemRecordId);
      if (targetSystemRecordId !== undefined && targetLog === undefined) {
        throw new Error(
          `Approved Target System Record ${targetSystemRecordId} ` +
            'was not found in the Canonical Entity snapshot',
        );
      }
      return [{
        sourceSystemRecordId: sourceLog.external_id,
        sourcePayload: parseJsonObject(sourceLog.payload, 'source payload'),
        desiredProjection: parseJsonObject(
          sourceLog.transfer_projection,
          'desired projection',
        ),
        ...(targetLog === undefined
          ? {}
          : {
              targetSystemRecordId: targetLog.external_id,
              deliveredProjection: parseJsonObject(
                targetLog.transfer_projection,
                'delivered projection',
              ),
            }),
        sourcePollingRunId: run.source_polling_run_id!,
        targetPollingRunId: run.target_polling_run_id!,
      }];
    });
    return {
      sourceSystemId: run.source_system_id,
      targetSystemId: run.target_system_id,
      entityId: run.entity_id,
      records,
    };
  }

  private async advanceBootstrapIfReady(
    database: SyncDatabase,
    bootstrapRunId: string,
  ): Promise<void> {
    const open = await selectOne<{ present: number }>(
      database,
      remoteSyncStatements.selectOpenBootstrapReviewCase,
      [bootstrapRunId],
    );
    await execute(database, remoteSyncStatements.advanceBootstrapRunPhase, [
      open === undefined ? 'AWAITING_ACTIVATION' : 'AWAITING_REVIEW',
      bootstrapRunId,
    ]);
  }

  private async latestBootstrapIn(
    database: SyncDatabase,
    processName: string,
  ): Promise<{ id: string } | undefined> {
    return selectOne(
      database,
      remoteSyncStatements.selectLatestBootstrapRunId,
      [processName],
    );
  }

  private async bootstrapRequired(
    database: SyncDatabase,
    processName: string,
  ): Promise<boolean> {
    const latest = await selectOne<{ status: string }>(
      database,
      remoteSyncStatements.selectLatestBootstrapStatus,
      [processName],
    );
    const schedule = await selectOne<{ bootstrap_policy: string }>(
      database,
      remoteSyncStatements.selectBootstrapPolicy,
      [processName],
    );
    const successful = await selectOne(
      database,
      remoteSyncStatements.selectSuccessfulBootstrapRun,
      [processName],
    );
    return engineSyncBootstrapRequired({
      policy: schedule?.bootstrap_policy as
        | 'none'
        | 'required-once'
        | undefined,
      latestStatus: latest?.status as SyncPersistenceBootstrapInspection['phase']
        | undefined,
      hasActiveRun: latest !== undefined &&
        ['BOOTSTRAPPING', 'AWAITING_REVIEW', 'AWAITING_ACTIVATION']
          .includes(latest.status),
      hasSuccessfulRun: successful !== undefined,
    });
  }

  private async requireSchedule(processName: string): Promise<ScheduleRow> {
    return this.requireScheduleIn(this.#database, processName);
  }

  private async requireScheduleIn(
    database: SyncDatabase,
    processName: string,
  ): Promise<ScheduleRow> {
    return requireOne(
      database,
      remoteSyncStatements.selectSyncSchedule,
      [processName],
      `Sync Schedule ${processName} was not found`,
    );
  }

  private async scheduleInspection(
    row: ScheduleRow,
    now: Date,
  ): Promise<SyncScheduleInspection> {
    return {
      processName: row.process_name,
      revision: scheduleRevision(row),
      enabled: booleanValue(row.enabled),
      recurrence: parseJsonObject(row.recurrence, 'schedule recurrence') as
        SyncScheduleInspection['recurrence'],
      timeZone: row.time_zone,
      nextDueAt: timestamp(row.next_due_at),
      due: booleanValue(row.enabled) &&
        Date.parse(timestamp(row.next_due_at)) <= now.getTime(),
      lastOccurrenceAt: row.last_occurrence_at === null
        ? undefined
        : timestamp(row.last_occurrence_at),
      activeRunId: row.active_run_id ?? undefined,
      bootstrapGate: {
        policy: row.bootstrap_policy,
        required: await this.bootstrapRequired(
          this.#database,
          row.process_name,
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

function execute(
  database: SyncDatabase,
  operation: RemoteSyncPersistenceWriteStatement,
  parameters: readonly unknown[] = [],
): Promise<{ rows: Row[]; affectedRows: number }> {
  return database.write === undefined
    ? database.execute(operation, parameters)
    : database.write(operation, parameters);
}

async function selectOne<RowType extends object>(
  database: SyncDatabase,
  operation: RemoteSyncPersistenceReadStatement,
  parameters: readonly unknown[] = [],
): Promise<RowType | undefined> {
  const result = await read(database, operation, parameters);
  return result.rows[0] as
    | RowType
    | undefined;
}

async function selectAll<RowType extends object>(
  database: SyncDatabase,
  operation: RemoteSyncPersistenceReadStatement,
  parameters: readonly unknown[] = [],
): Promise<RowType[]> {
  const result = await read(database, operation, parameters);
  return result.rows as
    RowType[];
}

function read<RowType extends Row>(
  database: SyncDatabase,
  operation: RemoteSyncPersistenceReadStatement,
  parameters: readonly unknown[],
): Promise<{ rows: RowType[]; affectedRows: number }> {
  return database.read === undefined
    ? database.execute<RowType>(operation, parameters)
    : database.read<RowType>(operation, parameters);
}

async function requireOne<RowType extends object>(
  database: SyncDatabase,
  operation: RemoteSyncPersistenceReadStatement,
  parameters: readonly unknown[],
  message: string,
  code: 'CORRUPT_STATE' | 'INVALID_PHASE' = 'INVALID_PHASE',
): Promise<RowType> {
  const row = await selectOne<RowType>(database, operation, parameters);
  if (row === undefined) {
    if (code === 'CORRUPT_STATE') {
      throw new SyncPersistenceCommandError(code, message);
    }
    throw new Error(message);
  }
  return row;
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

async function advancePostgresSyncProcess(
  database: SyncDatabase,
  input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
): Promise<SyncPersistenceOccurrenceResult> {
  const run = await database.syncLifecycle.loadRunForUpdate(input.syncRunId);
  assertEngineSyncRunLease({
    syncRunId: input.syncRunId,
    phase: run?.phase,
    leaseOwner: run?.lease_owner,
    leaseExpiresAt: run?.lease_expires_at === null ||
        run?.lease_expires_at === undefined
      ? run?.lease_expires_at
      : timestamp(run.lease_expires_at),
    completedAt: run?.completed_at === null ||
        run?.completed_at === undefined
      ? run?.completed_at
      : timestamp(run.completed_at),
    expectedLeaseOwner: input.leaseOwner,
    ...(input.leaseFenceAt === undefined
      ? {}
      : { leaseFenceAt: input.leaseFenceAt }),
  });
  const polling = input.phase === 'RECONCILING'
    ? await selectOne(
      database,
      remoteSyncStatements.selectReconciliationPollingPrerequisite,
      [input.pollingRunId ?? '', input.syncRunId],
    )
    : undefined;
  const reconciliation = input.phase === 'ACTIONS_READY' &&
    input.pollingRunId !== undefined &&
    input.reconciliationRunId !== undefined
    ? await selectOne(
          database,
          remoteSyncStatements.selectReconciliationRunsBySyncRunIdAndId,
          [
            input.pollingRunId,
            input.syncRunId,
            input.reconciliationRunId,
          ],
        )
    : undefined;
  assertEngineSyncOccurrenceTransition({
    syncRunId: input.syncRunId,
    currentPhase: run.phase,
    requestedPhase: input.phase,
    pollingComplete: polling !== undefined,
    reconciliationComplete: reconciliation !== undefined,
  });
  const affectedRows = await database.syncLifecycle.updateRunPhase({
    syncRunId: input.syncRunId,
    phase: input.phase,
    leaseOwner: input.leaseOwner,
    leaseFenceAt: input.leaseFenceAt,
  });
  if (affectedRows !== 1) {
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

function scheduleRevision(row: ScheduleRow): string {
  return String(row.revision);
}

function scheduleRegistration(row: ScheduleRow): SyncScheduleRegistration {
  return {
    processName: row.process_name,
    sourceSystem: row.source_system,
    eventType: row.event_type,
    bootstrapPolicy: row.bootstrap_policy,
    revision: scheduleRevision(row),
    recurrence: parseJsonObject(row.recurrence, 'schedule recurrence') as
      SyncScheduleRegistration['recurrence'],
    timeZone: row.time_zone,
    enabled: booleanValue(row.enabled),
    nextDueAt: timestamp(row.next_due_at),
    lastOccurrenceAt: row.last_occurrence_at === null
      ? undefined
      : timestamp(row.last_occurrence_at),
    activeRunId: row.active_run_id ?? undefined,
  };
}

function rejectedRun(
  processName: string,
  reason: Extract<ManualSyncRunRequest, { accepted: false }>['reason'],
  extra: { activeRunId?: string; existingRunId?: string } = {},
): Extract<ManualSyncRunRequest, { accepted: false }> {
  return {
    accepted: false,
    status: 'REJECTED',
    processName,
    reason,
    ...extra,
  };
}

function rejectedObservation(generation: number): DesireObservationResult {
  return { accepted: false, generation, superseded: false };
}

function buildProposal(
  record: SyncBootstrapReport['records'][number],
  evidence: Record<string, unknown>,
  logs: readonly {
    system_id: string;
    external_id: string;
    transfer_projection: string | Record<string, unknown>;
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
    const source = logs.find(({ system_id, external_id }) =>
      system_id === sourceSystemId && external_id === record.externalId
    );
    return {
      kind: 'CREATE',
      sourceSystemRecordId: record.externalId,
      payload: source === undefined
        ? {}
        : parseJsonObject(source.transfer_projection, 'transfer projection'),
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
  const source = logs.find(({ system_id, external_id }) =>
    system_id === sourceSystemId && external_id === sourceRecordId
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
      : parseJsonObject(source.transfer_projection, 'transfer projection'),
  };
}

function retainBootstrapReviewDecision(
  previous: BootstrapReviewDecisionRow | undefined,
  evidence: Record<string, unknown>,
  proposal: Record<string, unknown>,
  report: SyncBootstrapReport,
  record: SyncBootstrapReport['records'][number],
): {
  valid: boolean;
  state: 'OPEN' | 'RESOLVED';
  proposal: Record<string, unknown>;
  decision: string | null;
  decisionReason: string | null;
  reviewer: string | null;
  decidedAt: string | null;
  sourcePollingRunId: string | null;
  targetPollingRunId: string | null;
  approvedMapping?: {
    sourceSystemRecordId: string;
    targetSystemRecordId: string;
    mappingKey: string;
  };
  approvedClassification?: 'UNMANAGED';
} {
  if (previous === undefined) {
    return {
      valid: false,
      state: 'OPEN',
      proposal,
      decision: null,
      decisionReason: null,
      reviewer: null,
      decidedAt: null,
      sourcePollingRunId: null,
      targetPollingRunId: null,
    };
  }
  const previousEvidence = parseJsonObject(
    previous.evidence,
    'bootstrap evidence',
  );
  const previousProposal = parseJsonObject(
    previous.proposal,
    'bootstrap proposal',
  );
  const sourceMatches =
    record.outcome === 'UNMANAGED' ||
    previous.approved_source_polling_run_id === report.sourcePollingRunId;
  const valid = booleanValue(previous.approval_valid) &&
    previous.approved_target_polling_run_id === report.targetPollingRunId &&
    sourceMatches &&
    engineBootstrapReviewEvidenceMatches(
      previousEvidence,
      evidence,
      previousProposal,
      proposal,
    );
  if (!valid) {
    const previousHistory = previousProposal.decisionHistory;
    if (previousHistory !== undefined && !Array.isArray(previousHistory)) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        'Bootstrap review case decision history must be an array',
      );
    }
    const history = previousHistory === undefined ? [] : [...previousHistory];
    if (booleanValue(previous.approval_valid) && previous.decision !== null) {
      history.push({
        decision: previous.decision,
        reason: previous.decision_reason,
        reviewer: previous.reviewer,
        decidedAt: previous.decided_at === null
          ? null
          : timestamp(previous.decided_at),
        sourcePollingRunId: previous.approved_source_polling_run_id,
        targetPollingRunId: previous.approved_target_polling_run_id,
      });
    }
    return {
      valid: false,
      state: 'OPEN',
      proposal: history.length === 0
        ? proposal
        : { ...proposal, decisionHistory: history },
      decision: null,
      decisionReason: null,
      reviewer: null,
      decidedAt: null,
      sourcePollingRunId: null,
      targetPollingRunId: null,
    };
  }
  const retainedProposal = { ...proposal };
  for (const field of [
    'approvedSourceSystemRecordId',
    'approvedTargetSystemRecordId',
    'rejectedSourceSystemRecordId',
    'rejectedTargetSystemRecordId',
    'approvedClassification',
    'reviewer',
    'reason',
    'reviewedAt',
    'pairingDecisions',
    'decisionHistory',
  ] as const) {
    if (previousProposal[field] !== undefined) {
      retainedProposal[field] = previousProposal[field];
    }
  }
  const approvedMapping =
    previous.decision === 'APPROVE_MAPPING' &&
    typeof previousProposal.approvedSourceSystemRecordId === 'string' &&
    typeof previousProposal.approvedTargetSystemRecordId === 'string'
      ? {
          sourceSystemRecordId:
            previousProposal.approvedSourceSystemRecordId,
          targetSystemRecordId:
            previousProposal.approvedTargetSystemRecordId,
          mappingKey: 'System Record ID',
        }
      : undefined;
  const approvedClassification =
    previous.decision === 'CLASSIFY_TARGET_ONLY'
      ? 'UNMANAGED' as const
      : undefined;
  return {
    valid: true,
    state: 'RESOLVED',
    proposal: retainedProposal,
    decision: previous.decision,
    decisionReason: previous.decision_reason,
    reviewer: previous.reviewer,
    decidedAt: previous.decided_at === null
      ? null
      : timestamp(previous.decided_at),
    sourcePollingRunId: previous.approved_source_polling_run_id,
    targetPollingRunId: previous.approved_target_polling_run_id,
    ...(approvedMapping === undefined ? {} : { approvedMapping }),
    ...(approvedClassification === undefined
      ? {}
      : { approvedClassification }),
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

function stringifyJson(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function asOptionalObject(
  value: unknown,
): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function booleanValue(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
}

function assertTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
  } catch (error) {
    throw new Error(`Invalid IANA time zone "${timeZone}"`, { cause: error });
  }
}

function timestamp(value: string | Date): string {
  return normalizeRemoteTimestamp(value);
}

function errorMessage(error: unknown): string {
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

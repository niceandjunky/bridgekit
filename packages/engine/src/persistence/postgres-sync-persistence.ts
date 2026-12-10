// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { validateActionDependencies } from '../contracts/action-dependency.js';
import {
  EntityPersistenceRegistry,
  emptyAsyncEntityPersistenceContribution,
  type AsyncEntityPersistenceContribution,
  type AsyncEntityPersistenceDatabase,
} from '../contracts/entity-persistence.js';
import {
  compareSourceVersions,
  parseObservationMetadata,
  sourceVersionFromObservation,
  type DesireObservation,
  type DesireObservationResult,
} from '../contracts/desire-generation.js';
import {
  isSyncPersistenceContributionRegistration,
  SyncPersistenceCommandError,
  type AcquirePollingInput,
  type ActivateSyncBootstrapCommand,
  type BeginSyncBootstrapCommand,
  type ClassifySyncBootstrapTargetOnlyCommand,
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
  type RequestManualSyncRunInput,
  type ReviewSyncBootstrapPairingCommand,
  type StartSyncBootstrapCommand,
  type SyncBootstrapActivationContribution,
  type SyncBootstrapInspectionReviewCase,
  type SyncBootstrapReport,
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
import { nextOccurrence } from '../sync/schedule.js';
import type { SyncScheduleRegistration } from '../contracts/sync-schedule.js';
import type {
  AsyncAppPersistenceTransaction,
  AsyncPersistenceModule,
  CompleteSyncClaimCommand,
  SetSyncProcessPhaseCommand,
  SyncPersistenceContributionsProvider,
} from './database.js';

type SyncDatabase =
  | AsyncEntityPersistenceDatabase
  | AsyncAppPersistenceTransaction;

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

export interface PostgresSyncPersistenceOptions {
  readonly entityPersistence?: AsyncEntityPersistenceContribution;
  readonly contributions?: SyncPersistenceContributionsProvider;
}

export function createPostgresSyncPersistence(
  database: SyncDatabase,
  entityPersistenceOrOptions:
    | AsyncEntityPersistenceContribution
    | PostgresSyncPersistenceOptions = {},
  contributions?: SyncPersistenceContributionsProvider,
): PostgresSyncPersistenceModule {
  return new PostgresSyncPersistenceModule(
    database,
    entityPersistenceOrOptions,
    contributions,
  );
}

export class PostgresSyncPersistenceModule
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
      | PostgresSyncPersistenceOptions = {},
    contributions?: SyncPersistenceContributionsProvider,
  ) {
    this.#database = database;
    const isEntityPersistence =
      'asynchronous' in entityPersistenceOrOptions &&
      entityPersistenceOrOptions.asynchronous === true;
    const options = entityPersistenceOrOptions as PostgresSyncPersistenceOptions;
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
        `SELECT * FROM sync_schedules
         WHERE process_name = ? FOR UPDATE`,
        [processName],
        `Sync Schedule ${processName} was not found`,
      );
      const required = await this.bootstrapRequired(database, processName);
      const previousIntent = current.bootstrap_was_enabled ??
        Number(booleanValue(current.enabled));
      const desired = Number(enabled);
      const revisionIncrement =
        Number(previousIntent) === desired ? 0 : 1;
      await execute(database, `
        UPDATE sync_schedules
        SET bootstrap_was_enabled = ?,
            enabled = ?,
            revision = revision + ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `, [
        required ? desired : null,
        required ? 0 : desired,
        revisionIncrement,
        processName,
      ]);
      if (enabled && current.active_run_id === null) {
        const recurrence = parseJsonObject(
          current.recurrence,
          'schedule recurrence',
        ) as SyncScheduleRegistration['recurrence'];
        await execute(database, `
          UPDATE sync_schedules
          SET next_due_at = ?, updated_at = CURRENT_TIMESTAMP
          WHERE process_name = ?
        `, [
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
        `SELECT * FROM sync_schedules
         WHERE process_name = ? FOR UPDATE`,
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
      await execute(database, `
        UPDATE sync_schedules
        SET recurrence = ?, time_zone = ?, next_due_at = ?,
            revision = revision + 1,
            updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `, [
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
        `SELECT * FROM sync_schedules
         WHERE process_name = ? FOR UPDATE`,
        [input.processName],
      );
      if (schedule === undefined) {
        return rejectedRun(input.processName, 'SCHEDULE_NOT_REGISTERED');
      }
      if (await this.bootstrapRequired(database, input.processName)) {
        return rejectedRun(input.processName, 'BOOTSTRAP_REQUIRED');
      }
      if (!booleanValue(schedule.enabled)) {
        return rejectedRun(input.processName, 'SCHEDULE_DISABLED');
      }
      if (schedule.active_run_id !== null) {
        return rejectedRun(
          input.processName,
          'ACTIVE_RUN',
          { activeRunId: schedule.active_run_id },
        );
      }
      const occurrenceAt = (input.requestedAt ?? new Date()).toISOString();
      const existing = await selectOne<{ id: string }>(
        database,
        `SELECT id FROM sync_runs
         WHERE process_name = ? AND scheduled_occurrence_at = ?`,
        [input.processName, occurrenceAt],
      );
      if (existing !== undefined) {
        return rejectedRun(
          input.processName,
          'OCCURRENCE_EXISTS',
          { existingRunId: existing.id },
        );
      }
      const runId = randomUUID();
      const triggerId = randomUUID();
      await execute(database, `
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload,
          status, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, 'pending', ?)
      `, [
        triggerId,
        schedule.source_system,
        schedule.event_type,
        `manual:${input.processName}:${occurrenceAt}`,
        JSON.stringify({
          processName: input.processName,
          scheduledOccurrenceAt: occurrenceAt,
          manual: true,
        }),
        `${triggerId}#trigger`,
      ]);
      await execute(database, `
        INSERT INTO sync_runs (
          id, process_name, scheduled_occurrence_at, trigger_id
        ) VALUES (?, ?, ?, ?)
      `, [runId, input.processName, occurrenceAt, triggerId]);
      await execute(database, `
        UPDATE sync_schedules
        SET active_run_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `, [runId, input.processName]);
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
    const row = await selectOne<{ internal_id: string }>(
      this.#database,
      `SELECT internal_id FROM mappings
       WHERE entity_id = ?
         AND system_id IN (?, 'system-' || ?)
         AND external_id = ?
         AND state = 'MAPPED'
       LIMIT 1`,
      [entityId, systemId, systemId, externalId],
    );
    return row?.internal_id;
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
      validateActionDependencies(input.actions);
      for (const mapping of input.mappings) {
        await this.replaceMapping(
          database,
          mapping.entityId,
          mapping.internalId,
          mapping.systemId,
          mapping.externalId,
        );
      }
      for (const action of input.actions) {
        await execute(database, `
          INSERT INTO actions (
            id, transaction_id, action_index, target_system,
            transformed_payload, status, idempotency_key, operation,
            target_id, mapping_intent, dependency_action_indexes
          ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)
          ON CONFLICT(transaction_id, action_index) DO UPDATE SET
            target_system = excluded.target_system,
            transformed_payload = excluded.transformed_payload,
            status = excluded.status,
            idempotency_key = excluded.idempotency_key,
            operation = excluded.operation,
            target_id = excluded.target_id,
            mapping_intent = excluded.mapping_intent,
            dependency_action_indexes = excluded.dependency_action_indexes,
            updated_at = CURRENT_TIMESTAMP
        `, [
          `${input.transactionId}:${action.actionIndex}`,
          input.transactionId,
          action.actionIndex,
          action.targetSystem,
          stringifyJson(action.transformedPayload),
          `${input.transactionId}#${action.actionIndex}#action`,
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
      for (const desire of input.desires) {
        if (desire.observed) {
          await this.linkActionToDesire(database, {
            ...desire.identity,
            transactionId: input.transactionId,
            actionIndex: desire.actionIndex,
          });
        } else {
          const current = await selectOne<{
            source_system_id: string;
            source_external_id: string;
            generation: number;
          }>(
            database,
            `SELECT source_system_id, source_external_id, generation
             FROM desire_observations
             WHERE entity_id = ? AND internal_id = ?
               AND target_system_id = ?
             ORDER BY generation DESC LIMIT 1`,
            [desire.entityId, desire.internalId, desire.targetSystemId],
          );
          if (current !== undefined) {
            await this.linkActionToDesire(database, {
              transactionId: input.transactionId,
              actionIndex: desire.actionIndex,
              entityId: desire.entityId,
              internalId: desire.internalId,
              sourceSystemId: current.source_system_id,
              sourceExternalId: current.source_external_id,
              targetSystemId: desire.targetSystemId,
              generation: current.generation,
            });
          }
        }
      }
      await execute(database, `
        UPDATE triggers
        SET status = 'processed'
        WHERE id = ?
      `, [input.transactionId]);
      await this.completeSyncProcessIn(database, input.transactionId);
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
    const completed = await this.getCompletedPollingRun(
      input.system.id,
      input.entity.id,
      input.syncRunId,
    );
    if (completed !== undefined) {
      return this.pollingResult('COMPLETE_POLLING', completed.pollingRunId);
    }
    await this.ensurePollingEntities(input.system, input.entity);
    await execute(this.#database, `
      INSERT INTO polling_runs (
        id, system_id, entity_id, record_count, status
      ) VALUES (?, ?, ?, 0, 'RUNNING')
      ON CONFLICT(id) DO NOTHING
    `, [input.pollingRunId, input.system.id, input.entity.id]);
    await requireOne(
      this.#database,
      `SELECT 1 AS present FROM polling_runs
       WHERE id = ? AND system_id = ? AND entity_id = ?
         AND status = 'RUNNING'`,
      [input.pollingRunId, input.system.id, input.entity.id],
      `Poll Run ${input.pollingRunId} cannot be resumed`,
    );
    try {
      const records = await input.loadRecords();
      if (records.length === 0 && input.allowEmptySnapshot !== true) {
        throw new Error(input.emptySnapshotMessage);
      }
      await this.transaction(async (database) => {
        await requireOne(
          database,
          `SELECT 1 AS present FROM polling_runs
           WHERE id = ? AND system_id = ? AND entity_id = ?
             AND status = 'RUNNING' FOR UPDATE`,
          [input.pollingRunId, input.system.id, input.entity.id],
          `Poll Run ${input.pollingRunId} cannot publish its snapshot`,
        );
        const existing = await selectOne<{ id: string }>(
          database,
          `SELECT id FROM polling_runs
           WHERE system_id = ? AND entity_id = ? AND sync_run_id = ?
             AND status = 'SUCCESS' LIMIT 1`,
          [input.system.id, input.entity.id, input.syncRunId],
        );
        if (existing !== undefined) return;
        await this.publishPollingRun(
          database,
          input,
          records,
        );
      });
      const published = await this.getCompletedPollingRun(
        input.system.id,
        input.entity.id,
        input.syncRunId,
      );
      return this.pollingResult(
        'COMPLETE_POLLING',
        published?.pollingRunId ?? input.pollingRunId,
      );
    } catch (error) {
      const message = errorMessage(error);
      try {
        await execute(this.#database, `
          UPDATE polling_runs
          SET status = 'FAILED', error_message = ?,
              completed_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `, [message, input.pollingRunId]);
      } catch (loggingError) {
        throw new Error(
          `${input.failureName}: ${message}; polling failure logging failed: ` +
            errorMessage(loggingError),
          { cause: loggingError },
        );
      }
      throw new Error(`${input.failureName}: ${message}`, { cause: error });
    }
  }

  public async getSyncProcessContributionEvidence(
    transactionId: string,
  ): Promise<SyncProcessContributionEvidence> {
    const row = await requireOne<{ raw_payload: string }>(
      this.#database,
      'SELECT raw_payload FROM triggers WHERE id = ?',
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
    const row = await requireOne<{
      status: string;
      matched_count: number;
      unmapped_count: number;
      pending_manual_review_count: number;
      policy_satisfied: number | boolean | null;
    }>(
      this.#database,
      `SELECT status, matched_count, unmapped_count,
              pending_manual_review_count, policy_satisfied
       FROM reconciliation_runs WHERE id = ?`,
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
      `SELECT id, sync_run_id, status FROM sync_bootstrap_runs
       WHERE process_name = ?
       ORDER BY started_at DESC, id DESC LIMIT 1`,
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
      `SELECT source_polling_run_id, target_polling_run_id
       FROM sync_bootstrap_runs
       WHERE id = ? AND source_polling_run_id IS NOT NULL
         AND target_polling_run_id IS NOT NULL`,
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
      `SELECT id, record_count FROM polling_runs
       WHERE system_id = ? AND entity_id = ? AND sync_run_id = ?
         AND status = 'SUCCESS' LIMIT 1`,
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
      `SELECT id FROM polling_runs
       WHERE system_id = ? AND entity_id = ? AND status = 'SUCCESS'
       ORDER BY completed_at DESC, started_at DESC, id DESC LIMIT 1`,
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
      `WITH latest_poll AS (
         SELECT id FROM polling_runs
         WHERE system_id = ? AND entity_id = ? AND status = 'SUCCESS'
         ORDER BY completed_at DESC, started_at DESC, id DESC LIMIT 1
       )
       SELECT id, system_id, external_id, identifier, payload,
              transfer_projection, observation_metadata, polling_run_id
       FROM sync_logs
       WHERE polling_run_id = (SELECT id FROM latest_poll)
       ORDER BY external_id`,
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
      `SELECT id, system_id, external_id, identifier, payload,
              transfer_projection, observation_metadata, polling_run_id
       FROM sync_logs
       WHERE polling_run_id = ? AND system_id = ? AND entity_id = ?
       ORDER BY external_id`,
      [pollingRunId, systemId, entityId],
    );
  }

  public async findReconciliationIdentity(
    entityId: string,
    log: PersistedSyncLog,
    state: ReconciliationState | 'ACTIVE' | 'ARCHIVED',
  ): Promise<string | undefined> {
    const parameters: unknown[] = [entityId, log.system_id, log.external_id];
    const stateSql = state === 'ACTIVE' ? `state != 'ARCHIVED'` : 'state = ?';
    if (state !== 'ACTIVE') parameters.push(state);
    const row = await selectOne<{ internal_id: string }>(
      this.#database,
      `SELECT internal_id FROM mappings
       WHERE entity_id = ? AND system_id = ? AND external_id = ?
         AND ${stateSql}
       ORDER BY CASE state WHEN 'MAPPED' THEN 0
         WHEN 'PENDING_MANUAL_REVIEW' THEN 1 ELSE 2 END,
         updated_at DESC LIMIT 1`,
      parameters,
    );
    return row?.internal_id;
  }

  public async countExclusiveMappingViolations(entityId: string): Promise<number> {
    const row = await requireOne<{ count: number | string }>(
      this.#database,
      `SELECT COUNT(*) AS count FROM (
         SELECT internal_id FROM mappings
         WHERE entity_id = ? AND state = 'MAPPED'
         GROUP BY system_id, internal_id HAVING COUNT(*) > 1
       ) AS violations`,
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
      `SELECT 1 AS present FROM mappings
       WHERE entity_id = ? AND system_id = ? AND internal_id = ?
         AND external_id != ? AND state = 'MAPPED' LIMIT 1`,
      [entityId, log.system_id, internalId, log.external_id],
    )) !== undefined;
  }

  public async hasActiveSyncMapping(
    entityId: string,
    internalId: string,
  ): Promise<boolean> {
    return (await selectOne(
      this.#database,
      `SELECT 1 AS present FROM mappings
       WHERE entity_id = ? AND internal_id = ? AND state = 'MAPPED'
       LIMIT 1`,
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
      `SELECT desire_entity_id, desire_source_system_id,
              desire_source_external_id, desire_target_system_id,
              desire_generation, status, delivery_phase
       FROM actions WHERE id = ?`,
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
      `SELECT generation FROM desire_observations
       WHERE entity_id = ? AND source_system_id = ?
         AND source_external_id = ? AND target_system_id = ?`,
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
        `SELECT ambiguous FROM action_delivery_attempts
         WHERE action_id = ?
         ORDER BY attempt_number DESC, id DESC LIMIT 1`,
        [actionId],
      );
      return booleanValue(latest?.ambiguous);
    }
    return (await selectOne(
      this.#database,
      `SELECT 1 AS present FROM actions
       WHERE desire_entity_id = ? AND desire_source_system_id = ?
         AND desire_source_external_id = ? AND desire_target_system_id = ?
         AND desire_generation < ? AND status IN ('PENDING', 'PROCESSING')
       LIMIT 1`,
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
        'SELECT id FROM actions WHERE transaction_id = ? FOR UPDATE',
        [transactionId],
      );
      const result = await selectOne<{
        total: number | string;
        success: number | string;
        failed: number | string;
      }>(
        database,
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS success,
                SUM(CASE WHEN status IN ('FAILED', 'SUPERSEDED')
                         THEN 1 ELSE 0 END) AS failed
         FROM actions WHERE transaction_id = ?`,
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
        await execute(database, `
          UPDATE sync_bootstrap_runs
          SET delivery_status = ?
          WHERE id = ?
        `, [status, transactionId]);
      }
      const trigger = await selectOne<{
        trigger_status: string;
        action_count: number | string;
        pending: number | string;
      }>(
        database,
        `SELECT triggers.status AS trigger_status,
                COUNT(actions.id) AS action_count,
                SUM(CASE WHEN actions.status IN ('PENDING', 'PROCESSING')
                         THEN 1 ELSE 0 END) AS pending
         FROM triggers LEFT JOIN actions
           ON actions.transaction_id = triggers.id
         WHERE triggers.id = ? GROUP BY triggers.id`,
        [transactionId],
      );
      if (trigger !== undefined && Number(trigger.pending ?? 0) === 0) {
        await execute(database, `
          UPDATE triggers SET status = ? WHERE id = ?
        `, [trigger.trigger_status, transactionId]);
      }
      const syncRun = await selectOne<{ id: string }>(
        database,
        `SELECT id FROM sync_runs WHERE trigger_id = ?
           AND phase IN ('COMPLETE', 'PARTIAL', 'ACTIONS_READY')`,
        [transactionId],
      );
      if (syncRun !== undefined) {
        const aggregate = await selectOne<{
          has_review: number | boolean;
          has_incomplete_action: number | boolean;
        }>(
          database,
          `SELECT EXISTS (
             SELECT 1 FROM sync_logs
             WHERE sync_run_id = ?
               AND reconciliation_state = 'PENDING_MANUAL_REVIEW'
           ) AS has_review,
           EXISTS (
             SELECT 1 FROM actions
             WHERE transaction_id = ?
               AND status != 'SUCCESS'
           ) AS has_incomplete_action`,
          [syncRun.id, transactionId],
        );
        await execute(database, `
          UPDATE sync_runs
          SET phase = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `, [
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
      `SELECT process_name
       FROM sync_schedules
       WHERE process_name = ?
       FOR UPDATE`,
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
    return this.transaction(async (database) => {
      await advancePostgresSyncProcess(database, {
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        phase: 'RECONCILING',
        pollingRunId: input.pollingRunId,
        ...(input.leaseFenceAt === undefined
          ? {}
          : { leaseFenceAt: input.leaseFenceAt }),
      });
      await execute(database, `
        INSERT INTO reconciliation_runs (
          id, source_system_id, target_system_id, entity_id,
          matched_count, unmapped_count, pending_manual_review_count,
          status, policy_satisfied, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(id) DO UPDATE SET
          matched_count = EXCLUDED.matched_count,
          unmapped_count = EXCLUDED.unmapped_count,
          pending_manual_review_count =
            EXCLUDED.pending_manual_review_count,
          status = EXCLUDED.status,
          policy_satisfied = EXCLUDED.policy_satisfied,
          completed_at = EXCLUDED.completed_at
      `, [
        input.reconciliationRunId,
        input.sourceSystemId,
        input.targetSystemId,
        input.entityId,
        input.result.matchedCount,
        input.result.unmappedCount,
        input.result.pendingManualReviewCount,
        input.result.status,
        input.result.policySatisfied ? 1 : 0,
      ]);
      return advancePostgresSyncProcess(database, {
        syncRunId: input.syncRunId,
        leaseOwner: input.leaseOwner,
        phase: 'ACTIONS_READY',
        pollingRunId: input.pollingRunId,
        reconciliationRunId: input.reconciliationRunId,
        ...(input.leaseFenceAt === undefined
          ? {}
          : { leaseFenceAt: input.leaseFenceAt }),
      });
    });
  }

  public async getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): Promise<{
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined> {
    const row = await selectOne<{
      external_id: string;
      delivered_projection: string | Record<string, unknown> | null;
    }>(
      this.#database,
      `SELECT mappings.external_id,
              desired_projections.delivered_projection
       FROM mappings LEFT JOIN desired_projections
         ON desired_projections.entity_id = mappings.entity_id
        AND desired_projections.internal_id = mappings.internal_id
        AND desired_projections.target_system_id = mappings.system_id
       WHERE mappings.entity_id = ? AND mappings.internal_id = ?
         AND mappings.system_id = ? AND mappings.state = 'MAPPED'
       LIMIT 1`,
      [entityId, internalId, targetSystemId],
    );
    return row === undefined
      ? undefined
      : {
          externalId: row.external_id,
          deliveredProjection: row.delivered_projection === null
            ? undefined
            : parseJsonObject(row.delivered_projection, 'delivered projection'),
        };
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

  public async startBootstrap(
    input: Omit<StartSyncBootstrapCommand, 'kind'>,
  ): Promise<SyncPersistenceBootstrapInspection> {
    return this.executeBootstrap({ kind: 'START_BOOTSTRAP', ...input });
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

  public activateBootstrap(
    input: Omit<ActivateSyncBootstrapCommand, 'kind'>,
  ): Promise<SyncPersistenceBootstrapInspection> {
    return this.executeBootstrap({ kind: 'ACTIVATE_BOOTSTRAP', ...input });
  }

  public refreshBootstrap(
    input: Omit<RefreshSyncBootstrapCommand, 'kind'>,
  ): Promise<SyncPersistenceBootstrapRefreshInspection> {
    return this.refreshBootstrapIn({ kind: 'REFRESH_BOOTSTRAP', ...input });
  }

  public reviewBootstrapPairing(
    input: ReviewSyncBootstrapPairingCommand,
  ): Promise<SyncPersistenceBootstrapInspection> {
    return this.executeBootstrap(input);
  }

  public classifyBootstrapTargetOnly(
    input: Omit<ClassifySyncBootstrapTargetOnlyCommand, 'kind'>,
  ): Promise<SyncPersistenceBootstrapInspection> {
    return this.executeBootstrap({
      kind: 'CLASSIFY_BOOTSTRAP_TARGET_ONLY',
      ...input,
    });
  }

  private async inspectBootstrapIn(
    database: SyncDatabase,
    input: InspectSyncBootstrapInput,
  ): Promise<SyncPersistenceBootstrapInspection> {
    const run = await selectOne<BootstrapRunRow>(
      database,
      input.bootstrapRunId === undefined
        ? `SELECT * FROM sync_bootstrap_runs
           WHERE process_name = ?
           ORDER BY started_at DESC, id DESC LIMIT 1`
        : `SELECT * FROM sync_bootstrap_runs WHERE id = ?`,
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
      `SELECT id, bootstrap_run_id, system_id, external_id, reason,
              outcome, state, candidate_ids, snapshot_status, proposal
       FROM sync_bootstrap_review_cases
      WHERE bootstrap_run_id = ? ORDER BY id`,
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
      `SELECT enabled, next_due_at FROM sync_schedules
       WHERE process_name = ?`,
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
      `SELECT triggers.id, COUNT(actions.id) AS action_count,
              COALESCE(SUM(CASE WHEN actions.status = 'PENDING'
                               THEN 1 ELSE 0 END), 0) AS pending_count,
              COALESCE(SUM(CASE WHEN actions.status = 'PROCESSING'
                               THEN 1 ELSE 0 END), 0) AS processing_count,
              COALESCE(SUM(CASE WHEN actions.status = 'SUCCESS'
                               THEN 1 ELSE 0 END), 0) AS success_count,
              COALESCE(SUM(CASE WHEN actions.status = 'FAILED'
                               THEN 1 ELSE 0 END), 0) AS failed_count
       FROM triggers LEFT JOIN actions
         ON actions.transaction_id = triggers.id
       WHERE triggers.id = ? GROUP BY triggers.id`,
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
          `SELECT * FROM sync_bootstrap_runs
           WHERE process_name = ?
           ORDER BY started_at DESC, id DESC LIMIT 1 FOR UPDATE`,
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
            `SELECT COALESCE(bootstrap_was_enabled, enabled) AS enabled
             FROM sync_schedules WHERE process_name = ?`,
            [command.processName],
          );
          await execute(database, `
            INSERT INTO sync_bootstrap_runs (
              id, process_name, source_system_id, target_system_id,
              entity_id, sync_run_id, status, schedule_was_enabled
            ) VALUES (?, ?, ?, ?, ?, ?, 'AWAITING_START', ?)
          `, [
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
          `SELECT COALESCE(bootstrap_was_enabled, enabled) AS enabled
           FROM sync_schedules WHERE process_name = ? FOR UPDATE`,
          [command.processName],
        );
        await execute(database, `
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id,
            entity_id, sync_run_id, status, schedule_was_enabled
          ) VALUES (?, ?, ?, ?, ?, ?, 'BOOTSTRAPPING', ?)
          ON CONFLICT(id) DO UPDATE SET
            process_name = excluded.process_name,
            source_system_id = excluded.source_system_id,
            target_system_id = excluded.target_system_id,
            entity_id = excluded.entity_id,
            sync_run_id = excluded.sync_run_id,
            status = 'BOOTSTRAPPING',
            report = NULL, error_message = NULL, completed_at = NULL,
            schedule_was_enabled = COALESCE(
              sync_bootstrap_runs.schedule_was_enabled,
              excluded.schedule_was_enabled
            )
        `, [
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
        await execute(database, `
          UPDATE sync_schedules SET enabled = 0,
            updated_at = CURRENT_TIMESTAMP WHERE process_name = ?
        `, [command.processName]);
        return this.inspectBootstrapIn(database, command);
      }
      const inspection = await this.inspectBootstrapIn(database, command);
      assertRevision(inspection, command.expectedRevision);
      if (command.kind === 'START_BOOTSTRAP') {
        await this.requirePhase(inspection, 'AWAITING_START');
        const updated = await execute(database, `
          UPDATE sync_bootstrap_runs SET status = 'BOOTSTRAPPING'
          WHERE id = ? AND status = 'AWAITING_START'
        `, [command.bootstrapRunId]);
        if (updated.affectedRows !== 1) throw phaseError(inspection, 'start');
      } else if (command.kind === 'COMPLETE_BOOTSTRAP') {
        await this.requirePhase(inspection, 'BOOTSTRAPPING');
        assertBootstrapReport(command.report, command, inspection);
        await this.completeBootstrapReport(database, command.report);
      } else if (command.kind === 'FAIL_BOOTSTRAP') {
        await this.requirePhase(inspection, 'BOOTSTRAPPING');
        await execute(database, `
          UPDATE sync_bootstrap_runs SET status = 'FAILED',
            error_message = ?, completed_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `, [command.message, command.bootstrapRunId]);
      } else if (
        command.kind === 'APPROVE_BOOTSTRAP_PAIRING' ||
        command.kind === 'REJECT_BOOTSTRAP_PAIRING'
      ) {
        await this.reviewPairingIn(database, command, inspection);
      } else if (command.kind === 'CLASSIFY_BOOTSTRAP_TARGET_ONLY') {
        await this.classifyTargetOnlyIn(database, command, inspection);
      } else if (command.kind === 'ACTIVATE_BOOTSTRAP') {
        await this.activateBootstrapIn(database, command, inspection);
      }
      return this.inspectBootstrapIn(database, command);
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
    assertReviewable(
      inspection,
      command.expectedSourcePollingRunId,
      command.expectedTargetPollingRunId,
    );
    const reviewer = command.reviewer.trim();
    const reason = command.reason.trim();
    if (!reviewer || !reason) {
      throw new Error('Bootstrap review requires a reviewer and reason');
    }
    const rows = await selectAll<{
      id: string;
      system_id: string;
      external_id: string;
      proposal: string | Record<string, unknown>;
      candidate_ids: string | string[];
    }>(
      database,
      `SELECT id, system_id, external_id, proposal, candidate_ids
       FROM sync_bootstrap_review_cases
       WHERE bootstrap_run_id = ? AND required_for_activation = 1
         AND snapshot_status = 'CURRENT' FOR UPDATE`,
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
      await execute(database, `
        UPDATE sync_bootstrap_review_cases
        SET state = ?, decision = ?, decision_reason = ?, reviewer = ?,
            decided_at = CURRENT_TIMESTAMP,
            approved_source_polling_run_id = ?,
            approved_target_polling_run_id = ?,
            approval_valid = ?, proposal = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `, [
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
      `SELECT system_id, external_id, proposal
       FROM sync_bootstrap_outcomes
       WHERE bootstrap_run_id = ?
         AND ((system_id = ? AND external_id = ?)
           OR (system_id = ? AND external_id = ?))
       FOR UPDATE`,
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
      await execute(database, `
        UPDATE sync_bootstrap_outcomes SET proposal = ?
        WHERE bootstrap_run_id = ? AND system_id = ? AND external_id = ?
      `, [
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
    assertReviewable(
      inspection,
      command.expectedSourcePollingRunId,
      command.expectedTargetPollingRunId,
    );
    if (
      command.reviewer.trim().length === 0 ||
      command.reason.trim().length === 0
    ) {
      throw new Error('Bootstrap review requires a reviewer and reason');
    }
    const review = await selectOne<{
      id: string;
      proposal: string | Record<string, unknown>;
    }>(
      database,
      `SELECT id, proposal FROM sync_bootstrap_review_cases
       WHERE bootstrap_run_id = ? AND system_id = ? AND external_id = ?
         AND outcome = 'UNMANAGED' AND required_for_activation = 1
         AND snapshot_status = 'CURRENT' FOR UPDATE`,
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
    proposal.reviewer = command.reviewer.trim();
    proposal.reason = command.reason.trim();
    proposal.reviewedAt = new Date().toISOString();
    await execute(database, `
      UPDATE sync_bootstrap_review_cases
      SET state = 'RESOLVED', decision = 'CLASSIFY_TARGET_ONLY',
          decision_reason = ?, reviewer = ?, decided_at = CURRENT_TIMESTAMP,
          approval_valid = 1, proposal = ?,
          approved_source_polling_run_id = ?,
          approved_target_polling_run_id = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [
      command.reason,
      command.reviewer,
      JSON.stringify(proposal),
      command.expectedSourcePollingRunId,
      command.expectedTargetPollingRunId,
      review.id,
    ]);
    const outcome = await selectOne<{
      proposal: string | Record<string, unknown>;
    }>(
      database,
      `SELECT proposal FROM sync_bootstrap_outcomes
       WHERE bootstrap_run_id = ? AND system_id = ?
         AND external_id = ?`,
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
    await execute(database, `
      UPDATE sync_bootstrap_outcomes
      SET proposal = ?
      WHERE bootstrap_run_id = ? AND system_id = ?
        AND external_id = ?
    `, [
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
    if (
      inspection.phase !== 'AWAITING_REVIEW' &&
      inspection.phase !== 'AWAITING_ACTIVATION'
    ) {
      throw phaseError(inspection, 'activated');
    }
    assertBootstrapEvidence(
      inspection,
      command.expectedSourcePollingRunId,
      command.expectedTargetPollingRunId,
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
    const reviewer = command.reviewer.trim();
    const reason = command.reason.trim();
    const now = command.now ?? new Date();
    if (
      reviewer.length === 0 ||
      reason.length === 0 ||
      !Number.isFinite(command.maximumSnapshotAgeMs) ||
      command.maximumSnapshotAgeMs < 0 ||
      !Number.isFinite(now.getTime())
    ) {
      throw new Error(
        'Bootstrap activation requires a reviewer, reason, valid time, ' +
          'and non-negative maximum age',
      );
    }
    const latest = await this.latestBootstrapIn(database, command.processName);
    if (latest?.id !== command.bootstrapRunId) {
      throw new SyncPersistenceCommandError(
        'STALE_EVIDENCE',
        'Bootstrap activation run is not the current run',
      );
    }
    const pollingRuns = await selectAll<{
      id: string;
      completed_at: string | Date | null;
    }>(
      database,
      `SELECT id, completed_at FROM polling_runs
       WHERE id IN (?, ?) AND status = 'SUCCESS' FOR UPDATE`,
      [
        command.expectedSourcePollingRunId,
        command.expectedTargetPollingRunId,
      ],
    );
    if (
      pollingRuns.length !== 2 ||
      pollingRuns.some(({ completed_at }) =>
        completed_at === null ||
        now.getTime() - Date.parse(timestamp(completed_at)) >
          command.maximumSnapshotAgeMs
      )
    ) {
      throw new SyncPersistenceCommandError(
        'OVER_AGE_EVIDENCE',
        'Bootstrap activation exceeds the snapshot maximum age',
      );
    }
    const activated = await execute(database, `
      UPDATE sync_bootstrap_runs
      SET status = 'SUCCESS', activated_by = ?, activation_reason = ?,
          activated_source_polling_run_id = ?,
          activated_target_polling_run_id = ?,
          maximum_snapshot_age_ms = ?, activated_at = ?,
          completed_at = COALESCE(completed_at, ?)
      WHERE id = ?
        AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
    `, [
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
      await this.replaceMapping(
        database,
        mapping.entityId,
        mapping.internalId,
        mapping.systemId,
        mapping.externalId,
      );
    }
    for (const desired of effects.desiredProjectionEffects ?? []) {
      await this.upsertDesiredProjection(database, desired.entityId, desired.desired);
    }
    const triggerId = command.bootstrapRunId;
    await execute(database, `
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, status
      ) VALUES (?, ?, ?, ?, ?, 'processed')
      ON CONFLICT(id) DO UPDATE SET
        raw_payload = excluded.raw_payload, status = 'processed'
    `, [
      triggerId,
      effects.sourceSystem,
      effects.eventType,
      effects.sourceId,
      stringifyJson(effects.payload),
    ]);
    for (const action of effects.actions) {
      await execute(database, `
        INSERT INTO actions (
          id, transaction_id, action_index, target_system,
          transformed_payload, status, idempotency_key, operation,
          target_id, mapping_intent, dependency_action_indexes
        ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)
        ON CONFLICT(transaction_id, action_index) DO UPDATE SET
          target_system = excluded.target_system,
          transformed_payload = excluded.transformed_payload,
          status = excluded.status,
          idempotency_key = excluded.idempotency_key,
          operation = excluded.operation, target_id = excluded.target_id,
          mapping_intent = excluded.mapping_intent,
          dependency_action_indexes = excluded.dependency_action_indexes
      `, [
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
    await execute(database, `
      UPDATE sync_bootstrap_runs
      SET delivery_status = ?, delivery_error = NULL
      WHERE id = ?
    `, [
      effects.actions.length === 0 ? 'SUCCESS' : 'PENDING',
      command.bootstrapRunId,
    ]);
    const schedule = await selectOne<{
      bootstrap_was_enabled: number | boolean | null;
      enabled: number | boolean;
    }>(
      database,
      `SELECT bootstrap_was_enabled, enabled FROM sync_schedules
       WHERE process_name = ? FOR UPDATE`,
      [command.processName],
    );
    if (schedule !== undefined) {
      const restoreEnabled = schedule.bootstrap_was_enabled === null
        ? inspection.schedule.wasEnabledBeforeBootstrap ??
            booleanValue(schedule.enabled)
        : booleanValue(schedule.bootstrap_was_enabled);
      await execute(database, `
        UPDATE sync_schedules
        SET enabled = ?, bootstrap_was_enabled = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `, [Number(restoreEnabled), command.processName]);
    }
  }

  private async refreshBootstrapIn(
    command: RefreshSyncBootstrapCommand,
  ): Promise<SyncPersistenceBootstrapRefreshInspection> {
    const before = await this.inspectBootstrap(command);
    assertRevision(before, command.expectedRevision);
    if (
      before.phase !== 'AWAITING_REVIEW' &&
      before.phase !== 'AWAITING_ACTIVATION'
    ) {
      throw phaseError(before, 'refreshed');
    }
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
    assertBootstrapReport(report, command, before);
    if (
      command.snapshot === 'source' &&
      report.targetPollingRunId !== before.targetSnapshotId
    ) {
      throw new SyncPersistenceCommandError(
        'STALE_EVIDENCE',
        'Bootstrap source refresh changed the retained target snapshot',
      );
    }
    if (
      command.snapshot === 'target' &&
      report.sourcePollingRunId !== before.sourceSnapshotId
    ) {
      throw new SyncPersistenceCommandError(
        'STALE_EVIDENCE',
        'Bootstrap target refresh changed the retained source snapshot',
      );
    }
    return this.transaction(async (database) => {
      const current = await this.inspectBootstrapIn(database, command);
      assertRevision(current, command.expectedRevision);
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
      return await this.transaction(async () => {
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
        await execute(this.#database, `
          UPDATE reconciliation_runs
          SET completed_at = CURRENT_TIMESTAMP, status = 'PARTIAL',
              policy_satisfied = 0, status_message = ?
          WHERE id = ?
        `, [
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
    const invariant = outcome.invariant as Record<string, unknown>;
    if (
      typeof payload.processName !== 'string' ||
      evidence.processName !== payload.processName ||
      evidence.state !== outcome.state ||
      evidence.syncRunId !== payload.syncRunId ||
      evidence.recordCount !== payload.recordCount ||
      evidence.reviewCount !== payload.reviewCount ||
      evidence.recordCount !== invariant.recordCount ||
      evidence.reviewCount !== invariant.reviewCount
    ) {
      throw new SyncPersistenceCommandError(
        'CONTRIBUTION_FAILED',
        'Sync contribution failed to persist its process effect',
      );
    }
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
    const invariant = outcome.invariant as Record<string, unknown>;
    if (
      evidence.state !== outcome.state ||
      evidence.matchedCount !== effect.result.matchedCount ||
      evidence.unmappedCount !== effect.result.unmappedCount ||
      evidence.pendingManualReviewCount !==
        effect.result.pendingManualReviewCount ||
      evidence.policySatisfied !== effect.result.policySatisfied ||
      evidence.matchedCount !== invariant.matchedCount ||
      evidence.unmappedCount !== invariant.unmappedCount ||
      evidence.pendingManualReviewCount !==
        invariant.pendingManualReviewCount ||
      evidence.policySatisfied !== invariant.policySatisfied
    ) {
      throw new SyncPersistenceCommandError(
        'CONTRIBUTION_FAILED',
        'Sync contribution failed to persist its reconciliation effect',
      );
    }
  }

  private async applyContributionEffect(
    effect: SyncPersistenceContributionEffect,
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
          this.#database,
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
        await this.replaceMapping(
          this.#database,
          effect.entityId,
          effect.internalId,
          effect.log.system_id,
          effect.log.external_id,
        );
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
          await execute(this.#database, `
            UPDATE sync_logs
            SET reconciliation_state = ?,
                reconciled_at = CASE WHEN ? = 'MAPPED'
                  THEN COALESCE(reconciled_at, CURRENT_TIMESTAMP)
                  ELSE NULL END
            WHERE id = ?
          `, [effect.state, effect.state, log.id]);
        }
        return genericResult(
          'MARK_SYNC_LOGS_STATE',
          'SYNC_LOG',
          effect.logs.map(({ id }) => id).join(','),
          effect.state,
        );
      case 'replaceMapping':
        await this.replaceMapping(
          this.#database,
          effect.entityId,
          effect.internalId,
          effect.systemId,
          effect.externalId,
        );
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
      ? await selectOne<{ status: string }>(
          this.#database,
          `SELECT status FROM polling_runs
           WHERE system_id = ? AND entity_id = ?
           ORDER BY started_at DESC, id DESC LIMIT 1`,
          [input.sourceSystemId, input.entityId],
        )
      : await selectOne<{ status: string }>(
          this.#database,
          `SELECT status FROM polling_runs
           WHERE id = ? AND sync_run_id = ?
             AND system_id = ? AND entity_id = ?`,
          [
            input.pollingRunId,
            input.syncRunId,
            input.sourceSystemId,
            input.entityId,
          ],
        );
    if (polling?.status !== 'SUCCESS') {
      await execute(this.#database, `
        INSERT INTO reconciliation_runs (
          id, source_system_id, target_system_id, entity_id,
          status, completed_at, policy_satisfied, status_message
        ) VALUES (?, ?, ?, ?, 'PARTIAL', CURRENT_TIMESTAMP, 0, ?)
        ON CONFLICT(id) DO UPDATE SET status = 'PARTIAL',
          completed_at = CURRENT_TIMESTAMP, policy_satisfied = 0,
          status_message = excluded.status_message
      `, [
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
    await execute(this.#database, `
      INSERT INTO reconciliation_runs (
        id, source_system_id, target_system_id, entity_id
      ) VALUES (?, ?, ?, ?)
    `, [
      input.reconciliationRunId,
      input.sourceSystemId,
      input.targetSystemId,
      input.entityId,
    ]);
  }

  private async completeReconciliation(effect: {
    reconciliationRunId: string;
    result: {
      matchedCount: number;
      unmappedCount: number;
      pendingManualReviewCount: number;
      status: 'SUCCESS' | 'PARTIAL';
      policySatisfied: boolean;
    };
  }): Promise<void> {
    const result = effect.result;
    await execute(this.#database, `
      UPDATE reconciliation_runs
      SET completed_at = CURRENT_TIMESTAMP, matched_count = ?,
          unmapped_count = ?, pending_manual_review_count = ?,
          status = ?, policy_satisfied = ?, status_message = ?
      WHERE id = ?
    `, [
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
      await execute(this.#database, `
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET raw_payload = excluded.raw_payload
      `, [
        input.transactionId,
        input.sourceSystem,
        input.eventType,
        input.sourceId,
        stringifyJson(input.payload),
      ]);
    } else {
      const updated = await execute(this.#database, `
        UPDATE triggers SET raw_payload = ? WHERE id = ?
      `, [stringifyJson(input.payload), input.transactionId]);
      if (updated.affectedRows !== 1) {
        throw new Error(`Trigger ${input.transactionId} was not found`);
      }
    }
  }

  private async completeSyncProcessIn(
    database: SyncDatabase,
    transactionId: string,
  ): Promise<void> {
    await execute(database, `
      UPDATE sync_runs
      SET phase = 'COMPLETE', completed_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP, lease_owner = NULL,
          lease_expires_at = NULL
      WHERE trigger_id = ?
    `, [transactionId]);
    await execute(database, `
      UPDATE sync_schedules
      SET active_run_id = NULL, last_occurrence_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE active_run_id = (
        SELECT id FROM sync_runs WHERE trigger_id = ?
      )
    `, [transactionId]);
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
      `SELECT 1 AS present FROM desired_projections
       WHERE entity_id = ? AND internal_id = ? AND source_system_id = ?
         AND source_external_id = ? AND target_system_id = ?
         AND source_present = 0 FOR UPDATE`,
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
      await execute(this.#database, `
        UPDATE mappings
        SET state = 'ARCHIVED', updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ? AND internal_id = ? AND system_id = ?
          AND external_id = ? AND state = 'MAPPED'
      `, [input.entityId, input.internalId, systemId, externalId]);
    }
    await execute(this.#database, `
      UPDATE desired_projections
      SET delivered_projection = NULL, delivered_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ? AND internal_id = ? AND source_system_id = ?
        AND source_external_id = ? AND target_system_id = ?
        AND source_present = 0
    `, [
      input.entityId,
      input.internalId,
      input.sourceSystemId,
      input.sourceExternalId,
      input.targetSystemId,
    ]);
    const hasActiveMappings = await selectOne(
      this.#database,
      `SELECT 1 AS present FROM mappings
       WHERE entity_id = ? AND internal_id = ? AND state = 'MAPPED' LIMIT 1`,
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
    const placeholders = input.presentExternalIds.map(() => '?').join(', ');
    const filter = placeholders.length === 0
      ? ''
      : `AND source_external_id NOT IN (${placeholders})`;
    await execute(this.#database, `
      UPDATE desired_projections
      SET source_present = 0, polling_run_id = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ? AND source_system_id = ?
        AND target_system_id = ? ${filter}
    `, [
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
      `SELECT desired.internal_id, desired.source_external_id,
              target.external_id AS target_external_id
       FROM desired_projections AS desired
       INNER JOIN mappings AS source
         ON source.entity_id = desired.entity_id
        AND source.internal_id = desired.internal_id
        AND source.system_id = desired.source_system_id
        AND source.external_id = desired.source_external_id
        AND source.state = 'MAPPED'
       LEFT JOIN mappings AS target
         ON target.entity_id = desired.entity_id
        AND target.internal_id = desired.internal_id
        AND target.system_id = desired.target_system_id
        AND target.state = 'MAPPED'
       WHERE desired.entity_id = ? AND desired.source_system_id = ?
         AND desired.target_system_id = ? AND desired.source_present = 0
         AND desired.polling_run_id = ?`,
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
        `SELECT internal_id FROM mappings
         WHERE entity_id = ? AND system_id = ? AND external_id = ?
           AND state = 'MAPPED' FOR UPDATE`,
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
      await execute(database, `
        INSERT INTO mappings (
          id, entity_id, system_id, internal_id, external_id,
          identifier, state
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(entity_id, system_id, internal_id, external_id)
        DO UPDATE SET identifier = excluded.identifier,
          state = CASE
            WHEN mappings.state = 'MAPPED' THEN mappings.state
            ELSE excluded.state
          END,
          updated_at = CURRENT_TIMESTAMP
      `, [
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
        `SELECT id, internal_id FROM mappings
         WHERE entity_id = ? AND system_id = ? AND external_id = ?
           AND state IN ('PENDING_MANUAL_REVIEW', 'UNMAPPED') FOR UPDATE`,
        [entityId, log.system_id, log.external_id],
      );
      for (const row of rows) {
        if (!outcomes.has(log.id) || !desired.has(row.internal_id)) {
          await execute(this.#database, `
            UPDATE mappings SET state = 'ARCHIVED',
              updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `, [row.id]);
        }
      }
    }
  }

  private async replaceMapping(
    database: SyncDatabase,
    entityId: string,
    internalId: string,
    systemId: string,
    externalId: string,
  ): Promise<void> {
    await execute(database, `
      UPDATE mappings SET state = 'ARCHIVED',
        updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ? AND system_id = ? AND state = 'MAPPED'
        AND (internal_id != ? OR external_id != ?)
    `, [entityId, systemId, internalId, externalId]);
    await execute(database, `
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, state
      ) VALUES (?, ?, ?, ?, ?, 'MAPPED')
      ON CONFLICT(entity_id, system_id, internal_id, external_id)
      DO UPDATE SET state = 'MAPPED',
        updated_at = CURRENT_TIMESTAMP
    `, [randomUUID(), entityId, systemId, internalId, externalId]);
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
      const bound = await execute(database, `
        UPDATE desire_observations SET internal_id = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ? AND source_system_id = ?
          AND source_external_id = ? AND target_system_id = ?
          AND generation = ? AND (internal_id IS NULL OR internal_id = ?)
      `, [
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
    await execute(database, `
      INSERT INTO desired_projections (
        entity_id, internal_id, source_system_id, source_external_id,
        target_system_id, projection, source_present, polling_run_id,
        delivered_projection, delivered_at, source_version_kind,
        source_version, desire_generation
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(entity_id, source_system_id, target_system_id, internal_id)
      DO UPDATE SET source_external_id = excluded.source_external_id,
        projection = excluded.projection,
        delivered_projection = COALESCE(
          excluded.delivered_projection,
          desired_projections.delivered_projection
        ),
        delivered_at = COALESCE(
          excluded.delivered_at, desired_projections.delivered_at
        ),
        source_present = excluded.source_present,
        polling_run_id = excluded.polling_run_id,
        source_version_kind = excluded.source_version_kind,
        source_version = excluded.source_version,
        desire_generation = excluded.desire_generation,
        updated_at = CURRENT_TIMESTAMP
    `, [
      entityId,
      desired.internalId,
      desired.log.system_id,
      desired.log.external_id,
      desired.targetSystemId,
      JSON.stringify(desired.projection),
      Number(desired.sourcePresent),
      desired.log.polling_run_id,
      desired.deliveredProjection === undefined
        ? null
        : JSON.stringify(desired.deliveredProjection),
      desired.deliveredProjection === undefined ? null : new Date().toISOString(),
      sourceVersion?.kind ?? null,
      sourceVersion?.value ?? null,
      observed?.generation ?? 1,
    ]);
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
        `SELECT internal_id, source_version_kind, source_version, observed_at,
                complete_snapshot, desired_signature, generation
         FROM desire_observations
         WHERE entity_id = ? AND source_system_id = ?
           AND source_external_id = ? AND target_system_id = ?
         FOR UPDATE`,
        [
          observation.entityId,
          observation.sourceSystemId,
          observation.sourceExternalId,
          observation.targetSystemId,
        ],
      );
      if (current === undefined) {
        await execute(database, `
          INSERT INTO desire_observations (
            entity_id, internal_id, source_system_id, source_external_id,
            target_system_id, source_version_kind, source_version, observed_at,
            complete_snapshot, desired_signature, generation
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
          ON CONFLICT(
            entity_id, source_system_id, source_external_id, target_system_id
          ) DO NOTHING
        `, [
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
            await execute(database, `
              UPDATE desire_observations SET internal_id = ?,
                updated_at = CURRENT_TIMESTAMP
              WHERE entity_id = ? AND source_system_id = ?
                AND source_external_id = ? AND target_system_id = ?
            `, [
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
      await execute(database, `
        UPDATE desire_observations
        SET internal_id = COALESCE(?, internal_id), source_version_kind = ?,
            source_version = ?, observed_at = ?, complete_snapshot = ?,
            desired_signature = ?, generation = ?, updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ? AND source_system_id = ?
          AND source_external_id = ? AND target_system_id = ?
      `, [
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
        await execute(database, `
          UPDATE actions
          SET status = 'SUPERSEDED',
              delivery_error =
                'SUPERSEDED: newer desired state is authoritative'
          WHERE desire_entity_id = ? AND desire_source_system_id = ?
            AND desire_source_external_id = ? AND desire_target_system_id = ?
            AND desire_generation < ? AND status = 'PENDING'
            AND NOT EXISTS (
              SELECT 1 FROM action_delivery_attempts
              WHERE action_delivery_attempts.action_id = actions.id
                AND action_delivery_attempts.ambiguous = 1
            )
        `, [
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

  private async linkActionToDesire(
    database: SyncDatabase,
    identity: {
      transactionId: string;
      actionIndex: number;
      entityId: string;
      internalId: string;
      sourceSystemId: string;
      sourceExternalId: string;
      targetSystemId: string;
      generation: number;
    },
  ): Promise<void> {
    const updated = await execute(database, `
      UPDATE actions
      SET desire_entity_id = ?, desire_internal_id = ?,
          desire_source_system_id = ?, desire_source_external_id = ?,
          desire_target_system_id = ?, desire_generation = ?
      WHERE transaction_id = ? AND action_index = ?
    `, [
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

  private async ensurePollingEntities(
    system: PollingSystemRegistration,
    entity: PollingEntityRegistration,
  ): Promise<void> {
    await execute(this.#database, `
      INSERT INTO systems (id, name, type, enabled)
      VALUES (?, ?, ?, 1) ON CONFLICT(id) DO NOTHING
    `, [system.id, system.name, system.connectionType]);
    await execute(this.#database, `
      INSERT INTO entities (id, name, zod_schema)
      VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING
    `, [entity.id, entity.name, JSON.stringify(entity.schema)]);
  }

  private async publishPollingRun(
    database: SyncDatabase,
    input: AcquirePollingInput,
    records: readonly PollingRecord[],
  ): Promise<void> {
    const externalIds = records.map(({ externalId }) => externalId);
    if (new Set(externalIds).size !== externalIds.length) {
      const duplicate = externalIds.find(
        (id, index) => externalIds.indexOf(id) !== index,
      );
      throw new Error(`Duplicate source external ID: ${duplicate}`);
    }
    await execute(database, 'DELETE FROM sync_logs WHERE polling_run_id = ?', [
      input.pollingRunId,
    ]);
    for (const record of records) {
      const sourceVersion = sourceVersionFromObservation(
        record.observationMetadata,
      );
      await execute(database, `
        INSERT INTO sync_logs (
          id, system_id, entity_id, external_id, identifier, payload,
          identity_projection, transfer_projection, source_representation,
          observation_metadata, sync_run_id, polling_run_id,
          source_version_kind, source_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(system_id, entity_id, external_id, sync_run_id) DO NOTHING
      `, [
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
    if (input.preserveMappings !== true && externalIds.length > 0) {
      const placeholders = externalIds.map(() => '?').join(', ');
      await execute(database, `
        UPDATE mappings SET state = 'ARCHIVED',
          updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ? AND system_id = ? AND state != 'ARCHIVED'
          AND external_id NOT IN (${placeholders})
      `, [input.entity.id, input.system.id, ...externalIds]);
    } else if (input.preserveMappings !== true) {
      await execute(database, `
        UPDATE mappings SET state = 'ARCHIVED',
          updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ? AND system_id = ? AND state != 'ARCHIVED'
      `, [input.entity.id, input.system.id]);
    }
    await execute(database, `
      UPDATE polling_runs
      SET record_count = ?, status = 'SUCCESS', sync_run_id = ?,
          completed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [records.length, input.syncRunId, input.pollingRunId]);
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
      `SELECT id, status, completed_at, record_count, error_message
       FROM polling_runs WHERE id = ?`,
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
    const updated = await execute(database, `
      UPDATE sync_bootstrap_runs
      SET source_polling_run_id = ?, target_polling_run_id = ?,
          status = ?, report = ?, completed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [
      report.sourcePollingRunId,
      report.targetPollingRunId,
      report.status === 'SUCCESS' ? 'AWAITING_ACTIVATION' : 'AWAITING_REVIEW',
      JSON.stringify(report),
      report.bootstrapRunId,
    ]);
    if (updated.affectedRows !== 1) {
      throw new Error(`Sync Bootstrap run ${report.bootstrapRunId} was not found`);
    }
    await execute(database, `
      DELETE FROM sync_bootstrap_outcomes WHERE bootstrap_run_id = ?
    `, [report.bootstrapRunId]);
    const priorReviews = await selectAll<BootstrapReviewDecisionRow>(
      database,
      `SELECT system_id, external_id, evidence, proposal, decision,
              decision_reason, reviewer, decided_at,
              approved_source_polling_run_id,
              approved_target_polling_run_id, approval_valid
       FROM sync_bootstrap_review_cases
       WHERE bootstrap_run_id = ?`,
      [report.bootstrapRunId],
    );
    await execute(database, `
      UPDATE sync_bootstrap_review_cases
      SET required_for_activation = 0, snapshot_status = 'STALE',
          updated_at = CURRENT_TIMESTAMP
      WHERE bootstrap_run_id = ?
    `, [report.bootstrapRunId]);
    const logs = await selectAll<{
      id: string;
      system_id: string;
      external_id: string;
      identity_projection: string | Record<string, unknown>;
      transfer_projection: string | Record<string, unknown>;
      polling_run_id: string;
    }>(
      database,
      `SELECT id, system_id, external_id, identity_projection,
              transfer_projection, polling_run_id
       FROM sync_logs WHERE polling_run_id IN (?, ?)`,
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
      await execute(database, `
        INSERT INTO sync_bootstrap_outcomes (
          bootstrap_run_id, system_id, external_id, outcome, reason,
          candidate_ids, evidence, proposal
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `, [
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
        await execute(database, `
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, evidence, proposal, outcome,
            required_for_activation, snapshot_status, state,
            decision, decision_reason, reviewer, decided_at,
            approved_source_polling_run_id,
            approved_target_polling_run_id, approval_valid
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'CURRENT', ?, ?, ?, ?, ?, ?, ?, ?
          )
          ON CONFLICT(bootstrap_run_id, system_id, external_id)
          DO UPDATE SET reason = excluded.reason,
            candidate_ids = excluded.candidate_ids,
            evidence = excluded.evidence, proposal = excluded.proposal,
            outcome = excluded.outcome, required_for_activation = 1,
            snapshot_status = 'CURRENT', state = excluded.state,
            decision = excluded.decision,
            decision_reason = excluded.decision_reason,
            reviewer = excluded.reviewer, decided_at = excluded.decided_at,
            approved_source_polling_run_id =
              excluded.approved_source_polling_run_id,
            approved_target_polling_run_id =
              excluded.approved_target_polling_run_id,
            approval_valid = excluded.approval_valid,
            updated_at = CURRENT_TIMESTAMP
        `, [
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
      `SELECT source_system_id, target_system_id, entity_id,
              source_polling_run_id, target_polling_run_id
       FROM sync_bootstrap_runs WHERE id = ?`,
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
      `SELECT external_id, payload, transfer_projection
       FROM sync_logs WHERE polling_run_id = ? AND system_id = ?
         AND entity_id = ?`,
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
      `SELECT external_id, transfer_projection
       FROM sync_logs WHERE polling_run_id = ? AND system_id = ?
         AND entity_id = ?`,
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
      `SELECT system_id, external_id, outcome, proposal
       FROM sync_bootstrap_outcomes WHERE bootstrap_run_id = ?
       ORDER BY external_id`,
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
      `SELECT 1 AS present FROM sync_bootstrap_review_cases
       WHERE bootstrap_run_id = ? AND required_for_activation = 1
         AND snapshot_status = 'CURRENT' AND state = 'OPEN' LIMIT 1`,
      [bootstrapRunId],
    );
    await execute(database, `
      UPDATE sync_bootstrap_runs
      SET status = ?
      WHERE id = ? AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
    `, [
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
      `SELECT id FROM sync_bootstrap_runs WHERE process_name = ?
       ORDER BY started_at DESC, id DESC LIMIT 1`,
      [processName],
    );
  }

  private async bootstrapRequired(
    database: SyncDatabase,
    processName: string,
  ): Promise<boolean> {
    const latest = await selectOne<{ status: string }>(
      database,
      `SELECT status FROM sync_bootstrap_runs WHERE process_name = ?
       ORDER BY started_at DESC, id DESC LIMIT 1`,
      [processName],
    );
    const schedule = await selectOne<{ bootstrap_policy: string }>(
      database,
      'SELECT bootstrap_policy FROM sync_schedules WHERE process_name = ?',
      [processName],
    );
    if (latest?.status === 'AWAITING_START') {
      return schedule?.bootstrap_policy === 'required-once';
    }
    if (
      latest !== undefined &&
      ['BOOTSTRAPPING', 'AWAITING_REVIEW', 'AWAITING_ACTIVATION']
        .includes(latest.status)
    ) return true;
    if (schedule?.bootstrap_policy !== 'required-once') return false;
    return (await selectOne(
      database,
      `SELECT 1 AS present FROM sync_bootstrap_runs
       WHERE process_name = ? AND status = 'SUCCESS' LIMIT 1`,
      [processName],
    )) === undefined;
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
      'SELECT * FROM sync_schedules WHERE process_name = ?',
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

  private async requirePhase(
    inspection: SyncPersistenceBootstrapInspection,
    phase: SyncPersistenceBootstrapInspection['phase'],
  ): Promise<void> {
    if (inspection.phase !== phase) {
      throw new SyncPersistenceCommandError(
        'INVALID_PHASE',
        `Sync Bootstrap run ${inspection.bootstrapRunId} has phase ` +
          `${inspection.phase} and cannot transition from ${phase}`,
      );
    }
  }

  private async transaction<Result>(
    operation: (database: SyncDatabase) => Promise<Result>,
  ): Promise<Result> {
    const transaction = (
      this.#database as Partial<{
        transaction<Result>(
          callback: (database: AsyncEntityPersistenceDatabase) => Promise<Result>,
        ): Promise<Result>;
      }>
    ).transaction;
    if (typeof transaction !== 'function') return operation(this.#database);
    return transaction.call(this.#database, operation) as Promise<Result>;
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
  sql: string,
  parameters: readonly unknown[] = [],
): Promise<{ rows: Row[]; affectedRows: number }> {
  return database.execute(sql, parameters);
}

async function selectOne<RowType extends object>(
  database: SyncDatabase,
  sql: string,
  parameters: readonly unknown[] = [],
): Promise<RowType | undefined> {
  return (await database.execute<RowType & Row>(sql, parameters)).rows[0] as
    | RowType
    | undefined;
}

async function selectAll<RowType extends object>(
  database: SyncDatabase,
  sql: string,
  parameters: readonly unknown[] = [],
): Promise<RowType[]> {
  return (await database.execute<RowType & Row>(sql, parameters)).rows as
    RowType[];
}

async function requireOne<RowType extends object>(
  database: SyncDatabase,
  sql: string,
  parameters: readonly unknown[],
  message: string,
  code: 'CORRUPT_STATE' | 'INVALID_PHASE' = 'INVALID_PHASE',
): Promise<RowType> {
  const row = await selectOne<RowType>(database, sql, parameters);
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
  const run = await selectOne<{
    phase: string;
    lease_owner: string | null;
    lease_expires_at: string | Date | null;
  }>(
    database,
    `SELECT phase, lease_owner, lease_expires_at
     FROM sync_runs
     WHERE id = ? AND completed_at IS NULL
     FOR UPDATE`,
    [input.syncRunId],
  );
  if (
    run === undefined ||
    run.lease_owner !== input.leaseOwner ||
    (
      input.leaseFenceAt !== undefined &&
      (
        run.lease_expires_at === null ||
        Date.parse(timestamp(run.lease_expires_at)) <=
          new Date(input.leaseFenceAt).getTime()
      )
    )
  ) {
    throw new SyncPersistenceCommandError(
      input.leaseFenceAt === undefined ? 'INVALID_PHASE' : 'LEASE_LOST',
      `Sync Run ${input.syncRunId} has no active lease for ` +
        input.leaseOwner,
    );
  }
  const allowedPreviousPhases: Readonly<Record<
    SetSyncProcessPhaseCommand['phase'],
    readonly string[]
  >> = {
    POLLING: ['PENDING_POLL', 'POLLING'],
    RECONCILING: ['POLLING', 'RECONCILING'],
    ACTIONS_READY: ['RECONCILING', 'ACTIONS_READY'],
  };
  if (!allowedPreviousPhases[input.phase].includes(run.phase)) {
    throw new SyncPersistenceCommandError(
      'INVALID_PHASE',
      `Sync Run ${input.syncRunId} cannot advance from ${run.phase} ` +
        `to ${input.phase}`,
    );
  }
  if (input.phase === 'RECONCILING') {
    const polling = await selectOne(
      database,
      `SELECT id
       FROM polling_runs
       WHERE id = ? AND sync_run_id = ? AND status = 'SUCCESS'
       LIMIT 1`,
      [input.pollingRunId ?? '', input.syncRunId],
    );
    if (polling === undefined) {
      throw new SyncPersistenceCommandError(
        'INVALID_PHASE',
        `Sync Run ${input.syncRunId} cannot reconcile before a Poll Run ` +
          'completes',
      );
    }
  }
  if (input.phase === 'ACTIONS_READY') {
    const reconciliation = input.pollingRunId === undefined ||
      input.reconciliationRunId === undefined
      ? undefined
      : await selectOne(
          database,
          `SELECT reconciliation.id
           FROM reconciliation_runs AS reconciliation
           INNER JOIN polling_runs AS polling
             ON polling.id = ?
            AND polling.sync_run_id = ?
            AND polling.status = 'SUCCESS'
           WHERE reconciliation.id = ?
             AND reconciliation.source_system_id = polling.system_id
             AND reconciliation.entity_id = polling.entity_id
             AND reconciliation.status IN ('SUCCESS', 'PARTIAL')
             AND reconciliation.completed_at >= polling.completed_at
           LIMIT 1`,
          [
            input.pollingRunId,
            input.syncRunId,
            input.reconciliationRunId,
          ],
        );
    if (reconciliation === undefined) {
      throw new SyncPersistenceCommandError(
        'INVALID_PHASE',
        `Sync Run ${input.syncRunId} requires a completed Reconciliation ` +
          'Run before Actions are ready',
      );
    }
  }
  const updated = await execute(database, `
    UPDATE sync_runs
    SET phase = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND lease_owner = ? AND completed_at IS NULL
      AND (?::timestamptz IS NULL OR lease_expires_at > ?::timestamptz)
  `, [
    input.phase,
    input.syncRunId,
    input.leaseOwner,
    input.leaseFenceAt ?? null,
    input.leaseFenceAt ?? null,
  ]);
  if (updated.affectedRows !== 1) {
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

function assertRevision(
  inspection: SyncPersistenceBootstrapInspection,
  expectedRevision: string,
): void {
  if (inspection.revision !== expectedRevision) {
    throw new SyncPersistenceCommandError(
      'STALE_REVISION',
      `Sync Bootstrap run ${inspection.bootstrapRunId} has a stale revision`,
    );
  }
}

function assertBootstrapEvidence(
  inspection: SyncPersistenceBootstrapInspection,
  sourceSnapshotId: string,
  targetSnapshotId: string,
): void {
  if (
    inspection.sourceSnapshotId !== sourceSnapshotId ||
    inspection.targetSnapshotId !== targetSnapshotId
  ) {
    throw new SyncPersistenceCommandError(
      'STALE_EVIDENCE',
      `Sync Bootstrap run ${inspection.bootstrapRunId} does not match ` +
        'the submitted Poll Run evidence',
    );
  }
}

function assertReviewable(
  inspection: SyncPersistenceBootstrapInspection,
  sourceSnapshotId: string,
  targetSnapshotId: string,
): void {
  if (
    inspection.phase !== 'AWAITING_REVIEW' &&
    inspection.phase !== 'AWAITING_ACTIVATION'
  ) {
    throw new SyncPersistenceCommandError(
      'INVALID_PHASE',
      `Sync Bootstrap run ${inspection.bootstrapRunId} has phase ` +
        `${inspection.phase} and cannot be reviewed`,
    );
  }
  assertBootstrapEvidence(inspection, sourceSnapshotId, targetSnapshotId);
}

function assertBootstrapReport(
  report: SyncBootstrapReport,
  command: {
    bootstrapRunId: string;
    processName: string;
  },
  inspection: SyncPersistenceBootstrapInspection,
): void {
  if (
    report.bootstrapRunId !== command.bootstrapRunId ||
    report.processName !== command.processName ||
    report.syncRunId !== inspection.syncRunId ||
    report.sourceSystemId !== inspection.sourceSystemId ||
    report.targetSystemId !== inspection.targetSystemId
  ) {
    throw new SyncPersistenceCommandError(
      'CONTRIBUTION_FAILED',
      'Bootstrap completion contribution returned mismatched ' +
        'authoritative identities',
    );
  }
}

function phaseError(
  inspection: SyncPersistenceBootstrapInspection,
  action: string,
): SyncPersistenceCommandError {
  return new SyncPersistenceCommandError(
    'INVALID_PHASE',
    `Sync Bootstrap run ${inspection.bootstrapRunId} has phase ` +
      `${inspection.phase} and cannot be ${action}`,
  );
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
    stableJson(previousEvidence) === stableJson(evidence) &&
    stableJson(withoutBootstrapDecision(previousProposal)) ===
      stableJson(withoutBootstrapDecision(proposal));
  if (!valid) {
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

function withoutBootstrapDecision(
  proposal: Record<string, unknown>,
): Record<string, unknown> {
  const base = { ...proposal };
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
  ]) {
    delete base[field];
  }
  return base;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  if (typeof value !== 'object' || value === null) {
    return JSON.stringify(value) ?? 'undefined';
  }
  return `{${
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) =>
        `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(',')
  }}`;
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
  if (value instanceof Date) return value.toISOString();
  const mysqlUtc = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d+))?$/u
    .exec(value);
  if (mysqlUtc === null) return value;
  const fraction = (mysqlUtc[3] ?? '').padEnd(3, '0').slice(0, 3);
  return `${mysqlUtc[1]}T${mysqlUtc[2]}.${fraction}Z`;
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
